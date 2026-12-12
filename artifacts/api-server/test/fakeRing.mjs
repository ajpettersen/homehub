// A pretend Ring for tests and local work: the sign-in host (oauth.ring.com)
// and the API (api.ring.com) on one port, in the shapes the community
// libraries document. Run it on its own with `node scripts/fake-ring.mjs`
// and start the API server with RING_OAUTH_URL and RING_API_URL pointing at it.
//
// The account: FAKE_RING_LOGIN below. Signing in without a code answers 412
// ("we texted you a code"); the code is FAKE_RING_CODE.

import { createServer } from "node:http";

export const FAKE_RING_LOGIN = { email: "parent@example.com", password: "correct horse battery" };
export const FAKE_RING_CODE = "246810";

const minutesAgo = (now, minutes) => new Date(now - minutes * 60_000).toISOString();

export function fakeRingDevices() {
  return {
    doorbots: [{
      id: 1001, description: " Front Door ", kind: "cocoa_doorbell", device_id: "aa:bb:cc:dd:ee:01", battery_life: "74",
      address: "12 Elm St, Edina, MN", latitude: 44.889, longitude: -93.349, location_id: "loc-secret-1",
      owner: { id: 9, first_name: "Pat", last_name: "Parent", email: "owner@example.com" },
      alerts: { connection: "online" }, firmware_version: "Up to Date", settings: { chime_settings: { enable: true } },
    }],
    authorized_doorbots: [],
    stickup_cams: [
      { id: 2001, description: "Driveway", kind: "stickup_cam_v4", device_id: "aa:bb:cc:dd:ee:02", battery_life: 40, battery_life_2: 35, alerts: { connection: "online" }, address: "12 Elm St, Edina, MN" },
      { id: 2002, description: "Backyard Floodlight", kind: "floodlight_v2", device_id: "aa:bb:cc:dd:ee:03", battery_life: null, alerts: { connection: "offline" } },
    ],
    chimes: [{ id: 3001, description: "Hallway Chime", kind: "chime_v2", device_id: "aa:bb:cc:dd:ee:04", alerts: { connection: "online" } }],
    other: [{ id: 4001, description: "Gate Intercom", kind: "intercom_handset_audio" }],
    base_stations: [{ id: 5001, description: "Alarm Base Station" }],
  };
}

export function fakeRingHistory(deviceId, now = Date.now()) {
  if (deviceId === "1001") {
    return [
      { id: 7001, created_at: minutesAgo(now, 4), kind: "ding", answered: false, favorite: false, recording: { status: "ready" }, doorbot: { id: 1001, description: "Front Door" } },
      { id: 7002, created_at: minutesAgo(now, 5), kind: "motion", answered: false, cv_properties: { detection_type: "human" } },
      { id: 7003, created_at: minutesAgo(now, 190), kind: "on_demand", answered: true },
      { id: 7004, created_at: minutesAgo(now, 1500), kind: "ding", answered: true },
    ];
  }
  if (deviceId === "2001") {
    return [
      { id: 7101, created_at: minutesAgo(now, 2), kind: "motion", answered: false },
      { id: 7102, created_at: minutesAgo(now, 75), kind: "motion", answered: false },
      { id: 7103, created_at: "not a date", kind: "motion" },
    ];
  }
  return null;
}

/**
 * @param {{ port?: number, mode?: () => string }} [options]
 * mode() is read on every request:
 *   "ok", "down" (500 everywhere), "rate" (429 everywhere),
 *   "too_many" (no more codes), "no_refresh" (a token answer without a refresh token),
 *   "revoked" (refresh tokens are refused), "history_down" (camera 2001's history fails).
 */
