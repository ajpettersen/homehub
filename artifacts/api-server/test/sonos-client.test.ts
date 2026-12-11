import assert from "node:assert/strict";
import {
  SONOS_SCOPE,
  SonosError,
  buildSonosAuthorizeUrl,
  classifySonosError,
  exchangeSonosCode,
  fetchSonosHouseholds,
  forgetSonosSession,
  parseSonosGroups,
  parseSonosMetadata,
  parseSonosTokenResponse,
  parseSonosVolume,
  sonosConfig,
  sonosProblemMessage,
  sonosRedirectUri,
  sonosSession,
  type SonosTokenStore,
} from "../src/lib/sonosClient";
import { findRoomsInText, forgetSonosCache, getSonosState, parseSonosCommand, runSonosCommand } from "../src/lib/kioskSonos";
import { SONOS_TOKEN_PURPOSE, SPOTIFY_TOKEN_PURPOSE, decryptSecret, encryptSecret } from "../src/lib/hatchCrypto";
import type { SpotifyTokenStore } from "../src/lib/spotifyClient";
// @ts-expect-error plain JS test helper
import { FAKE_CLIENT_ID, FAKE_CLIENT_SECRET, FAKE_HOUSEHOLD, fakePlay, startFakeSonos } from "./fake-sonos.mjs";

const KITCHEN = "RINCON_KITCHEN01400";
const LIVING = "RINCON_LIVING01400";
const BASEMENT = "RINCON_BASEMENT01400";
const UPSTAIRS = "RINCON_UPSTAIRS01400";
const PATIO = "RINCON_PATIO01400";

// ── configuration ─────────────────────────────────────────────────────────────
assert.equal(sonosConfig({}), null, "no client id/secret means Sonos is off");
assert.equal(sonosConfig({ SONOS_CLIENT_ID: "id" }), null, "both are required");
assert.equal(sonosRedirectUri({}), "https://homehub-production-5db0.up.railway.app/api/sonos/callback");
assert.equal(sonosRedirectUri({ HOMEHUB_APP_URL: "https://example.test/" }), "https://example.test/api/sonos/callback");
assert.equal(sonosRedirectUri({ SONOS_REDIRECT_URI: "https://x.test/cb", HOMEHUB_APP_URL: "https://y.test" }), "https://x.test/cb");

// ── the authorize link ───────────────────────────────────────────────────────
const prodConfig = sonosConfig({ SONOS_CLIENT_ID: " cid ", SONOS_CLIENT_SECRET: "secret", HOMEHUB_APP_URL: "https://home.test" })!;
assert.deepEqual(prodConfig, { clientId: "cid", clientSecret: "secret", redirectUri: "https://home.test/api/sonos/callback" });
const authorize = new URL(buildSonosAuthorizeUrl(prodConfig, "state-1"));
assert.equal(authorize.origin + authorize.pathname, "https://api.sonos.com/login/v3/oauth");
assert.equal(authorize.searchParams.get("response_type"), "code");
assert.equal(authorize.searchParams.get("client_id"), "cid");
assert.equal(authorize.searchParams.get("state"), "state-1");
assert.equal(authorize.searchParams.get("scope"), SONOS_SCOPE);
assert.equal(SONOS_SCOPE, "playback-control-all");
assert.equal(authorize.searchParams.get("redirect_uri"), prodConfig.redirectUri);
assert.ok(!authorize.toString().includes("secret"), "the secret never goes in the browser's link");

// The test-only URL overrides are ignored in production.
process.env.SONOS_LOGIN_URL = "http://127.0.0.1:1/login/v3";
process.env.NODE_ENV = "production";
assert.ok(buildSonosAuthorizeUrl(prodConfig, "s").startsWith("https://api.sonos.com/"));
process.env.NODE_ENV = "test";
assert.ok(buildSonosAuthorizeUrl(prodConfig, "s").startsWith("http://127.0.0.1:1/"));

