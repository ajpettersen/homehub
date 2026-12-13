import assert from "node:assert/strict";
import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import {
  HoneywellError,
  buildHoneywellAuthorizeUrl,
  exchangeHoneywellCode,
  fetchHoneywellThermostats,
  forgetHoneywellSession,
  honeywellConfig,
  honeywellProblemMessage,
  honeywellRedirectUri,
  parseHoneywellLocations,
  parseHoneywellTokens,
  type HoneywellTokenStore,
} from "../src/lib/honeywellClient";
import { FAILURE_TTL_MS, READING_TTL_MS, forgetThermostatCache, getThermostats } from "../src/lib/thermostats";
import { HONEYWELL_TOKEN_PURPOSE, SPOTIFY_TOKEN_PURPOSE, decryptSecret, encryptSecret } from "../src/lib/hatchCrypto";

// ── configuration ─────────────────────────────────────────────────────────────
assert.equal(honeywellConfig({}), null, "no consumer key/secret means Honeywell is off");
assert.equal(honeywellConfig({ HONEYWELL_CONSUMER_KEY: "key" }), null, "both are required");
assert.equal(honeywellRedirectUri({}), "https://homehub-production-5db0.up.railway.app/api/honeywell/callback");
assert.equal(honeywellRedirectUri({ HOMEHUB_APP_URL: "https://example.test/" }), "https://example.test/api/honeywell/callback");
assert.equal(honeywellRedirectUri({ HONEYWELL_REDIRECT_URI: "https://x.test/cb", HOMEHUB_APP_URL: "https://y.test" }), "https://x.test/cb");
const env = { HONEYWELL_CONSUMER_KEY: " consumer-key ", HONEYWELL_CONSUMER_SECRET: "consumer-secret", HOMEHUB_APP_URL: "https://home.test" };
const config = honeywellConfig(env)!;
assert.deepEqual(config, { consumerKey: "consumer-key", consumerSecret: "consumer-secret", redirectUri: "https://home.test/api/honeywell/callback" });

// The test-server override is ignored in production.
const prodAuthorize = new URL(buildHoneywellAuthorizeUrl(config, "s", { NODE_ENV: "production", HONEYWELL_API_URL: "http://127.0.0.1:1" }));
assert.equal(prodAuthorize.origin + prodAuthorize.pathname, "https://api.honeywellhome.com/oauth2/authorize");
assert.equal(prodAuthorize.searchParams.get("response_type"), "code");
assert.equal(prodAuthorize.searchParams.get("client_id"), "consumer-key");
assert.equal(prodAuthorize.searchParams.get("redirect_uri"), config.redirectUri);
assert.equal(prodAuthorize.searchParams.get("state"), "s");
assert.ok(!prodAuthorize.toString().includes("consumer-secret"), "the secret never goes in the browser's link");

// ── encryption purposes are separate ──────────────────────────────────────────
const sealed = encryptSecret("refresh-token", "session-secret", HONEYWELL_TOKEN_PURPOSE);
assert.equal(decryptSecret(sealed, "session-secret", HONEYWELL_TOKEN_PURPOSE), "refresh-token");
assert.equal(decryptSecret(sealed, "session-secret", SPOTIFY_TOKEN_PURPOSE), null, "a Honeywell token can't be read as a Spotify one");

// ── token responses ───────────────────────────────────────────────────────────
assert.deepEqual(parseHoneywellTokens({ access_token: "at", refresh_token: "rt", expires_in: "1799" }, 1_000), { accessToken: "at", refreshToken: "rt", expiresAt: 1_800_000 });
assert.equal(parseHoneywellTokens({ access_token: "at" }, 0).refreshToken, null);
assert.equal(parseHoneywellTokens({ access_token: "at", expires_in: "soon" }, 0).expiresAt, 1_799_000, "a junk expiry falls back to about 30 minutes");
assert.throws(() => parseHoneywellTokens({}), HoneywellError);

