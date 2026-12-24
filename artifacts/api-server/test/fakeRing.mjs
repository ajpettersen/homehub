// A pretend Ring for tests and local work: the sign-in host (oauth.ring.com)
// and the API (api.ring.com) on one port, in the shapes the community
// libraries document. Run it on its own with `node scripts/fake-ring.mjs`
// and start the API server with RING_OAUTH_URL and RING_API_URL pointing at it.
//
// It also plays Ring's live-view hosts: the ticket call, the signalling
// WebSocket (/ws) and the still picture. With no "camera page" open it
// answers a live view with a made-up answer (enough for tests). Open
// <fake>/camera in a browser tab and that page becomes every camera: it
// answers real offers with a moving test picture, so the wall screen's video
// can be tried for real. Point RING_APP_API_URL and RING_SNAPS_URL at the
// http address and RING_SIGNAL_URL at the same address with ws://.
//
// The account: FAKE_RING_LOGIN below. Signing in without a code answers 412
// ("we texted you a code"); the code is FAKE_RING_CODE.

import { createHash } from "node:crypto";
import { createServer } from "node:http";

export const FAKE_RING_LOGIN = { email: "parent@example.com", password: "correct horse battery" };
export const FAKE_RING_CODE = "246810";

const minutesAgo = (now, minutes) => new Date(now - minutes * 60_000).toISOString();

/**
 * Ring's device list. `mode` "battery_low" runs the Front Door doorbell down
 * to 15%, "battery_dead" also takes it offline (lib/ringBatteryWatch.ts);
 * any other mode is the usual list.
 */
