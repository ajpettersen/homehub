import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import {
  RING_BACKOFF_START_MS,
  RING_CLIENT_ID,
  RING_DEVICE_NAME,
  RingError,
  fetchRing,
  forgetRingSession,
  parseRingDevices,
  parseRingHistory,
  parseRingTokens,
  refreshRingToken,
  rememberRingSession,
  ringHardwareId,
  ringHosts,
  ringProblemMessage,
  ringSignIn,
  type RingTokenStore,
} from "../src/lib/ringClient";
import { forgetRingCache, getRingSnapshot } from "../src/lib/ringStatus";
import { HONEYWELL_TOKEN_PURPOSE, RING_TOKEN_PURPOSE, SIMPLISAFE_TOKEN_PURPOSE, decryptSecret, encryptSecret } from "../src/lib/hatchCrypto";
// @ts-expect-error a plain .mjs helper shared with scripts/fake-ring.mjs
import { FAKE_RING_CODE, FAKE_RING_LOGIN, fakeRingDevices, fakeRingHistory, startFakeRing } from "./fakeRing.mjs";

const isProblem = (problem: string) => (error: unknown) => error instanceof RingError && error.problem === problem;
const src = path.resolve("src");
const read = (file: string) => readFileSync(path.join(src, file), "utf8");

