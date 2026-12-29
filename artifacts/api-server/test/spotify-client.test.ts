import assert from "node:assert/strict";
import {
  SPOTIFY_SCOPES,
  SpotifyError,
  buildAuthorizeUrl,
  classifyApiError,
  createPkcePair,
  exchangeCode,
  dropSpotifyAccessToken,
  forgetSpotifySession,
  parsePlayer,
  parsePlaylists,
  parseSpeakers,
  parseTokenResponse,
  pickImage,
  pkceChallenge,
  problemMessage,
  spotifyConfig,
  spotifyRedirectUri,
  spotifySession,
  type SpotifyTokenStore,
} from "../src/lib/spotifyClient";
import { resetSpotifyLimit } from "../src/lib/spotifyLimit";
import { forgetMusicCache, getMusicState, parseMusicCommand, runMusicCommand } from "../src/lib/kioskMusic";
import { SPOTIFY_TOKEN_PURPOSE, decryptSecret, encryptSecret } from "../src/lib/hatchCrypto";

// ── configuration ─────────────────────────────────────────────────────────────
assert.equal(spotifyConfig({}), null, "no client id/secret means Spotify is off");
assert.equal(spotifyConfig({ SPOTIFY_CLIENT_ID: "id" }), null, "both are required");
assert.equal(spotifyRedirectUri({}), "https://homehub-production-5db0.up.railway.app/api/spotify/callback");
assert.equal(spotifyRedirectUri({ HOMEHUB_APP_URL: "https://example.test/" }), "https://example.test/api/spotify/callback");
assert.equal(spotifyRedirectUri({ SPOTIFY_REDIRECT_URI: "http://127.0.0.1:5173/api/spotify/callback", HOMEHUB_APP_URL: "https://x.test" }), "http://127.0.0.1:5173/api/spotify/callback");
const config = spotifyConfig({ SPOTIFY_CLIENT_ID: " client-id ", SPOTIFY_CLIENT_SECRET: "client-secret", HOMEHUB_APP_URL: "https://home.test" })!;
assert.deepEqual(config, { clientId: "client-id", clientSecret: "client-secret", redirectUri: "https://home.test/api/spotify/callback" });

// ── PKCE and the authorize link ───────────────────────────────────────────────
// RFC 7636 appendix B test vector.
assert.equal(pkceChallenge("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk"), "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM");
const pair = createPkcePair();
assert.ok(pair.verifier.length >= 43 && pair.verifier.length <= 128 && /^[A-Za-z0-9_-]+$/.test(pair.verifier));
assert.equal(pair.challenge, pkceChallenge(pair.verifier));
assert.notEqual(createPkcePair().verifier, pair.verifier);

const authorize = new URL(buildAuthorizeUrl(config, "state-123", pair.challenge));
assert.equal(authorize.origin + authorize.pathname, "https://accounts.spotify.com/authorize");
assert.equal(authorize.searchParams.get("response_type"), "code");
assert.equal(authorize.searchParams.get("client_id"), "client-id");
assert.equal(authorize.searchParams.get("redirect_uri"), config.redirectUri);
assert.equal(authorize.searchParams.get("state"), "state-123");
assert.equal(authorize.searchParams.get("code_challenge_method"), "S256");
assert.equal(authorize.searchParams.get("code_challenge"), pair.challenge);
assert.deepEqual(authorize.searchParams.get("scope")!.split(" "), SPOTIFY_SCOPES);
assert.ok(!authorize.toString().includes("client-secret"), "the secret never goes in the browser's link");
for (const scope of authorize.searchParams.get("scope")!.split(" ")) {
  assert.ok(!/modify-private|modify-public|library-modify|follow-modify/.test(scope), `no account-changing scope: ${scope}`);
}