export async function startFakeRing(options = {}) {
  const mode = options.mode ?? (() => "ok");
  const state = {
    refreshToken: null, // the only one Ring still accepts
    accessToken: null,
    issued: 0,
    codesSent: 0,
    hardwareIds: new Set(),
    /** { method, path, grant } for every request; never bodies. */
    calls: [],
    sessions: [],
  };
  const issue = () => {
    state.issued += 1;
    state.refreshToken = `fake-refresh-${state.issued}`;
    state.accessToken = `fake-access-${state.issued}`;
    return { access_token: state.accessToken, refresh_token: state.refreshToken, expires_in: 3600, scope: "client", token_type: "Bearer" };
  };

  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://fake");
    let raw = "";
    for await (const chunk of req) raw += chunk;
    let body = {};
    try { body = raw ? JSON.parse(raw) : {}; } catch { body = {}; }
    const json = (status, value) => {
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(JSON.stringify(value));
    };
    const current = mode();
    state.calls.push({ method: req.method ?? "GET", path: url.pathname, grant: typeof body.grant_type === "string" ? body.grant_type : undefined });
    if (current === "down") return json(500, { error: "server_error" });
    if (current === "rate") return json(429, { error: "slow down" });

    if (url.pathname === "/oauth/token" && req.method === "POST") {
      if (body.client_id !== "ring_official_android" || body.scope !== "client") return json(400, { error: "invalid_client" });
      if (req.headers["user-agent"] !== "android:com.ringapp") return json(400, { error: "invalid_client" });
      const hardwareId = String(req.headers.hardware_id ?? "");
      if (!/^[0-9a-f-]{36}$/.test(hardwareId)) return json(400, { error: "invalid_request", error_description: "hardware_id" });
      state.hardwareIds.add(hardwareId);
      if (body.grant_type === "refresh_token") {
        if (current === "revoked" || !state.refreshToken || body.refresh_token !== state.refreshToken) {
          return json(401, { error: "invalid_grant", error_description: "token is invalid or does not exists" });
        }
        const tokens = issue();
        if (current === "no_refresh") delete tokens.refresh_token;
        return json(200, tokens);
      }
      if (body.grant_type === "password") {
        if (body.username !== FAKE_RING_LOGIN.email || body.password !== FAKE_RING_LOGIN.password) {
          return json(401, { error: "access_denied", error_description: "invalid user credentials" });
        }
        const code = String(req.headers["2fa-code"] ?? "");
        if (!code) {
          if (current === "too_many") return json(400, { error: "invalid_request", error_description: "too many requests from dependency service" });
          state.codesSent += 1;
          return json(412, { next_time_in_secs: 60, phone: "+1xxxxxxxx89", tsv_state: "sms" });
        }
        if (code !== FAKE_RING_CODE) return json(400, { error: "Verification Code is invalid or expired" });
        return json(200, issue());
      }
      return json(400, { error: "unsupported_grant_type" });
    }

    if (url.pathname.startsWith("/clients_api/")) {
      if (!state.accessToken || req.headers.authorization !== `Bearer ${state.accessToken}`) return json(401, { error: "unauthorized" });
      if (url.pathname === "/clients_api/session" && req.method === "POST") {
        state.sessions.push(body?.device ?? null);
        return json(200, { profile: { id: 9, email: "owner@example.com" } });
      }
      if (req.method !== "GET") return json(405, { error: "this fake only reads" });
      if (url.pathname === "/clients_api/ring_devices") return json(200, fakeRingDevices());
      const history = url.pathname.match(/^\/clients_api\/doorbots\/(\d+)\/history$/);
      if (history) {
        if (current === "history_down" && history[1] === "2001") return json(500, { error: "server_error" });
        const events = fakeRingHistory(history[1]);
        return events ? json(200, events) : json(200, []);
      }
    }
    return json(404, { error: "not found" });
  });

  await new Promise(resolve => server.listen(options.port ?? 0, "127.0.0.1", resolve));
  const { port } = server.address();
  return {
    url: `http://127.0.0.1:${port}`,
    state,
    /** Makes the current access token stop working, as if it expired early. */
    expireAccessToken() { state.accessToken = `expired-${Date.now()}`; },
    close: () => new Promise(resolve => server.close(resolve)),
  };
}
