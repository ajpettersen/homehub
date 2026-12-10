import assert from "node:assert/strict";
import {
  PLAYER_SCOPES,
  REMOTE_SCOPES,
  SPOTIFY_SCOPES,
  SpotifyError,
  buildAuthorizeUrl,
  dropSpotifyAccessToken,
  forgetSpotifySession,
  getSpotifyAccessToken,
  missingScopes,
  spotifySession,
  type SpotifyTokenStore,
} from "../src/lib/spotifyClient";
import { PLAYER_TOKEN_LIMIT, RECONNECT_FOR_PLAYER, checkPlayerAccess, createRateLimiter } from "../src/lib/spotifyPlayerAccess";

// ── scopes ────────────────────────────────────────────────────────────────────
assert.deepEqual(PLAYER_SCOPES, ["streaming", "user-read-email", "user-read-private"]);
assert.deepEqual(SPOTIFY_SCOPES, [...REMOTE_SCOPES, ...PLAYER_SCOPES], "new connections ask for both");
for (const scope of SPOTIFY_SCOPES) {
  assert.ok(!/modify-private|modify-public|library-modify|follow-modify|ugc-image/.test(scope), `nothing that changes the account: ${scope}`);
}
const config = { clientId: "id", clientSecret: "secret", redirectUri: "https://home.test/api/spotify/callback" };
const asked = new URL(buildAuthorizeUrl(config, "s", "c")).searchParams.get("scope")!.split(" ");
for (const scope of PLAYER_SCOPES) assert.ok(asked.includes(scope), `the connect link asks for ${scope}`);

const oldGrant = REMOTE_SCOPES.join(" ");
assert.deepEqual(missingScopes(oldGrant), PLAYER_SCOPES, "a connection made before the player lacks all three");
assert.deepEqual(missingScopes(SPOTIFY_SCOPES.join(" ")), []);
assert.deepEqual(missingScopes(`  ${[...SPOTIFY_SCOPES].reverse().join("   ")} `), [], "order and spacing don't matter");
assert.deepEqual(missingScopes(`${oldGrant} streaming`), ["user-read-email", "user-read-private"]);
assert.deepEqual(missingScopes(""), PLAYER_SCOPES, "nothing saved counts as missing");
assert.deepEqual(missingScopes(null), PLAYER_SCOPES);
assert.deepEqual(missingScopes("streamingx user-read-emails"), PLAYER_SCOPES, "no partial matches");
assert.deepEqual(missingScopes(oldGrant, REMOTE_SCOPES), [], "an old connection still has everything the remote needs");

// ── who may get a player token ────────────────────────────────────────────────
const fullGrant = { needsReconnect: false, scopes: SPOTIFY_SCOPES.join(" ") };
assert.equal(checkPlayerAccess({ isLinkedAdult: true, configured: true, connection: fullGrant }), null, "a parent with a current connection gets one");

const kid = checkPlayerAccess({ isLinkedAdult: false, configured: true, connection: fullGrant });
assert.equal(kid?.status, 403);
assert.equal(kid?.problem, "not_allowed", "not an approved adult linked to a parent record: refused first");
assert.equal(checkPlayerAccess({ isLinkedAdult: false, configured: false, connection: null })?.problem, "not_allowed", "the account check comes before anything else");

assert.equal(checkPlayerAccess({ isLinkedAdult: true, configured: false, connection: fullGrant })?.problem, "not_set_up");
assert.equal(checkPlayerAccess({ isLinkedAdult: true, configured: true, connection: null })?.problem, "not_connected");
assert.equal(checkPlayerAccess({ isLinkedAdult: true, configured: true, connection: { ...fullGrant, needsReconnect: true } })?.problem, "reconnect");
const old = checkPlayerAccess({ isLinkedAdult: true, configured: true, connection: { needsReconnect: false, scopes: oldGrant } });
assert.equal(old?.problem, "player_scopes");
assert.equal(old?.status, 409);
assert.equal(old?.error, RECONNECT_FOR_PLAYER);
assert.match(RECONNECT_FOR_PLAYER, /^Reconnect Spotify to play on this computer/);