// ── shaping readings ──────────────────────────────────────────────────────────
const LOCATIONS = [
  {
    locationID: 559589,
    name: " Cabin ",
    streetAddress: "1 Lake Rd",
    devices: [
      {
        deviceClass: "Thermostat", deviceType: "Thermostat", deviceID: "LCC-B82CA00245E5", macID: "B82CA00245E5",
        userDefinedDeviceName: "Living room", name: "T9", units: "Fahrenheit", isAlive: true,
        indoorTemperature: 64.5, indoorHumidity: 31.4, outdoorTemperature: 12,
        changeableValues: { mode: "Heat", heatSetpoint: 62, coolSetpoint: 80, thermostatSetpointStatus: "PermanentHold" },
        operationStatus: { mode: "Heat", fanRequest: false },
      },
      { deviceClass: "LeakDetector", deviceID: "LD-1", name: "Basement" },
      {
        deviceClass: "Thermostat", deviceID: "TCC-1", name: "Bunk room", units: "Celsius", isAlive: false,
        indoorTemperature: 7, changeableValues: { mode: "Off", heatSetpoint: 5, thermostatSetpointStatus: "NoHold" },
      },
    ],
  },
  { name: "Empty", devices: "not a list" },
];
const readings = parseHoneywellLocations(LOCATIONS);
assert.equal(readings.length, 2, "thermostats only; leak detectors and broken locations are skipped");
assert.deepEqual(readings[0], {
  provider: "honeywell", place: "Cabin", name: "Living room", unit: "F",
  temperature: 64.5, humidity: 31, outdoorTemperature: 12, mode: "heat",
  heatSetpoint: 62, coolSetpoint: 80, hold: "permanent", online: true, running: "heating",
});
assert.equal(readings[1].unit, "C");
assert.equal(readings[1].mode, "off");
assert.equal(readings[1].hold, "schedule");
assert.equal(readings[1].online, false);
assert.equal(readings[1].humidity, null, "no humidity when the device doesn't report it");
const exposed = JSON.stringify(readings);
for (const secret of ["LCC-B82CA00245E5", "B82CA00245E5", "559589", "Lake Rd"]) {
  assert.ok(!exposed.includes(secret), `device ids, MACs, location ids and addresses never leave the server: ${secret}`);
}
assert.deepEqual(parseHoneywellLocations(null), []);
assert.deepEqual(parseHoneywellLocations({ error: "x" }), []);
assert.match(honeywellProblemMessage("reconnect"), /Settings → Connections → Thermostats/);

// ── against a pretend Resideo server ──────────────────────────────────────────
type Call = { method: string; path: string; query: URLSearchParams; auth: string | null; body: URLSearchParams | null };
const calls: Call[] = [];
let tokenCount = 0;
let refreshMode: "ok" | "rotate" | "refused" | "down" = "ok";
let locationsMode: "ok" | "expire-once" | "down" | "rate" = "ok";

async function readBody(req: IncomingMessage): Promise<string> {
  let raw = "";
  for await (const chunk of req) raw += chunk;
  return raw;
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", "http://fake");
  const raw = await readBody(req);
  const call: Call = { method: req.method ?? "GET", path: url.pathname, query: url.searchParams, auth: req.headers.authorization ?? null, body: raw ? new URLSearchParams(raw) : null };
  calls.push(call);
  const json = (status: number, body: unknown) => {
    res.writeHead(status, { "Content-Type": "application/json" });
    res.end(JSON.stringify(body));
  };
  if (url.pathname === "/oauth2/token") {
    assert.equal(call.auth, `Basic ${Buffer.from("consumer-key:consumer-secret").toString("base64")}`, "the token endpoint gets Basic auth");
    const grant = call.body?.get("grant_type");
    if (grant === "authorization_code") {
      if (call.body?.get("code") !== "good-code") return json(400, { error: "invalid_grant" });
      assert.equal(call.body?.get("redirect_uri"), "https://home.test/api/honeywell/callback");
      tokenCount += 1;
      return json(200, { access_token: `access-${tokenCount}`, refresh_token: "refresh-1", expires_in: "1799" });
    }
    if (grant === "refresh_token") {
      if (refreshMode === "refused") return json(401, { fault: { faultstring: "Invalid refresh token refresh-1" } });
      if (refreshMode === "down") return json(503, {});
      tokenCount += 1;
      return json(200, { access_token: `access-${tokenCount}`, ...(refreshMode === "rotate" ? { refresh_token: `refresh-${tokenCount}` } : {}), expires_in: "1799" });
    }
    return json(400, { error: "unsupported_grant_type" });
  }
  if (url.pathname === "/v2/locations") {
    assert.equal(call.query.get("apikey"), "consumer-key", "every API call carries the apikey");
    if (locationsMode === "down") return json(500, { message: "planned maintenance" });
    if (locationsMode === "rate") return json(429, {});
    if (locationsMode === "expire-once") {
      locationsMode = "ok";
      return json(401, { fault: "expired" });
    }
    if (call.auth !== `Bearer access-${tokenCount}`) return json(401, { fault: "bad token" });
    return json(200, LOCATIONS);
  }
  json(404, {});
});
await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
process.env.HONEYWELL_API_URL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