// ── token responses ───────────────────────────────────────────────────────────
const parsed = parseTokenResponse({ access_token: "at", refresh_token: "rt", expires_in: 3600, scope: "a b" }, 1_000);
assert.deepEqual(parsed, { accessToken: "at", refreshToken: "rt", expiresAt: 3_601_000, scope: "a b" });
assert.equal(parseTokenResponse({ access_token: "at" }, 0).refreshToken, null, "a refresh without rotation keeps the old refresh token");
assert.equal(parseTokenResponse({ access_token: "at" }, 0).expiresAt, 3_600_000, "a missing expiry falls back to an hour");
assert.throws(() => parseTokenResponse({}), SpotifyError);
assert.throws(() => parseTokenResponse(null), SpotifyError);

// ── errors, in plain language ─────────────────────────────────────────────────
assert.equal(classifyApiError(403, { error: { status: 403, message: "Player command failed: Premium required", reason: "PREMIUM_REQUIRED" } }).problem, "premium");
assert.equal(classifyApiError(404, { error: { status: 404, message: "Player command failed: No active device found", reason: "NO_ACTIVE_DEVICE" } }).problem, "no_device");
assert.equal(classifyApiError(403, { error: { status: 403, message: "Player command failed: Restriction violated", reason: "UNKNOWN" } }).problem, "restricted");
assert.equal(classifyApiError(403, { error: { status: 403, message: "Check settings on developer.spotify.com/dashboard, the user may not be registered." } }).problem, "reconnect");
const limited = classifyApiError(429, null, "7");
assert.equal(limited.problem, "rate_limited");
assert.equal(limited.retryAfterMs, 7_000);
assert.equal(classifyApiError(429, null, "20000").retryAfterMs, 20_000_000, "hours of Retry-After are honoured in full");
assert.equal(classifyApiError(429, null, "9999999").retryAfterMs, 24 * 60 * 60_000, "more than a day is taken for a mistake");
assert.equal(classifyApiError(502, "<html>").problem, "unavailable");
assert.match(problemMessage("premium"), /Spotify Premium/);
assert.match(problemMessage("unavailable"), /Spotify isn't available right now/);

// ── shaping Spotify's answers for the screen ──────────────────────────────────
assert.equal(pickImage([{ url: "https://i/640", width: 640 }, { url: "https://i/300", width: 300 }, { url: "https://i/64", width: 64 }]), "https://i/300");
assert.equal(pickImage([{ url: "https://i/64", width: 64 }]), "https://i/64", "falls back to the largest there is");
assert.equal(pickImage([{ url: "http://insecure/1", width: 640 }]), null, "only https images");
assert.equal(pickImage(null), null);

const speakers = parseSpeakers({
  devices: [
    { id: "kitchen", is_active: true, name: "Kitchen", type: "Speaker", volume_percent: 41.6, supports_volume: true },
    { id: "tv", is_active: false, is_restricted: true, name: "TV", type: "TV", volume_percent: 10 },
    { id: null, name: "No id" },
    { id: "phone", is_active: false, name: "  ", type: "Smartphone", volume_percent: null, supports_volume: false },
  ],
});
assert.deepEqual(speakers.map(speaker => speaker.id), ["kitchen", "phone"], "restricted and id-less devices are left out");
assert.equal(speakers[0].volumePercent, 42);
assert.equal(speakers[0].supportsVolume, true);
assert.equal(speakers[1].name, "Speaker", "blank names get a fallback");
assert.equal(speakers[1].supportsVolume, false);
assert.deepEqual(parseSpeakers(null), []);

const song = parsePlayer({
  is_playing: true,
  progress_ms: 61_000,
  currently_playing_type: "track",
  device: { id: "kitchen", is_active: true, name: "Kitchen", type: "Speaker", volume_percent: 40, supports_volume: true },
  item: {
    type: "track",
    name: "Here Comes the Sun",
    duration_ms: 185_000,
    artists: [{ name: "The Beatles" }, { name: "" }, { name: "Guest" }],
    album: { images: [{ url: "https://i/640", width: 640 }, { url: "https://i/300", width: 300 }] },
  },
  actions: { disallows: { resuming: true } },
});
assert.ok(song);
assert.equal(song.title, "Here Comes the Sun");
assert.equal(song.subtitle, "The Beatles, Guest");
assert.equal(song.imageUrl, "https://i/300");
assert.equal(song.isPlaying, true);
assert.equal(song.speaker?.name, "Kitchen");
assert.equal(song.canSkip, true);
assert.equal(song.durationMs, 185_000);

const podcast = parsePlayer({
  is_playing: false,
  currently_playing_type: "episode",
  device: { id: "phone", name: "Phone", type: "Smartphone", volume_percent: 80 },
  item: { type: "episode", name: "Episode 12", show: { name: "A Show", images: [{ url: "https://i/show", width: 300 }] }, images: [] },
  actions: { disallows: { skipping_next: true } },
});
assert.equal(podcast?.subtitle, "A Show");
assert.equal(podcast?.imageUrl, "https://i/show", "an episode without art uses the show's");
assert.equal(podcast?.canSkip, false);
assert.equal(parsePlayer({ currently_playing_type: "ad", is_playing: true, device: { id: "k", name: "K" } })?.title, "Advertisement");
assert.equal(parsePlayer(null), null, "204 (nothing anywhere) is null");
assert.equal(parsePlayer({ is_playing: false }), null);

const playlists = parsePlaylists({
  items: [
    { id: "abc123", name: "Dinner", images: [{ url: "https://i/p", width: 300 }], tracks: { total: 40 } },
    null,
    { id: "bad id!", name: "Weird" },
    { id: "def456", name: "", images: null, items: { total: 3 } },
  ],
});
assert.deepEqual(playlists, [
  { id: "abc123", name: "Dinner", imageUrl: "https://i/p", trackCount: 40 },
  { id: "def456", name: "Untitled playlist", imageUrl: null, trackCount: 3 },
]);
assert.equal(parsePlaylists({ items: Array.from({ length: 30 }, (_, i) => ({ id: `p${i}`, name: `P${i}` })) }, 12).length, 12);

// ── commands from the screen ──────────────────────────────────────────────────
assert.deepEqual(parseMusicCommand("pause", undefined), { kind: "pause" });
assert.deepEqual(parseMusicCommand("next", {}), { kind: "next" });
assert.deepEqual(parseMusicCommand("volume", { percent: 140 }), { kind: "volume", percent: 100 });
assert.deepEqual(parseMusicCommand("volume", { percent: 33.4 }), { kind: "volume", percent: 33 });
assert.equal(parseMusicCommand("volume", { percent: "50" }), null);
assert.deepEqual(parseMusicCommand("play", {}), { kind: "play", playlistId: null, deviceId: null });
assert.deepEqual(parseMusicCommand("play", { playlistId: "abc123", deviceId: "kitchen" }), { kind: "play", playlistId: "abc123", deviceId: "kitchen" });
assert.equal(parseMusicCommand("play", { playlistId: "spotify:playlist:abc" }), null, "only bare playlist ids");
assert.equal(parseMusicCommand("transfer", {}), null);
assert.equal(parseMusicCommand("transfer", { deviceId: "../me" }), null);
assert.equal(parseMusicCommand("follow", {}), null, "nothing outside playback");
assert.equal(parseMusicCommand("shuffle", {}), null);

// ── a household session against a pretend Spotify ─────────────────────────────
type Call = { method: string; url: URL; auth: string | null; body: string };
const calls: Call[] = [];
let accessCounter = 0;
let rotate = true;
let refreshFails: "no" | "invalid_grant" = "no";
let playerAnswer: () => Response = () => new Response(null, { status: 204 });
let commandAnswer: () => Response = () => new Response(null, { status: 204 });
const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", ...headers } });

globalThis.fetch = (async (input: URL | string, init?: RequestInit) => {
  const url = new URL(String(input));
  const headers = new Headers(init?.headers);
  const body = typeof init?.body === "string" ? init.body : "";
  calls.push({ method: init?.method ?? "GET", url, auth: headers.get("authorization"), body });
  if (url.pathname === "/api/token") {
    // Settle a tick later so overlapping callers really overlap.
    await new Promise(resolve => setTimeout(resolve, 5));
    if (refreshFails === "invalid_grant") return json({ error: "invalid_grant", error_description: "Refresh token revoked" }, 400);
    accessCounter += 1;
    const form = new URLSearchParams(body);
    if (form.get("grant_type") === "authorization_code") {
      return json({ access_token: `access-${accessCounter}`, refresh_token: "first-refresh", expires_in: 3600, scope: SPOTIFY_SCOPES.join(" ") });
    }
    return json({ access_token: `access-${accessCounter}`, expires_in: 3600, ...(rotate ? { refresh_token: `refresh-${accessCounter}` } : {}) });
  }
  if (url.pathname === "/v1/me/player" && (init?.method ?? "GET") === "GET") return playerAnswer();
  if (url.pathname === "/v1/me/player/devices") return json({ devices: [{ id: "kitchen", is_active: true, name: "Kitchen", type: "Speaker", volume_percent: 30, supports_volume: true }] });
  if (url.pathname === "/v1/me/playlists") return json({ items: [{ id: "abc123", name: "Dinner", tracks: { total: 4 } }] });
  return commandAnswer();
}) as typeof fetch;

// Code exchange sends the verifier, the redirect URI and the app's credentials (server side only).
const exchanged = await exchangeCode(config, "the-code", "the-verifier");
assert.equal(exchanged.refreshToken, "first-refresh");
const exchangeCall = calls.at(-1)!;
const exchangeForm = new URLSearchParams(exchangeCall.body);
assert.equal(exchangeForm.get("grant_type"), "authorization_code");
assert.equal(exchangeForm.get("code"), "the-code");
assert.equal(exchangeForm.get("code_verifier"), "the-verifier");
assert.equal(exchangeForm.get("redirect_uri"), config.redirectUri);
assert.equal(exchangeCall.auth, `Basic ${Buffer.from("client-id:client-secret").toString("base64")}`);

class MemoryStore implements SpotifyTokenStore {
  rows = new Map<number, { refreshToken: string; needsReconnect: boolean }>();
  saved: string[] = [];
  async load(householdId: number) { return this.rows.get(householdId) ?? null; }
  async saveRefreshToken(householdId: number, refreshToken: string) {
    this.saved.push(refreshToken);
    this.rows.set(householdId, { refreshToken, needsReconnect: false });
  }
  async markNeedsReconnect(householdId: number) {
    const row = this.rows.get(householdId);
    if (row) row.needsReconnect = true;
  }
}

const store = new MemoryStore();
await assert.rejects(spotifySession(1, config, store).request("GET", "/me/player"), (error: unknown) => error instanceof SpotifyError && error.problem === "not_connected");

store.rows.set(1, { refreshToken: "stored-refresh", needsReconnect: false });
calls.length = 0;
// Three requests at once share a single refresh (a rotated token can only be used once).
await Promise.all([1, 2, 3].map(() => spotifySession(1, config, store).request("GET", "/me/player")));
assert.equal(calls.filter(call => call.url.pathname === "/api/token").length, 1, "overlapping requests share one refresh");
assert.equal(new URLSearchParams(calls[0].body).get("refresh_token"), "stored-refresh");
assert.deepEqual(store.saved, ["refresh-2"], "a rotated refresh token is saved right away");
assert.ok(calls.filter(call => call.url.pathname === "/v1/me/player").every(call => call.auth === "Bearer access-2"));

// The access token is reused until it nears expiry.
calls.length = 0;
await spotifySession(1, config, store).request("GET", "/me/player");
assert.equal(calls.filter(call => call.url.pathname === "/api/token").length, 0);

// A 401 from the API gets one fresh token and one retry.
calls.length = 0;
let first401 = true;
playerAnswer = () => {
  if (first401) { first401 = false; return json({ error: { status: 401, message: "The access token expired" } }, 401); }
  return new Response(null, { status: 204 });
};
rotate = false;
assert.equal(await spotifySession(1, config, store).request("GET", "/me/player"), null);
assert.deepEqual(calls.map(call => call.url.pathname), ["/v1/me/player", "/api/token", "/v1/me/player"]);
assert.deepEqual(store.saved, ["refresh-2"], "no rotation, nothing new saved");
playerAnswer = () => new Response(null, { status: 204 });

// Premium is required for commands; it comes back as its own problem.
commandAnswer = () => json({ error: { status: 403, message: "Player command failed: Premium required", reason: "PREMIUM_REQUIRED" } }, 403);
await assert.rejects(runMusicCommand(1, { kind: "pause" }, config, store), (error: unknown) => error instanceof SpotifyError && error.problem === "premium");

// Commands go to the right place.
commandAnswer = () => new Response(null, { status: 204 });
calls.length = 0;
await runMusicCommand(1, { kind: "volume", percent: 55 }, config, store);
await runMusicCommand(1, { kind: "transfer", deviceId: "kitchen" }, config, store);
await runMusicCommand(1, { kind: "play", playlistId: "abc123", deviceId: "kitchen" }, config, store, true);
const commands = calls.filter(call => call.url.pathname !== "/v1/me/playlists");
assert.equal(commands[0].method, "PUT");
assert.equal(commands[0].url.pathname + commands[0].url.search, "/v1/me/player/volume?volume_percent=55");
assert.deepEqual(JSON.parse(commands[1].body), { device_ids: ["kitchen"], play: true });
assert.equal(commands[2].url.pathname + commands[2].url.search, "/v1/me/player/play?device_id=kitchen");
assert.deepEqual(JSON.parse(commands[2].body), { context_uri: "spotify:playlist:abc123" });
await assert.rejects(runMusicCommand(1, { kind: "play", playlistId: "someoneElses", deviceId: null }, config, store), (error: unknown) => error instanceof SpotifyError && error.problem === "unknown_playlist", "only the household's own playlists can be started");
assert.match(problemMessage("unknown_playlist"), /playlist/);

// The music state the screen gets.
playerAnswer = () => json({ is_playing: true, device: { id: "kitchen", name: "Kitchen", type: "Speaker", volume_percent: 30 }, item: { type: "track", name: "Song", artists: [{ name: "Band" }], album: { images: [] } } });
forgetMusicCache(1);
const state = await getMusicState(1, config, store);
assert.equal(state.error, null);
assert.equal(state.nowPlaying?.title, "Song");
assert.deepEqual(state.speakers.map(speaker => speaker.name), ["Kitchen"]);
assert.deepEqual(state.playlists.map(playlist => playlist.name), ["Dinner"]);
assert.ok(!JSON.stringify(state).includes("access-"), "no token ever reaches the screen's data");

// When Spotify is down the screen still gets the playlists it already had, and a problem instead of a crash.
playerAnswer = () => json({ error: { status: 503, message: "Service unavailable" } }, 503);
await new Promise(resolve => setTimeout(resolve, 2_600)); // let the short player cache lapse
const down = await getMusicState(1, config, store);
assert.equal(down.error?.problem, "unavailable");
assert.equal(down.nowPlaying, null);
assert.deepEqual(down.speakers, []);
assert.deepEqual(down.playlists.map(playlist => playlist.name), ["Dinner"], "cached playlists survive an outage");

// Spotify's rate limit pauses everyone's calls instead of hammering it (more in spotify-calm.test.ts).
forgetMusicCache(1);
playerAnswer = () => json({ error: { status: 429, message: "API rate limit exceeded" } }, 429, { "Retry-After": "30" });
assert.equal((await getMusicState(1, config, store)).error?.problem, "rate_limited");
calls.length = 0;
await assert.rejects(spotifySession(1, config, store).request("GET", "/me/player"), (error: unknown) => error instanceof SpotifyError && error.problem === "rate_limited");
assert.equal(calls.length, 0, "no calls while paused");
resetSpotifyLimit();

// A revoked login is flagged for a parent to reconnect, and not retried.
forgetSpotifySession(2);
store.rows.set(2, { refreshToken: "revoked", needsReconnect: false });
refreshFails = "invalid_grant";
await assert.rejects(spotifySession(2, config, store).request("GET", "/me/player"), (error: unknown) => error instanceof SpotifyError && error.problem === "reconnect");
assert.equal(store.rows.get(2)?.needsReconnect, true);
calls.length = 0;
await assert.rejects(spotifySession(2, config, store).request("GET", "/me/player"), (error: unknown) => error instanceof SpotifyError && error.problem === "reconnect");
assert.equal(calls.length, 0, "a flagged login isn't tried again until it's reconnected");

// A rotated token the database won't take: tried once more, then held for the next refresh. And a database
// error's own words (it carries the values it was saving) never get out, since callers log messages.
{
  refreshFails = "no"; rotate = true;
  playerAnswer = () => new Response(null, { status: 204 });
  const dbError = () => new Error("Failed query: update spotify_connections params: SEALED-TOKEN");
  let failing = 1, tries = 0;
  const flaky: SpotifyTokenStore = {
    load: id => store.load(id),
    async saveRefreshToken(id, token) { tries++; if (failing-- > 0) throw dbError(); await store.saveRefreshToken(id, token); },
    async markNeedsReconnect() { throw dbError(); },
  };
  const ask = () => spotifySession(4, config, flaky).request("GET", "/me/player");
  const sentToken = () => new URLSearchParams(calls.filter(call => call.url.pathname === "/api/token").at(-1)!.body).get("refresh_token");
  store.rows.set(4, { refreshToken: "original", needsReconnect: false });
  await ask();
  const first = `refresh-${accessCounter}`;
  assert.deepEqual([tries, store.rows.get(4)?.refreshToken], [2, first], "one hiccup: the second try saves it");

  dropSpotifyAccessToken(4); failing = 2; tries = 0;
  await ask();
  const second = `refresh-${accessCounter}`;
  assert.deepEqual([tries, store.rows.get(4)?.refreshToken], [2, first], "both failed, and the music goes on");
  dropSpotifyAccessToken(4); rotate = false;
  await ask();
  assert.equal(sentToken(), second, "the held token is used, not the retired one in the row");
  assert.equal(store.rows.get(4)?.refreshToken, second, "and saved now, though Spotify didn't rotate it again");

  // Held for one connection only.
  dropSpotifyAccessToken(4); rotate = true; failing = 2;
  await ask();
  forgetSpotifySession(4); store.rows.set(4, { refreshToken: "reconnected", needsReconnect: false }); rotate = false;
  await ask();
  assert.equal(sentToken(), "reconnected");

  const hidden = (error: unknown) => error instanceof SpotifyError && !/SEALED|query/.test(error.message);
  dropSpotifyAccessToken(4); refreshFails = "invalid_grant";
  await assert.rejects(Promise.all([ask(), ask()]), hidden, "marking it failed");
  const unreadable: SpotifyTokenStore = { ...flaky, load: async () => { throw dbError(); } };
  await assert.rejects(spotifySession(5, config, unreadable).request("GET", "/me/player"), hidden);
  assert.ok(hidden((await getMusicState(5, config, unreadable)).error));
}

// Network failures become "unavailable", never a crash.
refreshFails = "no";
forgetSpotifySession(3);
store.rows.set(3, { refreshToken: "ok", needsReconnect: false });
globalThis.fetch = (async () => { throw new TypeError("fetch failed"); }) as typeof fetch;
await assert.rejects(spotifySession(3, config, store).request("GET", "/me/player"), (error: unknown) => error instanceof SpotifyError && error.problem === "unavailable");

// ── the refresh token at rest ─────────────────────────────────────────────────
const secret = "a-long-session-secret-for-testing-only-0123456789";
const sealed = encryptSecret("refresh-token-value", secret, SPOTIFY_TOKEN_PURPOSE);
assert.equal(decryptSecret(sealed, secret, SPOTIFY_TOKEN_PURPOSE), "refresh-token-value");
assert.equal(decryptSecret(sealed, secret), null, "a Spotify token can't be read with the Hatch key");
assert.equal(decryptSecret(encryptSecret("hatch-password", secret), secret, SPOTIFY_TOKEN_PURPOSE), null, "and the other way round");

console.log("spotify-client: all checks passed");