export function fakeRingDevices(mode = "ok") {
  const front = mode === "battery_low" ? { battery_life: "15", connection: "online" }
    : mode === "battery_dead" ? { battery_life: "15", connection: "offline" }
    : { battery_life: "74", connection: "online" };
  return {
    doorbots: [{
      id: 1001, description: " Front Door ", kind: "cocoa_doorbell", device_id: "aa:bb:cc:dd:ee:01", battery_life: front.battery_life,
      address: "12 Elm St, Edina, MN", latitude: 44.889, longitude: -93.349, location_id: "loc-secret-1",
      owner: { id: 9, first_name: "Pat", last_name: "Parent", email: "owner@example.com" },
      alerts: { connection: front.connection }, firmware_version: "Up to Date", settings: { chime_settings: { enable: true } },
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

// The smallest valid JPEG (one grey pixel).
const STILL = Buffer.from("/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=", "base64");

export const FAKE_RING_ANSWER = [
  "v=0", "o=- 1 1 IN IP4 127.0.0.1", "s=-", "t=0 0",
  "m=video 9 UDP/TLS/RTP/SAVPF 96", "c=IN IP4 0.0.0.0", "a=mid:0", "a=sendrecv", "a=rtpmap:96 H264/90000", "",
].join("\r\n");

// ── a very small WebSocket server (text frames only) ─────────────────────────
function acceptSocket(req, socket) {
  const accept = createHash("sha1").update(`${req.headers["sec-websocket-key"]}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest("base64");
  socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
  let buffered = Buffer.alloc(0);
  const peer = {
    onText: () => {},
    onClose: () => {},
    send(value) {
      if (socket.destroyed) return;
      const data = Buffer.from(JSON.stringify(value));
      const head = data.length < 126 ? Buffer.from([0x81, data.length])
        : data.length < 65536 ? Buffer.from([0x81, 126, data.length >> 8, data.length & 255])
        : Buffer.concat([Buffer.from([0x81, 127]), (() => { const b = Buffer.alloc(8); b.writeBigUInt64BE(BigInt(data.length)); return b; })()]);
      socket.write(Buffer.concat([head, data]));
    },
    close() {
      if (!socket.destroyed) socket.end(Buffer.from([0x88, 0]));
    },
  };
  socket.on("data", chunk => {
    buffered = Buffer.concat([buffered, chunk]);
    for (;;) {
      if (buffered.length < 2) return;
      const opcode = buffered[0] & 15;
      const masked = (buffered[1] & 128) !== 0;
      let length = buffered[1] & 127;
      let at = 2;
      if (length === 126) { if (buffered.length < 4) return; length = buffered.readUInt16BE(2); at = 4; }
      else if (length === 127) { if (buffered.length < 10) return; length = Number(buffered.readBigUInt64BE(2)); at = 10; }
      const total = at + (masked ? 4 : 0) + length;
      if (buffered.length < total) return;
      const mask = masked ? buffered.subarray(at, at + 4) : null;
      const payload = Buffer.from(buffered.subarray(at + (masked ? 4 : 0), total));
      if (mask) for (let i = 0; i < payload.length; i += 1) payload[i] ^= mask[i % 4];
      buffered = buffered.subarray(total);
      if (opcode === 8) { peer.close(); return; }
      if (opcode === 1) peer.onText(payload.toString("utf8"));
    }
  });
  socket.on("close", () => peer.onClose());
  socket.on("error", () => peer.onClose());
  return peer;
}

// The page that plays "the camera" when it's open in a browser tab.
const CAMERA_PAGE = `<!doctype html><meta charset="utf-8"><title>Fake Ring camera</title>
<body style="font:16px system-ui;margin:24px"><h1>Fake Ring camera</h1><p id="status">Waiting for a live view…</p>
<canvas id="c" width="640" height="360" style="width:320px;border:1px solid #999"></canvas>
<script>
const canvas = document.getElementById("c"), ctx = canvas.getContext("2d"), status = document.getElementById("status");
let name = "camera", frame = 0;
setInterval(() => {
  frame += 1;
  ctx.fillStyle = "hsl(" + (frame % 360) + " 60% 35%)"; ctx.fillRect(0, 0, 640, 360);
  ctx.fillStyle = "#fff"; ctx.font = "36px system-ui"; ctx.fillText("Fake Ring " + name, 30, 170);
  ctx.font = "24px system-ui"; ctx.fillText(new Date().toLocaleTimeString() + "  frame " + frame, 30, 220);
}, 100);
const stream = canvas.captureStream(10);
const peers = new Map();
const ws = new WebSocket("ws://" + location.host + "/camera-ws");
ws.onmessage = async event => {
  const message = JSON.parse(event.data);
  if (message.type === "offer") {
    name = String(message.camera);
    const pc = new RTCPeerConnection();
    peers.set(message.dialog, pc);
    pc.onicecandidate = e => { if (e.candidate) ws.send(JSON.stringify({ type: "ice", dialog: message.dialog, ice: e.candidate.candidate })); };
    await pc.setRemoteDescription({ type: "offer", sdp: message.sdp });
    for (const track of stream.getTracks()) pc.addTrack(track, stream);
    await pc.setLocalDescription(await pc.createAnswer());
    ws.send(JSON.stringify({ type: "answer", dialog: message.dialog, sdp: pc.localDescription.sdp }));
    status.textContent = "Showing camera " + name;
  } else if (message.type === "ice") {
    peers.get(message.dialog)?.addIceCandidate({ candidate: message.ice, sdpMLineIndex: 0 }).catch(() => {});
  } else if (message.type === "close") {
    peers.get(message.dialog)?.close(); peers.delete(message.dialog);
    status.textContent = "Live view ended. Waiting…";
  }
};
ws.onclose = () => { status.textContent = "Lost the fake Ring. Reload this page."; };
</script>`;

/**
 * @param {{ port?: number, mode?: () => string, push?: (token: string, deviceId: string, kind: string, name: string) => boolean }} [options]
 * `push`: with a pretend push service (test/fakeRingPush.mjs), POST
 * /fake/push?device=1001&kind=ding (or motion) sends that event to the push
 * token Ring was last told (local work only; never part of Ring's API).
 * mode() is read on every request:
 *   "ok", "down" (500 everywhere), "rate" (429 everywhere),
 *   "too_many" (no more codes), "no_refresh" (a token answer without a refresh token),
 *   "revoked" (refresh tokens are refused), "history_down" (camera 2001's history fails),
 *   "camera_asleep" (a live view is never answered), "camera_refuses" (Ring closes the live view),
 *   "no_still" (no still picture), "push_refused" (Ring won't take a push token),
 *   "push_unauthorized" (Ring answers the push token with 401, even on a fresh access token).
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
    tickets: new Set(),
    /** One per live view: { camera, methods: [...], offer, audio, userAgent, open }. */
    views: [],
    stills: [],
    /** Every push token Ring was told (PATCH clients_api/device), newest last. */
    pushTokens: [],
    /** The hardware id each was told with. */
    pushHardwareIds: [],
  };
  let cameraPage = null;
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

    if (url.pathname === "/fake/push" && req.method === "POST") {
      const token = state.pushTokens.at(-1);
      const deviceId = url.searchParams.get("device") ?? "1001";
      const kind = url.searchParams.get("kind") === "motion" ? "motion" : "ding";
      const device = [...fakeRingDevices().doorbots, ...fakeRingDevices().stickup_cams].find(found => String(found.id) === deviceId);
      if (!options.push || !token || !device) return json(409, { error: "no push token yet, or no such device" });
      return json(200, { sent: options.push(token, deviceId, kind, device.description.trim()) });
    }

    if (url.pathname === "/camera" && req.method === "GET") {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      return res.end(CAMERA_PAGE);
    }
    if (url.pathname === "/api/v1/clap/ticket/request/signalsocket" || url.pathname.startsWith("/snapshots/")) {
      if (!state.accessToken || req.headers.authorization !== `Bearer ${state.accessToken}`) return json(401, { error: "unauthorized" });
    }
    if (url.pathname === "/api/v1/clap/ticket/request/signalsocket" && req.method === "POST") {
      const ticket = `fake-ticket-${state.tickets.size + 1}`;
      state.tickets.add(ticket);
      return json(200, { ticket });
    }
    const still = url.pathname.match(/^\/snapshots\/next\/(\d+)$/);
    if (still && req.method === "GET") {
      state.stills.push(still[1]);
      if (current === "no_still") return json(404, { error: "no snapshot" });
      res.writeHead(200, { "Content-Type": "image/jpeg", "Content-Length": STILL.length });
      return res.end(STILL);
    }

    if (url.pathname.startsWith("/clients_api/")) {
      if (!state.accessToken || req.headers.authorization !== `Bearer ${state.accessToken}`) return json(401, { error: "unauthorized" });
      if (url.pathname === "/clients_api/session" && req.method === "POST") {
        state.sessions.push(body?.device ?? null);
        return json(200, { profile: { id: 9, email: "owner@example.com" } });
      }
      // Telling Ring where to push (the one write HomeHub makes besides signing in): 204, as Ring answers.
      if (url.pathname === "/clients_api/device" && req.method === "PATCH") {
        const device = body?.device;
        const token = device?.push_notification_token;
        if (device?.os !== "android" || device?.metadata?.pn_service !== "fcm" || device?.metadata?.api_version !== "11"
          || device?.metadata?.pn_dict_version !== "2.0.0" || typeof token !== "string" || Object.keys(body).length !== 1) {
          return json(400, { error: "bad device" });
        }
        if (current === "push_refused") return json(422, { error: "push token refused" });
        if (current === "push_unauthorized") return json(401, { error: "unauthorized" });
        state.pushTokens.push(token);
        state.pushHardwareIds.push(String(req.headers.hardware_id ?? ""));
        res.writeHead(204);
        return res.end();
      }
      if (req.method !== "GET") return json(405, { error: "this fake only reads" });
      if (url.pathname === "/clients_api/ring_devices") return json(200, fakeRingDevices(current));
      const history = url.pathname.match(/^\/clients_api\/doorbots\/(\d+)\/history$/);
      if (history) {
        if (current === "history_down" && history[1] === "2001") return json(500, { error: "server_error" });
        const events = fakeRingHistory(history[1]);
        return events ? json(200, events) : json(200, []);
      }
    }
    return json(404, { error: "not found" });
  });

  server.on("upgrade", (req, socket) => {
    const url = new URL(req.url ?? "/", "http://fake");
    if (url.pathname === "/camera-ws") {
      const page = acceptSocket(req, socket);
      page.dialogs = new Map();
      page.onText = text => {
        const message = JSON.parse(text);
        const view = page.dialogs.get(message.dialog);
        if (!view) return;
        if (message.type === "answer") view.send("sdp", { sdp: message.sdp, type: "answer" });
        if (message.type === "ice") view.send("ice", { ice: message.ice, mlineindex: 0 });
      };
      page.onClose = () => { if (cameraPage === page) cameraPage = null; };
      cameraPage = page;
      return;
    }
    // Ring's signalling: a ticket (single use), and its app's User-Agent.
    const ticket = url.searchParams.get("token") ?? "";
    if (url.pathname !== "/ws" || !state.tickets.delete(ticket) || req.headers["user-agent"] !== "android:com.ringapp"
      || url.searchParams.get("auth_type") !== "ring_solutions" || !/^ring_site-/.test(url.searchParams.get("client_id") ?? "")) {
      socket.end("HTTP/1.1 401 Unauthorized\r\n\r\n");
      return;
    }
    const peer = acceptSocket(req, socket);
    const view = { camera: null, methods: [], offer: null, audio: null, ice: [], userAgent: req.headers["user-agent"], open: true, dialog: null };
    state.views.push(view);
    const sessionId = `fake-session-${state.views.length}`;
    view.send = (method, body) => peer.send({ method, dialog_id: view.dialog, body: { ...body, doorbot_id: view.camera, session_id: sessionId } });
    peer.onClose = () => {
      view.open = false;
      cameraPage?.dialogs.delete(view.dialog);
      cameraPage?.send({ type: "close", dialog: view.dialog });
    };
    peer.onText = text => {
      const message = JSON.parse(text);
      view.methods.push(message.method);
      const current = mode();
      if (message.method === "live_view") {
        view.dialog = message.dialog_id;
        view.camera = message.body.doorbot_id;
        view.offer = message.body.sdp;
        view.audio = message.body.stream_options?.audio_enabled;
        if (current === "camera_asleep") return;
        if (current === "camera_refuses") {
          view.send("close", { reason: { code: 5, text: "camera offline" } });
          return peer.close();
        }
        view.send("session_created", {});
        if (cameraPage) {
          cameraPage.dialogs.set(view.dialog, view);
          cameraPage.send({ type: "offer", dialog: view.dialog, camera: view.camera, sdp: view.offer });
        } else {
          view.send("ice", { ice: "candidate:1 1 udp 2113937151 192.0.2.10 50000 typ host", mlineindex: 0 });
          view.send("sdp", { sdp: FAKE_RING_ANSWER, type: "answer" });
          view.send("notification", { text: "camera_connected" });
        }
      } else if (message.method === "ice") {
        view.ice.push(message.body.ice);
        if (cameraPage?.dialogs.has(view.dialog)) cameraPage.send({ type: "ice", dialog: view.dialog, ice: message.body.ice });
      } else if (message.method === "ping") {
        view.send("pong", {});
      } else if (message.method === "close") {
        peer.close();
      }
    };
  });

  await new Promise(resolve => server.listen(options.port ?? 0, "127.0.0.1", resolve));
  const { port } = server.address();
  return {
    url: `http://127.0.0.1:${port}`,
    signalUrl: `ws://127.0.0.1:${port}`,
    state,
    /** Makes the current access token stop working, as if it expired early. */
    expireAccessToken() { state.accessToken = `expired-${Date.now()}`; },
    close: () => new Promise(resolve => { server.closeAllConnections?.(); server.close(resolve); }),
  };
}