// The test server is used outside production.
assert.ok(buildHoneywellAuthorizeUrl(config, "s").startsWith(process.env.HONEYWELL_API_URL));

// Exchanging the code from the callback.
const tokens = await exchangeHoneywellCode(config, "good-code");
assert.equal(tokens.refreshToken, "refresh-1");
await assert.rejects(exchangeHoneywellCode(config, "bad-code"), (error: unknown) => error instanceof HoneywellError && error.problem === "unavailable",
  "a failed code exchange is a failed connect, not a stored login to throw away");

// A memory token store standing in for honeywell_connections.
const stored = new Map<number, { refreshToken: string; needsReconnect: boolean }>();
let saves = 0;
let reconnectMarks = 0;
const store: HoneywellTokenStore = {
  async load(householdId) { return stored.get(householdId) ?? null; },
  async saveRefreshToken(householdId, refreshToken) {
    saves += 1;
    stored.set(householdId, { ...stored.get(householdId)!, refreshToken });
  },
  async markNeedsReconnect(householdId) {
    reconnectMarks += 1;
    stored.set(householdId, { ...stored.get(householdId)!, needsReconnect: true });
  },
};

await assert.rejects(fetchHoneywellThermostats(1, config, store), (error: unknown) => error instanceof HoneywellError && error.problem === "not_connected");

stored.set(1, { refreshToken: "refresh-1", needsReconnect: false });
calls.length = 0;
const first = await fetchHoneywellThermostats(1, config, store);
assert.equal(first.length, 2);
assert.deepEqual(calls.map(call => call.path), ["/oauth2/token", "/v2/locations"], "refresh once, then read");
calls.length = 0;
await fetchHoneywellThermostats(1, config, store);
assert.deepEqual(calls.map(call => call.path), ["/v2/locations"], "the access token is reused until it nears expiry");

// An access token that dies early is refreshed and the read retried once.
locationsMode = "expire-once";
calls.length = 0;
assert.equal((await fetchHoneywellThermostats(1, config, store)).length, 2);
assert.deepEqual(calls.map(call => call.path), ["/v2/locations", "/oauth2/token", "/v2/locations"]);

// A rotated refresh token is saved (encrypted, by the real store) right away.
forgetHoneywellSession(1);
refreshMode = "rotate";
await fetchHoneywellThermostats(1, config, store);
assert.equal(saves, 1);
assert.equal(stored.get(1)!.refreshToken, `refresh-${tokenCount}`);

// Concurrent reads share one refresh, so a rotating token is never spent twice.
forgetHoneywellSession(1);
calls.length = 0;
await Promise.all([fetchHoneywellThermostats(1, config, store), fetchHoneywellThermostats(1, config, store), fetchHoneywellThermostats(1, config, store)]);
assert.equal(calls.filter(call => call.path === "/oauth2/token").length, 1);
refreshMode = "ok";