// ── rate limit ────────────────────────────────────────────────────────────────
assert.ok(PLAYER_TOKEN_LIMIT.max >= 4 && PLAYER_TOKEN_LIMIT.max <= 30, "enough for normal use, not unlimited");
const allow = createRateLimiter(3, 60_000);
assert.ok(allow("parent-a", 0));
assert.ok(allow("parent-a", 1_000));
assert.ok(allow("parent-a", 2_000));
assert.equal(allow("parent-a", 3_000), false, "the fourth within a minute is refused");
assert.ok(allow("parent-b", 3_000), "per account");
assert.equal(allow("parent-a", 59_999), false);
assert.ok(allow("parent-a", 60_001), "the window slides");

// ── the token itself ──────────────────────────────────────────────────────────
let refreshes = 0;
globalThis.fetch = (async (input: URL | string, init?: RequestInit) => {
  const url = new URL(String(input));
  if (url.pathname === "/api/token") {
    await new Promise(resolve => setTimeout(resolve, 5));
    refreshes += 1;
    assert.equal(new URLSearchParams(String(init?.body)).get("grant_type"), "refresh_token");
    return new Response(JSON.stringify({ access_token: `access-${refreshes}`, refresh_token: `rotated-${refreshes}`, expires_in: 3600 }), { status: 200 });
  }
  return new Response(null, { status: 204 });
}) as typeof fetch;

const rows = new Map<number, { refreshToken: string; needsReconnect: boolean }>([[7, { refreshToken: "stored", needsReconnect: false }]]);
const saved: string[] = [];
const store: SpotifyTokenStore = {
  async load(householdId) { return rows.get(householdId) ?? null; },
  async saveRefreshToken(householdId, refreshToken) { saved.push(refreshToken); rows.set(householdId, { refreshToken, needsReconnect: false }); },
  async markNeedsReconnect(householdId) { const row = rows.get(householdId); if (row) row.needsReconnect = true; },
};

forgetSpotifySession(7);
// The browser and the wall screen asking at the same moment share one refresh.
const [forBrowser, forBrowser2] = await Promise.all([
  getSpotifyAccessToken(7, config, store),
  getSpotifyAccessToken(7, config, store),
  spotifySession(7, config, store).request("GET", "/me/player"),
]);
assert.equal(refreshes, 1, "one refresh, so a rotated refresh token is never used twice");
assert.deepEqual(saved, ["rotated-1"]);
assert.equal(forBrowser.token, "access-1");
assert.equal(forBrowser2.token, "access-1");
assert.ok(forBrowser.expiresAt > Date.now() + 59 * 60_000, "about an hour left");
assert.ok(!JSON.stringify(forBrowser).includes("rotated") && !JSON.stringify(forBrowser).includes("stored"), "the refresh token is never handed out");

// Reused until close to expiry: asking again doesn't refresh.
await getSpotifyAccessToken(7, config, store);
assert.equal(refreshes, 1);

// After Spotify rejects a token early, the player can ask for a fresh one (still one refresh at a time).
dropSpotifyAccessToken(7);
const fresh = await getSpotifyAccessToken(7, config, store);
assert.equal(refreshes, 2);
assert.equal(fresh.token, "access-2");
assert.deepEqual(saved, ["rotated-1", "rotated-2"], "the stored login itself is kept, just refreshed");

// A revoked login doesn't produce a token.
forgetSpotifySession(8);
rows.set(8, { refreshToken: "x", needsReconnect: true });
await assert.rejects(getSpotifyAccessToken(8, config, store), (error: unknown) => error instanceof SpotifyError && error.problem === "reconnect");
await assert.rejects(getSpotifyAccessToken(9, config, store), (error: unknown) => error instanceof SpotifyError && error.problem === "not_connected");

console.log("spotify-player: all checks passed");