// ── tokens and errors ─────────────────────────────────────────────────────────
assert.deepEqual(parseSonosTokenResponse({ access_token: "a", refresh_token: "r", expires_in: 86400 }, 1_000), { accessToken: "a", refreshToken: "r", expiresAt: 86_401_000 });
assert.equal(parseSonosTokenResponse({ access_token: "a" }, 0).refreshToken, null);
assert.throws(() => parseSonosTokenResponse({}), SonosError);
assert.equal(classifySonosError(404, { errorCode: "ERROR_GROUP_CHANGED" }).problem, "group_changed");
assert.equal(classifySonosError(404, { groupStatus: "GROUP_STATUS_GONE" }).problem, "group_changed");
assert.equal(classifySonosError(401, { errorCode: "ERROR_NOT_AUTHORIZED" }).problem, "reconnect");
assert.equal(classifySonosError(499, { errorCode: "ERROR_PLAYBACK_NO_CONTENT" }).problem, "failed");
assert.equal(classifySonosError(400, { errorCode: "ERROR_INVALID_OBJECT_ID" }).problem, "unknown_room");
assert.equal(classifySonosError(429, null, "7").retryAfterMs, 7_000);
assert.equal(classifySonosError(429, null, "99999").retryAfterMs, 600_000);
assert.equal(classifySonosError(503, "<html>").problem, "unavailable");
assert.match(sonosProblemMessage("unavailable"), /Sonos isn't available right now/);

// ── shaping Sonos's answers ───────────────────────────────────────────────────
const parsedGroups = parseSonosGroups({
  groups: [
    { id: "RINCON_B:1", name: "Basement + 1", coordinatorId: "RINCON_B", playbackState: "PLAYBACK_STATE_PLAYING", playerIds: ["RINCON_K", "RINCON_B", "RINCON_GHOST"] },
    { id: "RINCON_P:2", name: "Patio", coordinatorId: "RINCON_P", playbackState: "PLAYBACK_STATE_IDLE", playerIds: ["RINCON_P", "RINCON_K"] },
    { id: "bad id with spaces", name: "x", coordinatorId: "RINCON_X", playerIds: ["RINCON_X"] },
    null,
  ],
  players: [{ id: "RINCON_K", name: "Kitchen" }, { id: "RINCON_B", name: "Basement" }, { id: "RINCON_P", name: "" }, { id: "RINCON_X", name: "X" }],
});
assert.deepEqual(parsedGroups.groups.map(g => [g.id, g.roomIds, g.playback]), [
  ["RINCON_B:1", ["RINCON_B", "RINCON_K"], "playing"],
  ["RINCON_P:2", ["RINCON_P"], "idle"],
], "coordinator first; unknown players dropped; a room is only in one group; malformed groups dropped");
assert.deepEqual(parsedGroups.rooms.map(r => r.name), ["Basement", "Kitchen", "Speaker"]);
assert.deepEqual(parseSonosMetadata({ container: { name: "Radio", service: { name: "Spotify" } }, currentItem: { track: { name: "Song", artist: { name: "Band" }, imageUrl: "http://192.168.1.5:1400/getaa?x" } } }),
  { title: "Song", subtitle: "Band", imageUrl: null, source: "Spotify" }, "local http artwork is dropped");
assert.equal(parseSonosMetadata({})?.title, undefined);
assert.equal(parseSonosVolume({ volume: 104 }), 100);
assert.equal(parseSonosVolume({ volume: 30, fixed: true }), null);

// ── validating the screen's commands ──────────────────────────────────────────
assert.deepEqual(parseSonosCommand("play", { roomId: KITCHEN }), { kind: "play", roomId: KITCHEN });
assert.equal(parseSonosCommand("play", {}), null);
assert.equal(parseSonosCommand("play", { roomId: "../households" }), null);
assert.equal(parseSonosCommand("play", { roomId: "x".repeat(65) }), null);
assert.deepEqual(parseSonosCommand("volume", { roomId: KITCHEN, percent: 140 }), { kind: "volume", roomId: KITCHEN, percent: 100 });
assert.deepEqual(parseSonosCommand("volumeBy", { roomId: KITCHEN, delta: -500 }), { kind: "volumeBy", roomId: KITCHEN, delta: -50 });
assert.deepEqual(parseSonosCommand("everywhere", {}), { kind: "everywhere", roomId: null });
assert.deepEqual(parseSonosCommand("move", { toRoomId: PATIO }), { kind: "move", toRoomId: PATIO, fromRoomId: null });
assert.equal(parseSonosCommand("move", {}), null);
for (const action of ["favorites", "playlists", "settings", "loadStreamUrl", "constructor", "__proto__"]) {
  assert.equal(parseSonosCommand(action, { roomId: KITCHEN }), null, `no ${action} from the kiosk`);
}

// ── room names in what someone said ───────────────────────────────────────────
const named = [{ id: "k", name: "Kitchen" }, { id: "l", name: "Living Room" }, { id: "b", name: "Basement" }, { id: "kids", name: "Kids Room" }];
assert.deepEqual(findRoomsInText(named, "play it in the kitchen and the living room").map(r => r.id), ["l", "k"]);
assert.deepEqual(findRoomsInText(named, "turn the basement down").map(r => r.id), ["b"]);
assert.deepEqual(findRoomsInText(named, "stop the music in the kids room").map(r => r.id), ["kids"]);
assert.deepEqual(findRoomsInText(named, "play it everywhere").map(r => r.id), []);

// ── the encrypted refresh token ───────────────────────────────────────────────
const sealed = encryptSecret("refresh-me", "session-secret", SONOS_TOKEN_PURPOSE);
assert.equal(decryptSecret(sealed, "session-secret", SONOS_TOKEN_PURPOSE), "refresh-me");
assert.equal(decryptSecret(sealed, "session-secret", SPOTIFY_TOKEN_PURPOSE), null, "a Sonos token can't be read as a Spotify one");
assert.ok(!sealed.includes("refresh-me"));

// ── against the fake Sonos ────────────────────────────────────────────────────
const fake = await startFakeSonos();
process.env.SONOS_LOGIN_URL = fake.loginUrl;
process.env.SONOS_API_URL = fake.apiUrl;
const config = { clientId: FAKE_CLIENT_ID, clientSecret: FAKE_CLIENT_SECRET, redirectUri: "https://home.test/api/sonos/callback" };

function memoryStore() {
  const saved: string[] = [];
  let row: { refreshToken: string; sonosHouseholdId: string; needsReconnect: boolean } | null = null;
  const store: SonosTokenStore & { set(token: string): void; saved: string[]; row(): typeof row } = {
    saved,
    set(token) { row = { refreshToken: token, sonosHouseholdId: FAKE_HOUSEHOLD, needsReconnect: false }; },
    row: () => row,
    async load() { await new Promise(r => setTimeout(r, 5)); return row ? { ...row } : null; },
    async saveRefreshToken(_household, token) { saved.push(token); if (row) row.refreshToken = token; },
    async markNeedsReconnect() { if (row) row.needsReconnect = true; },
  };
  return store;
}

try {
  // Connecting: code → tokens → the household.
  const tokens = await exchangeSonosCode(config, "fake-code");
  assert.equal(tokens.refreshToken, "rt-1");
  assert.deepEqual(await fetchSonosHouseholds(config, tokens.accessToken), [FAKE_HOUSEHOLD]);
  await assert.rejects(exchangeSonosCode(config, "wrong-code"), (e: SonosError) => e.problem === "reconnect");
  await assert.rejects(exchangeSonosCode({ ...config, clientSecret: "nope" }, "fake-code"), SonosError);

  // Not connected yet.
  const empty = memoryStore();
  const notConnected = await getSonosState(1, config, empty);
  assert.equal(notConnected.error?.problem, "not_connected");

  // Refreshes are one at a time, and a rotated refresh token is saved right away.
  const store = memoryStore();
  store.set("rt-1");
  const session = sonosSession(2, config, store);
  await Promise.all([session.request("GET", "/households"), session.request("GET", "/households"), session.request("GET", "/households")]);
  assert.equal(fake.state.refreshCount, 1, "three calls at once share one refresh");
  assert.deepEqual(store.saved, ["rt-2"]);

  // An idle house: every room on its own.
  forgetSonosCache(2);
  let state = await getSonosState(2, config, store);
  assert.equal(state.error, null);
  assert.equal(state.rooms.length, 5);
  assert.equal(state.groups.length, 5);
  assert.ok(state.groups.every(g => g.playback === "idle" && g.nowPlaying === null && g.volume === 20));
  assert.ok(!fake.state.calls.some((c: string) => c.endsWith("/playbackMetadata")), "idle groups skip the metadata call");

  // Play on a room with nothing queued: the speaker refuses, in plain words.
  await assert.rejects(runSonosCommand(2, { kind: "play", roomId: PATIO }, config, store), (e: SonosError) => e.problem === "failed");

  // Music in the kitchen; "add the basement".
  fakePlay(fake.state, [KITCHEN]);
  await runSonosCommand(2, { kind: "add", roomId: BASEMENT, toRoomId: null }, config, store);
  state = await getSonosState(2, config, store);
  const kitchenGroup = state.groups.find(g => g.roomIds.includes(KITCHEN))!;
  assert.deepEqual(kitchenGroup.roomIds, [KITCHEN, BASEMENT], "joined the playing group, kitchen still leads");
  assert.equal(kitchenGroup.playback, "playing");
  assert.equal(kitchenGroup.nowPlaying?.title, "Here Comes the Sun");
  assert.equal(kitchenGroup.nowPlaying?.source, "Spotify");

  // Volume per group, absolute and relative.
  await runSonosCommand(2, { kind: "volume", roomId: BASEMENT, percent: 45 }, config, store);
  await runSonosCommand(2, { kind: "volumeBy", roomId: KITCHEN, delta: -10 }, config, store);
  state = await getSonosState(2, config, store);
  assert.equal(state.groups.find(g => g.roomIds.includes(KITCHEN))!.volume, 35);

  // "Play it everywhere": one group with every room, the kitchen still leading.
  await runSonosCommand(2, { kind: "everywhere", roomId: null }, config, store);
  state = await getSonosState(2, config, store);
  assert.equal(state.groups.length, 1);
  assert.equal(state.groups[0].coordinatorId, KITCHEN);
  assert.equal(state.groups[0].roomIds.length, 5);

  // "Stop the music upstairs": just upstairs leaves.
  await runSonosCommand(2, { kind: "remove", roomId: UPSTAIRS }, config, store);
  state = await getSonosState(2, config, store);
  assert.equal(state.groups.find(g => g.roomIds.includes(UPSTAIRS))!.roomIds.length, 1);
  assert.equal(state.groups.find(g => g.roomIds.includes(UPSTAIRS))!.playback, "idle");
  assert.equal(state.groups.find(g => g.roomIds.includes(KITCHEN))!.roomIds.length, 4);

  // "Play this upstairs": the music moves, the other rooms drop out.
  await runSonosCommand(2, { kind: "move", toRoomId: UPSTAIRS, fromRoomId: KITCHEN }, config, store);
  state = await getSonosState(2, config, store);
  const moved = state.groups.find(g => g.roomIds.includes(UPSTAIRS))!;
  assert.deepEqual(moved.roomIds, [UPSTAIRS]);
  assert.equal(moved.playback, "playing");
  assert.equal(state.groups.find(g => g.roomIds.includes(KITCHEN))!.playback, "idle");

  // Pause and skip go to the room's current group.
  await runSonosCommand(2, { kind: "next", roomId: UPSTAIRS }, config, store);
  await runSonosCommand(2, { kind: "pause", roomId: UPSTAIRS }, config, store);
  state = await getSonosState(2, config, store);
  assert.equal(state.groups.find(g => g.roomIds.includes(UPSTAIRS))!.playback, "paused");
  assert.match(state.groups.find(g => g.roomIds.includes(UPSTAIRS))!.nowPlaying!.title, /\(next\)/);

  // Someone regrouped between our look and the command: one quiet retry.
  const original = globalThis.fetch;
  let regroupedOnce = false;
  globalThis.fetch = (async (input: URL | string, init?: RequestInit) => {
    const url = String(input);
    if (!regroupedOnce && url.includes("/playback/play")) {
      regroupedOnce = true;
      // Simulate the Sonos app moving things around right now.
      fakePlay(fake.state, [UPSTAIRS, PATIO], "Another Song");
    }
    return original(input, init);
  }) as typeof fetch;
  await runSonosCommand(2, { kind: "play", roomId: UPSTAIRS }, config, store);
  globalThis.fetch = original;
  assert.ok(regroupedOnce);

  // Unknown rooms never reach Sonos.
  const before = fake.state.calls.length;
  await assert.rejects(runSonosCommand(2, { kind: "play", roomId: "RINCON_NOTHERE01400" }, config, store), (e: SonosError) => e.problem === "unknown_room");
  assert.equal(fake.state.calls.slice(before).filter((c: string) => c.startsWith("POST")).length, 0);

  // Spotify on a Sonos room: Spotify Connect to the coordinator's speaker, by name.
  const spotifyCalls: string[] = [];
  const spotifyStore: SpotifyTokenStore = {
    async load() { return { refreshToken: "s-rt", needsReconnect: false }; },
    async saveRefreshToken() {},
    async markNeedsReconnect() {},
  };
  globalThis.fetch = (async (input: URL | string, init?: RequestInit) => {
    const url = String(input);
    if (url.startsWith("https://accounts.spotify.com/")) return Response.json({ access_token: "sat", expires_in: 3600 });
    if (url.startsWith("https://api.spotify.com/")) {
      spotifyCalls.push(`${init?.method ?? "GET"} ${url.replace("https://api.spotify.com/v1", "")} ${init?.body ?? ""}`);
      if (url.endsWith("/me/player/devices")) {
        return Response.json({ devices: [
          { id: "phone1", name: "Kitchen", type: "Smartphone", is_active: false, volume_percent: 50 },
          { id: "sonos-kitchen", name: "Kitchen", type: "Speaker", is_active: false, volume_percent: 20 },
        ] });
      }
      return new Response(null, { status: 204 });
    }
    return original(input, init);
  }) as typeof fetch;
  const spotify = { config: { clientId: "s", clientSecret: "s", redirectUri: "https://x" }, store: spotifyStore };
  await runSonosCommand(2, { kind: "spotify", roomId: KITCHEN }, config, store, spotify);
  assert.deepEqual(spotifyCalls.at(-1), 'PUT /me/player {"device_ids":["sonos-kitchen"],"play":true}', "the Sonos speaker, not a phone with the same name");
  await assert.rejects(runSonosCommand(2, { kind: "spotify", roomId: PATIO }, config, store, spotify), (e: SonosError) => e.problem === "spotify_not_found");
  await assert.rejects(runSonosCommand(2, { kind: "spotify", roomId: PATIO }, config, store, null), (e: SonosError) => e.problem === "spotify_problem");
  globalThis.fetch = original;

  // Rate limits: Sonos's 429 pauses us, and the screen keeps its last rooms meanwhile.
  forgetSonosCache(2);
  await getSonosState(2, config, store);
  fake.state.rateLimit = 1;
  await assert.rejects(runSonosCommand(2, { kind: "pause", roomId: KITCHEN }, config, store), (e: SonosError) => e.problem === "rate_limited");
  const callsWhilePaused = fake.state.calls.length;
  const limited = await getSonosState(2, config, store);
  assert.equal(limited.error?.problem, "rate_limited");
  assert.equal(limited.rooms.length, 5, "last rooms kept while rate-limited");
  assert.equal(fake.state.calls.length, callsWhilePaused, "no calls to Sonos during the pause");
  forgetSonosSession(2);

  // The kiosk's own command cap.
  forgetSonosCache(3);
  const capStore = memoryStore();
  capStore.set(fake.state.refreshToken);
  for (let i = 0; i < 40; i += 1) await runSonosCommand(3, { kind: "volume", roomId: KITCHEN, percent: 10 }, config, capStore);
  await assert.rejects(runSonosCommand(3, { kind: "volume", roomId: KITCHEN, percent: 10 }, config, capStore), (e: SonosError) => e.problem === "rate_limited");

  // A revoked login marks the connection "needs reconnect" and stops trying.
  forgetSonosSession(3);
  forgetSonosCache(3);
  fake.state.revoke = true;
  const revoked = await getSonosState(3, config, capStore);
  assert.equal(revoked.error?.problem, "reconnect");
  assert.equal(capStore.row()!.needsReconnect, true);
  const refreshesBefore = fake.state.refreshCount;
  forgetSonosCache(3);
  assert.equal((await getSonosState(3, config, capStore)).error?.problem, "reconnect");
  assert.equal(fake.state.refreshCount, refreshesBefore, "no more refresh attempts once it needs reconnecting");

  // A revoked API key: a fresh token is refused too. Marked, paused, no refresh loop.
  const keyStore = memoryStore();
  fake.state.revoke = false;
  keyStore.set(fake.state.refreshToken);
  forgetSonosSession(4);
  forgetSonosCache(4);
  const goodKey = await getSonosState(4, config, keyStore);
  assert.equal(goodKey.error, null);
  forgetSonosCache(4);
  const badKey = { ...config, clientId: "revoked-key" };
  // Same token cache, wrong API key → 401 even after refresh.
  const refusedState = await getSonosState(4, badKey, keyStore);
  assert.equal(refusedState.error?.problem, "reconnect");
  assert.equal(keyStore.row()!.needsReconnect, true);
  const callsAfterRefusal = fake.state.calls.length;
  forgetSonosCache(4);
  await getSonosState(4, badKey, keyStore);
  assert.equal(fake.state.calls.length, callsAfterRefusal, "paused after a refused fresh token");

  // An outage is held for a while instead of retried on every poll.
  forgetSonosSession(5);
  forgetSonosCache(5);
  const outageStore = memoryStore();
  outageStore.set(fake.state.refreshToken);
  const realFetch = globalThis.fetch;
  let outageCalls = 0;
  globalThis.fetch = (async (input: URL | string, init?: RequestInit) => {
    if (String(input).startsWith(fake.apiUrl)) { outageCalls += 1; throw new TypeError("fetch failed"); }
    return realFetch(input, init);
  }) as typeof fetch;
  assert.equal((await getSonosState(5, config, outageStore)).error?.problem, "unavailable");
  await new Promise(r => setTimeout(r, 3_100));
  assert.equal((await getSonosState(5, config, outageStore)).error?.problem, "unavailable");
  assert.equal(outageCalls, 1, "no second call to Sonos during the outage hold");
  globalThis.fetch = realFetch;

  // A reconnect while a refresh is running: the old refresh can't overwrite the new login.
  forgetSonosSession(6);
  forgetSonosCache(6);
  const raceStore = memoryStore();
  raceStore.set(fake.state.refreshToken);
  const racing = sonosSession(6, config, raceStore).request("GET", "/households");
  forgetSonosSession(6); // a parent reconnects right now
  await assert.rejects(racing, (e: SonosError) => e.problem === "unavailable");
  assert.equal(raceStore.saved.length, 0, "the stale refresh didn't save its rotated token");
} finally {
  await fake.close();
}

console.log("sonos-client tests passed");