// Resideo being down is "unavailable", and the stored login is kept.
forgetHoneywellSession(1);
refreshMode = "down";
await assert.rejects(fetchHoneywellThermostats(1, config, store), (error: unknown) => error instanceof HoneywellError && error.problem === "unavailable");
assert.equal(reconnectMarks, 0, "an outage never throws away the login");
refreshMode = "ok";

// A refused refresh token marks the connection for reconnecting, and then nothing more is sent.
forgetHoneywellSession(1);
refreshMode = "refused";
await assert.rejects(fetchHoneywellThermostats(1, config, store), (error: unknown) => error instanceof HoneywellError && error.problem === "reconnect");
assert.equal(reconnectMarks, 1);
calls.length = 0;
await assert.rejects(fetchHoneywellThermostats(1, config, store), (error: unknown) => error instanceof HoneywellError && error.problem === "reconnect");
assert.equal(calls.length, 0, "a refused login is never retried against Resideo until a parent reconnects");
refreshMode = "ok";

// A parent reconnecting while an old refresh is still under way: the old refresh
// can't put its access token back or overwrite the new login.
stored.set(4, { refreshToken: "refresh-1", needsReconnect: false });
const versions: unknown[] = [];
const versionedStore: HoneywellTokenStore = {
  async load(householdId) { return { ...stored.get(householdId)!, version: "v-old" }; },
  async saveRefreshToken(_householdId, _token, version) { versions.push(version); },
  async markNeedsReconnect(_householdId, version) { versions.push(version); },
};
refreshMode = "rotate";
calls.length = 0;
const racing = fetchHoneywellThermostats(4, config, versionedStore);
forgetHoneywellSession(4); // "Connect a different account" finished meanwhile
await racing;
assert.deepEqual(versions, ["v-old"], "a rotated token is written back only against the login that was loaded");
calls.length = 0;
await fetchHoneywellThermostats(4, config, versionedStore);
assert.deepEqual(calls.map(call => call.path), ["/oauth2/token", "/v2/locations"], "the old refresh's access token wasn't kept");
refreshMode = "ok";

// ── the cached snapshot the app reads ─────────────────────────────────────────
let clock = 1_000_000;
const now = () => clock;
stored.set(2, { refreshToken: "refresh-1", needsReconnect: false });
assert.deepEqual(await getThermostats(2, { honeywellStore: store, env: {}, now }), {
  thermostats: [],
  providers: [{ provider: "honeywell", connected: false, problem: null, problemMessage: null, readAt: null }],
}, "without app keys there's nothing to read and no network call");

calls.length = 0;
const snapshot = await getThermostats(2, { honeywellStore: store, env, now });
assert.equal(snapshot.thermostats.length, 2);
assert.equal(snapshot.providers[0].connected, true);
assert.equal(snapshot.providers[0].problem, null);
assert.equal(snapshot.providers[0].readAt, new Date(clock).toISOString());
const callsAfterFirst = calls.length;
clock += READING_TTL_MS - 1;
await getThermostats(2, { honeywellStore: store, env, now });
assert.equal(calls.length, callsAfterFirst, "polls Resideo at most every five minutes");

// While Resideo is down, the last readings stay up, marked with when they were read.
clock += 2;
locationsMode = "down";
const stale = await getThermostats(2, { honeywellStore: store, env, now });
assert.equal(stale.thermostats.length, 2);
assert.equal(stale.providers[0].problem, "unavailable");
assert.equal(stale.providers[0].readAt, snapshot.providers[0].readAt);
const callsWhileDown = calls.length;
await getThermostats(2, { honeywellStore: store, env, now });
assert.equal(calls.length, callsWhileDown, "a failure is remembered for a minute");
clock += FAILURE_TTL_MS + 1;
locationsMode = "rate";
assert.equal((await getThermostats(2, { honeywellStore: store, env, now })).providers[0].problem, "rate_limited");
locationsMode = "ok";

forgetThermostatCache(2);
const unconnected = await getThermostats(3, { honeywellStore: store, env, now });
assert.equal(unconnected.providers[0].connected, false, "a household that never connected sees no error");
assert.equal(unconnected.providers[0].problem, null);

server.close();
console.log("honeywell-client tests passed");