// ── the code is the limit: sign in, register the session, and read ────────────
const client = read("lib/ringClient.ts");
const ringFiles = [client, read("lib/ringStatus.ts"), read("lib/ringConnection.ts"), read("routes/ring.ts")];
const posts = [...client.matchAll(/fetch\(`\$\{(\w+)\(\)\}([^`]*)`,\s*\{\s*method:\s*"POST"/g)].map(match => `${match[1]}${match[2]}`);
assert.deepEqual(posts.sort(), ["apiBase/clients_api/session", "appApiBase/api/v1/clap/ticket/request/signalsocket", "oauthBase/oauth/token"], "the only POSTs are signing in, registering the session, and a live view's signalling ticket");
// Every address this file can call, in full.
const called = [...client.matchAll(/fetch\(`\$\{(\w+)\(\)\}([^`]*)`/g)].map(match => `${match[1]}${match[2].replace(/\$\{[^}]*\}/g, "*")}`);
assert.deepEqual([...new Set(called)].sort(), [
  "apiBase*", // ringGet: the two reads below
  "apiBase/clients_api/device", // telling Ring where to push rings and motion (tellRingPushToken, one PATCH)
  "apiBase/clients_api/session",
  "appApiBase/api/v1/clap/ticket/request/signalsocket",
  "oauthBase/oauth/token",
  "snapsBase/snapshots/next/*?max-wait-ms=5000", // the latest still picture; never forced, never a recording
]);
assert.equal((client.match(/\bfetch\(/g) ?? []).length, called.length, "no fetch with an address this test can't read");
// The one PATCH: this login's push token, to its own "device" entry (what Ring's app does after
// signing in). Never a camera, a setting or a per-camera subscription.
const patches = [...client.matchAll(/fetch\(`\$\{(\w+)\(\)\}([^`]*)`,\s*\{\s*method:\s*"PATCH"/g)].map(match => `${match[1]}${match[2]}`);
assert.deepEqual(patches, ["apiBase/clients_api/device"]);
assert.ok(!/subscribe/i.test(client), "no per-camera motion or ring subscriptions");
for (const text of ringFiles) {
  const withoutPushToken = text.replace(/fetch\(`\$\{apiBase\(\)\}\/clients_api\/device`, \{\s*method: "PATCH"/, "");
  assert.ok(!/method:\s*"(PUT|PATCH|DELETE)"/.test(withoutPushToken), "nothing else changes anything at Ring");
  assert.ok(!/\/recording|share\/play|siren_|floodlight_light|devices\/v1|commands\/v1|device_rpc|dings\/active|extras=force|snapshots\/(?!next\/)/i.test(text), "no recordings, sirens, lights, settings or intercom unlock");
}
// Every API read is one of two GETs.
const gets = [...client.matchAll(/ringGet\(householdId, store, [`"]([^`"]*)[`"]/g)].map(match => match[1].replace(/\$\{[^}]*\}/g, "*"));
assert.deepEqual([...new Set(gets)].sort(), ["/clients_api/doorbots/*/history?limit=*", "/clients_api/ring_devices"]);
// The wall screen and voice reach Ring only through routes/kioskRing.ts (a live view of an allowed
// camera; test:ring-live-view pins down exactly what), and the AI assistant has no Ring tool.
for (const dir of ["routes", "lib"]) {
  for (const file of readdirSync(path.join(src, dir))) {
    if (!/^(kiosk|voice)/i.test(file) && file !== "ai.ts" && file !== "aiLiveContext.ts") continue;
    if (file === "kioskRing.ts") continue;
    assert.ok(!/\bring(Client|Status|Connection|Router|LiveView)\b/.test(read(`${dir}/${file}`)), `${dir}/${file} must not reach Ring`);
  }
}
const index = read("routes/index.ts");
assert.ok(index.indexOf("router.use(ringRouter)") > index.indexOf("router.use(requireApprovedHousehold)"), "mounted only behind sign-in");
const routes = read("routes/ring.ts");
const guards = [...routes.matchAll(/^router\.(\w+)\("([^"]+)", (?:async )?\(req, res\) => \{\n  const scope = (require\w+)\(res\);/gm)].map(match => `${match[1]} ${match[2]} ${match[3]}`);
assert.equal(guards.length, (routes.match(/^router\.\w+\(/gm) ?? []).length, "every Ring route starts with its guard");
assert.deepEqual(guards, [
  "get /ring/connection requireParent",
  "post /ring/connection requireAdmin",
  "delete /ring/connection requireAdmin",
  "get /ring/devices requireParent",
  "get /ring/events requireParent",
  "get /ring/cameras requireParent",
  "put /ring/cameras/:key requireAdmin",
  "put /ring/wall-settings requireAdmin",
  "post /ring/view requireParent",
  "delete /ring/view/:id requireParent",
  "post /ring/still requireParent",
], "parents only; connecting, disconnecting and what the wall screen may show need an administrator");
assert.ok(!/failures\.delete\(scope/.test(routes), "a successful connect never clears the day's wrong tries");
for (const [, logged] of routes.matchAll(/req\.log\.\w+\((\{[^}]*\})/g)) {
  assert.equal(logged, "{ reason: reason(err) }", "logs carry a reason code, never the error, the login or the code");
}

// ── encryption purpose, hosts, hardware id ────────────────────────────────────
const sealed = encryptSecret("rt", "session-secret", RING_TOKEN_PURPOSE);
assert.equal(decryptSecret(sealed, "session-secret", RING_TOKEN_PURPOSE), "rt");
assert.equal(decryptSecret(sealed, "session-secret", SIMPLISAFE_TOKEN_PURPOSE), null, "a Ring token can't be read as another kind");
assert.equal(decryptSecret(sealed, "session-secret", HONEYWELL_TOKEN_PURPOSE), null);
assert.deepEqual(ringHosts({ NODE_ENV: "production", RING_OAUTH_URL: "http://127.0.0.1:1", RING_API_URL: "http://127.0.0.1:1" }), { oauth: "https://oauth.ring.com", api: "https://api.ring.com", appApi: "https://prd-api-us.prd.rings.solutions", signal: "wss://api.prod.signalling.ring.devices.a2z.com", snaps: "https://app-snaps.ring.com" }, "the test overrides are ignored in production");
assert.deepEqual(ringHosts({ NODE_ENV: "development", RING_OAUTH_URL: "http://127.0.0.1:9/", RING_API_URL: "http://127.0.0.1:8" }), { oauth: "http://127.0.0.1:9", api: "http://127.0.0.1:8", appApi: "https://prd-api-us.prd.rings.solutions", signal: "wss://api.prod.signalling.ring.devices.a2z.com", snaps: "https://app-snaps.ring.com" });
const hardwareId = ringHardwareId(7, "session-secret");
assert.match(hardwareId, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-a[0-9a-f]{3}-[0-9a-f]{12}$/);
assert.equal(ringHardwareId(7, "session-secret"), hardwareId, "the same every time, so both sign-in steps and every refresh agree");
assert.notEqual(ringHardwareId(8, "session-secret"), hardwareId);
assert.notEqual(ringHardwareId(7, "another-secret"), hardwareId);

// ── tokens ────────────────────────────────────────────────────────────────────
assert.deepEqual(parseRingTokens({ access_token: "at", refresh_token: "rt", expires_in: 3600 }, 0), { accessToken: "at", refreshToken: "rt", expiresAt: 3_600_000 });
assert.throws(() => parseRingTokens({ access_token: "at" }), isProblem("unavailable"), "an answer without a refresh token is never accepted");
assert.throws(() => parseRingTokens({ access_token: "at", refresh_token: "" }), isProblem("unavailable"));
assert.throws(() => parseRingTokens(null), isProblem("unavailable"));
assert.match(ringProblemMessage("too_many_codes"), /10 minutes/);

// ── devices and events ────────────────────────────────────────────────────────
const devices = parseRingDevices(fakeRingDevices());
assert.deepEqual(devices, [
  { name: "Front Door", kind: "doorbell", battery: 74, online: true },
  { name: "Driveway", kind: "camera", battery: 75, online: true },
  { name: "Backyard Floodlight", kind: "camera", battery: null, online: false },
  { name: "Hallway Chime", kind: "chime", battery: null, online: true },
]);
assert.deepEqual(parseRingDevices({ doorbots: [{ id: 1, description: "" }, { description: "no id" }, null, { id: "abc", description: "bad id" }] }), [{ name: "Doorbell", kind: "doorbell", battery: null, online: null }]);
assert.deepEqual(parseRingDevices(null), []);
assert.deepEqual(parseRingDevices({ doorbots: "nope" }), []);
const NOW = Date.parse("2026-12-12T18:00:00Z");
const history = parseRingHistory(fakeRingHistory("1001", NOW), { name: "Front Door", kind: "doorbell" });
assert.deepEqual(history.map(event => [event.kind, event.answered]), [["ding", false], ["motion", null], ["ding", true]], "live views are left out");
assert.equal(history[0].at, "2026-12-12T17:56:00.000Z");
assert.deepEqual(parseRingHistory({ error: "x" }, { name: "x", kind: "camera" }), []);
for (const exposed of [JSON.stringify(devices), JSON.stringify(history)]) {
  for (const secret of ["aa:bb", "Elm St", "Edina", "44.889", "loc-secret", "owner@example.com", "Parent", "1001", "7001", "cocoa", "recording", "human"]) {
    assert.ok(!exposed.includes(secret), `no ids, addresses, owners or recordings: ${secret}`);
  }
}

// ── a pretend Ring ────────────────────────────────────────────────────────────
let mode = "ok";
const ring = await startFakeRing({ mode: () => mode });
process.env.NODE_ENV = "test";
process.env.RING_OAUTH_URL = ring.url;
process.env.RING_API_URL = ring.url;
const tokenCalls = (grant?: string) => ring.state.calls.filter((call: { path: string; grant?: string }) => call.path === "/oauth/token" && (!grant || call.grant === grant)).length;

try {
  // The two-step sign-in: the password alone gets "we texted a code"; the same again with the code gets tokens.
  const first = await ringSignIn({ ...FAKE_RING_LOGIN, hardwareId });
  assert.deepEqual(first, { kind: "code", via: "sms", hint: "+1xxxxxxxx89" });
  assert.equal(ring.state.codesSent, 1);
  await assert.rejects(ringSignIn({ ...FAKE_RING_LOGIN, code: "000000", hardwareId }), isProblem("wrong_code"));
  assert.equal(ring.state.codesSent, 1, "a try with a code doesn't make Ring send another");
  const second = await ringSignIn({ ...FAKE_RING_LOGIN, code: FAKE_RING_CODE, hardwareId });
  assert.ok(second.kind === "tokens");
  assert.equal(second.tokens.refreshToken, "fake-refresh-1");
  assert.deepEqual([...ring.state.hardwareIds], [hardwareId], "one hardware id through both steps");

  // A rejected login, and failures that aren't the password's fault.
  await assert.rejects(ringSignIn({ email: FAKE_RING_LOGIN.email, password: "wrong", hardwareId }), isProblem("wrong_login"));
  await assert.rejects(ringSignIn({ email: "nobody@example.com", password: FAKE_RING_LOGIN.password, code: FAKE_RING_CODE, hardwareId }), isProblem("wrong_login"));
  mode = "too_many";
  await assert.rejects(ringSignIn({ ...FAKE_RING_LOGIN, hardwareId }), isProblem("too_many_codes"));
  mode = "down";
  await assert.rejects(ringSignIn({ ...FAKE_RING_LOGIN, hardwareId }), isProblem("unavailable"), "an outage is not a wrong password");
  mode = "rate";
  await assert.rejects(ringSignIn({ ...FAKE_RING_LOGIN, hardwareId }), isProblem("rate_limited"));
  mode = "ok";

  // ── a household's stored login ──────────────────────────────────────────────
  const HOUSEHOLD = 7;
  type Row = { refreshToken: string; hardwareId: string; needsReconnect: boolean; version: number };
  const rows = new Map<number, Row>();
  const saved: string[] = [];
  let failSaves = 0;
  const store: RingTokenStore = {
    async load(householdId) {
      const row = rows.get(householdId);
      return row ? { ...row } : null;
    },
    async saveRefreshToken(householdId, refreshToken, version) {
      if (failSaves > 0) { failSaves -= 1; throw new Error("database is away"); }
      const row = rows.get(householdId);
      if (!row || row.version !== version) return;
      rows.set(householdId, { ...row, refreshToken, version: row.version + 1 });
      saved.push(refreshToken);
    },
    async markNeedsReconnect(householdId, version) {
      const row = rows.get(householdId);
      if (row && row.version === version) rows.set(householdId, { ...row, needsReconnect: true, version: row.version + 1 });
    },
  };
  let clock = Date.now();
  const now = () => clock;

  await assert.rejects(fetchRing(HOUSEHOLD, store, now), isProblem("not_connected"));

  // Right after connecting, the sign-in's own access token is used: no refresh is spent.
  rows.set(HOUSEHOLD, { refreshToken: second.tokens.refreshToken, hardwareId, needsReconnect: false, version: 1 });
  rememberRingSession(HOUSEHOLD, second.tokens, hardwareId);
  const before = tokenCalls("refresh_token");
  const reading = await fetchRing(HOUSEHOLD, store, now);
  assert.equal(tokenCalls("refresh_token"), before);
  assert.deepEqual(reading.devices.map(device => device.name), ["Front Door", "Driveway", "Backyard Floodlight", "Hallway Chime"]);
  assert.deepEqual(reading.events.map(event => `${event.device}:${event.kind}`), ["Driveway:motion", "Front Door:ding", "Front Door:motion", "Driveway:motion", "Front Door:ding"], "every device's events, newest first");
  assert.equal(reading.eventsPartial, false);
  assert.ok(!ring.state.calls.some((call: { path: string }) => call.path.includes("/3001/") || call.path.includes("/4001/")), "chimes and other devices have no history to read");
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.deepEqual(ring.state.sessions.at(-1), { hardware_id: hardwareId, metadata: { api_version: "11", device_model: RING_DEVICE_NAME }, os: "android" }, "Ring lists the login as HomeHub");

  // Rotation: the access token runs out, one refresh happens even with several readers,
  // and Ring's new refresh token is saved at once.
  clock += 2 * 60 * 60_000;
  await Promise.all([fetchRing(HOUSEHOLD, store, now), fetchRing(HOUSEHOLD, store, now), fetchRing(HOUSEHOLD, store, now)]);
  assert.equal(tokenCalls("refresh_token"), before + 1, "refreshes run one at a time");
  assert.deepEqual(saved, ["fake-refresh-2"]);
  assert.equal(rows.get(HOUSEHOLD)!.refreshToken, "fake-refresh-2");
  // …and the next refresh uses the rotated token (the old one is dead at Ring).
  clock += 2 * 60 * 60_000;
  await fetchRing(HOUSEHOLD, store, now);
  assert.deepEqual(saved, ["fake-refresh-2", "fake-refresh-3"]);
  await assert.rejects(refreshRingToken("fake-refresh-1", hardwareId), isProblem("reconnect"), "Ring refuses a refresh token it already replaced");

  // An access token that stops working early: one fresh token, one retry.
  ring.expireAccessToken();
  const again = await fetchRing(HOUSEHOLD, store, now);
  assert.equal(again.devices.length, 4);
  assert.equal(saved.at(-1), "fake-refresh-4");

  // A database hiccup while saving the rotated token gets one more try.
  failSaves = 1;
  clock += 2 * 60 * 60_000;
  await fetchRing(HOUSEHOLD, store, now);
  assert.equal(rows.get(HOUSEHOLD)!.refreshToken, "fake-refresh-5");

  // The database stays away for both tries: the rotated token is held in memory,
  // the read still works, and the next refresh uses and saves the held token.
  failSaves = 2;
  clock += 2 * 60 * 60_000;
  assert.equal((await fetchRing(HOUSEHOLD, store, now)).devices.length, 4);
  assert.equal(rows.get(HOUSEHOLD)!.refreshToken, "fake-refresh-5", "the row still has the retired token");
  clock += 2 * 60 * 60_000;
  await fetchRing(HOUSEHOLD, store, now);
  assert.equal(rows.get(HOUSEHOLD)!.refreshToken, "fake-refresh-7", "the held token was used, and its replacement saved");
  assert.equal(rows.get(HOUSEHOLD)!.needsReconnect, false);

  // One device's history failing doesn't hide the rest.
  mode = "history_down";
  const partial = await fetchRing(HOUSEHOLD, store, now);
  assert.equal(partial.eventsPartial, true);
  assert.ok(partial.events.length > 0 && partial.events.every(event => event.device === "Front Door"));
  mode = "ok";

  // An outage keeps the stored login, and backs off instead of hammering Ring.
  clock += 2 * 60 * 60_000;
  mode = "down";
  let calls = tokenCalls();
  await assert.rejects(fetchRing(HOUSEHOLD, store, now), isProblem("unavailable"));
  assert.equal(tokenCalls(), calls + 1);
  await assert.rejects(fetchRing(HOUSEHOLD, store, now), isProblem("unavailable"));
  assert.equal(tokenCalls(), calls + 1, "nothing is sent during the back-off");
  assert.equal(rows.get(HOUSEHOLD)!.needsReconnect, false, "an outage never ends the connection");
  assert.equal(rows.get(HOUSEHOLD)!.refreshToken, "fake-refresh-7");
  clock += RING_BACKOFF_START_MS + 1;
  await assert.rejects(fetchRing(HOUSEHOLD, store, now), isProblem("unavailable"));
  assert.equal(tokenCalls(), calls + 2);
  clock += RING_BACKOFF_START_MS + 1;
  await assert.rejects(fetchRing(HOUSEHOLD, store, now), isProblem("unavailable"));
  assert.equal(tokenCalls(), calls + 2, "the wait doubles");
  mode = "rate";
  clock += 2 * RING_BACKOFF_START_MS;
  await assert.rejects(fetchRing(HOUSEHOLD, store, now), isProblem("rate_limited"));
  // A token answer without a refresh token: the one we hold is kept.
  mode = "no_refresh";
  clock += 60 * 60_000;
  await assert.rejects(fetchRing(HOUSEHOLD, store, now), isProblem("unavailable"));
  assert.equal(rows.get(HOUSEHOLD)!.needsReconnect, false);
  assert.ok(rows.get(HOUSEHOLD)!.refreshToken.startsWith("fake-refresh-"), "never replaced with nothing");
  // (The fake did rotate, so line the stored token up with it again, as a reconnect would.)
  rows.set(HOUSEHOLD, { ...rows.get(HOUSEHOLD)!, refreshToken: ring.state.refreshToken, version: rows.get(HOUSEHOLD)!.version + 1 });
  forgetRingSession(HOUSEHOLD);
  mode = "ok";
  assert.equal((await fetchRing(HOUSEHOLD, store, now)).devices.length, 4, "back to normal once Ring is");

  // Ring refuses the stored login (password changed, HomeHub removed in the Ring app):
  // marked for reconnecting, and nothing more is sent.
  clock += 2 * 60 * 60_000;
  mode = "revoked";
  calls = tokenCalls();
  await assert.rejects(fetchRing(HOUSEHOLD, store, now), isProblem("reconnect"));
  assert.equal(rows.get(HOUSEHOLD)!.needsReconnect, true);
  assert.equal(tokenCalls(), calls + 1);
  mode = "ok";
  clock += 24 * 60 * 60_000;
  await assert.rejects(fetchRing(HOUSEHOLD, store, now), isProblem("reconnect"));
  await assert.rejects(fetchRing(HOUSEHOLD, store, now), isProblem("reconnect"));
  assert.equal(tokenCalls(), calls + 1, "a refused login is never retried");

  // A refresh that finishes after a parent reconnected can't overwrite the new login.
  const fresh = await ringSignIn({ ...FAKE_RING_LOGIN, code: FAKE_RING_CODE, hardwareId });
  assert.ok(fresh.kind === "tokens");
  rows.set(HOUSEHOLD, { refreshToken: fresh.tokens.refreshToken, hardwareId, needsReconnect: false, version: 100 });
  forgetRingSession(HOUSEHOLD);
  const slow = fetchRing(HOUSEHOLD, store, now); // starts a refresh with version 100
  rows.set(HOUSEHOLD, { refreshToken: "newer-login", hardwareId, needsReconnect: false, version: 200 });
  forgetRingSession(HOUSEHOLD);
  await slow.catch(() => undefined);
  assert.equal(rows.get(HOUSEHOLD)!.refreshToken, "newer-login");

  // ── what the app is given (cached) ──────────────────────────────────────────
  const OTHER = 8;
  forgetRingCache(OTHER);
  assert.deepEqual(await getRingSnapshot(OTHER, store, now), { connected: false, devices: [], events: [], eventsPartial: false, problem: null, problemMessage: null, readAt: null });
  // The database can't say (before migration 0088 the table isn't there): no warning card for a household that never connected.
  const broken: RingTokenStore = { ...store, load: async () => { throw new Error("relation does not exist"); } };
  forgetRingSession(9);
  assert.equal((await getRingSnapshot(9, broken, now)).connected, false);
  const login = await ringSignIn({ ...FAKE_RING_LOGIN, code: FAKE_RING_CODE, hardwareId });
  assert.ok(login.kind === "tokens");
  rows.set(OTHER, { refreshToken: login.tokens.refreshToken, hardwareId, needsReconnect: false, version: 1 });
  rememberRingSession(OTHER, login.tokens, hardwareId);
  forgetRingCache(OTHER);
  const good = await getRingSnapshot(OTHER, store, now);
  assert.equal(good.connected, true);
  assert.equal(good.devices.length, 4);
  assert.equal(good.problem, null);
  const apiCalls = ring.state.calls.length;
  await getRingSnapshot(OTHER, store, now);
  assert.equal(ring.state.calls.length, apiCalls, "cached for two minutes");
  // Ring goes away: the last reading stays, with its time and a plain message.
  mode = "down";
  clock += 5 * 60_000;
  const stale = await getRingSnapshot(OTHER, store, now);
  assert.equal(stale.problem, "unavailable");
  assert.equal(stale.devices.length, 4);
  assert.equal(stale.readAt, good.readAt);
  mode = "ok";
} finally {
  await ring.close();
}

console.log("ring-client tests passed");
