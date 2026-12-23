import assert from "node:assert/strict";
import { SpotifyError, problemMessage, type SpotifyTokenStore } from "../src/lib/spotifyClient";
import { parseMusicCommand, runMusicCommand } from "../src/lib/kioskMusic";
import {
  EXPLICIT_LIMITS,
  askedExplicitSong,
  cleanSearchQuery,
  cleanVersionQuery,
  isCleanVersionOf,
  songKey,
  songNameSaid,
  songTitle,
  type SongEntry,
  forgetSearchCache,
  parseSearchResults,
  pickBestResult,
  searchMusic,
  type MusicSearchResults,
} from "../src/lib/musicSearch";

// Search and kid-safe playback, against a pretend Spotify (fetch is replaced).

const config = { clientId: "client-id", clientSecret: "client-secret", redirectUri: "https://home.test/api/spotify/callback" };

// ── a pretend Spotify ─────────────────────────────────────────────────────────
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const track = (id: string, name: string, explicit: boolean, artistIds: string[] = ["tswift"]) => ({
  type: "track", id, name, explicit, uri: `spotify:track:${id}`,
  artists: artistIds.map(artistId => ({ id: artistId, name: artistId === "tswift" ? "Taylor Swift" : "Someone Else" })),
  album: { images: [{ url: "https://i/a64", width: 64 }] },
});
const TRACKS: Record<string, ReturnType<typeof track>> = {
  clean1: track("clean1", "Shake It Off", false),
  dirty1: track("dirty1", "Rude Song", true),
};
const SEARCH = {
  tracks: { items: [TRACKS.clean1, TRACKS.dirty1, track("dirty2", "Another Rude One", true), null, { id: "bad id", name: "x" }, { ...track("noflag", "No Flag", false), explicit: undefined }] },
  artists: { items: [{ id: "tswift", name: "Taylor Swift", images: [] }] },
  albums: { items: [{ id: "moana", name: "Moana (Original Motion Picture Soundtrack)", artists: [{ name: "Various Artists" }], images: [] }] },
  playlists: { items: [null, { id: "pl1", name: "Kids Party", owner: { id: "spotify", display_name: "Spotify" }, images: [] }, { id: "mine1", name: "Our Mix", owner: { id: "me", display_name: "AJ" }, images: [] }] },
};

type Call = { method: string; path: string; search: URLSearchParams; body: unknown };
const calls: Call[] = [];
let playlistItems: () => Response = () => json({ error: { status: 403, message: "Forbidden" } }, 403);

globalThis.fetch = (async (input: URL | string, init?: RequestInit) => {
  const url = new URL(String(input));
  const method = init?.method ?? "GET";
  const raw = typeof init?.body === "string" && init.body ? init.body : null;
  if (url.pathname === "/api/token") return json({ access_token: "access", expires_in: 3600 });
  const path = url.pathname.replace(/^\/v1/, "");
  calls.push({ method, path, search: url.searchParams, body: raw ? JSON.parse(raw) : null });
  if (path === "/search") {
    if (url.searchParams.get("type") === "track") {
      // An artist's songs, by name (top tracks aren't available anymore).
      const offset = Number(url.searchParams.get("offset") ?? 0);
      const page = offset === 0
        ? [TRACKS.clean1, TRACKS.dirty1, track("other", "Not Hers", false, ["someone"]), track("clean2", "Love Story", false, ["someone", "tswift"])]
        : [];
      return json({ tracks: { items: page } });
    }
    return json(SEARCH);
  }
  const trackMatch = /^\/tracks\/(\w+)$/.exec(path);
  if (trackMatch) return TRACKS[trackMatch[1]] ? json(TRACKS[trackMatch[1]]) : json({ error: { status: 404, message: "Non existing id" } }, 404);
  if (path === "/albums/moana/tracks") return json({ total: 3, items: [TRACKS.clean1, { ...TRACKS.dirty1 }, { ...track("clean3", "You're Welcome", false), is_playable: true }] });
  if (path === "/albums/allrude/tracks") return json({ total: 1, items: [TRACKS.dirty1] });
  if (path === "/artists/tswift") return json({ id: "tswift", name: "Taylor Swift" });
  if (/^\/playlists\/\w+\/items$/.test(path)) return playlistItems();
  if (path === "/me/playlists") return json({ items: [{ id: "mine1", name: "Our Mix", tracks: { total: 2 } }] });
  if (path === "/me/player/play") return new Response(null, { status: 204 });
  return json({ error: { status: 404, message: "Not found" } }, 404);
}) as typeof fetch;

class MemoryStore implements SpotifyTokenStore {
  async load() { return { refreshToken: "refresh", needsReconnect: false, spotifyUserId: "me" }; }
  async saveRefreshToken() {}
  async markNeedsReconnect() {}
}
const store = new MemoryStore();
const lastPlay = () => calls.filter(call => call.path === "/me/player/play").at(-1);

// ── cleaning what was typed ───────────────────────────────────────────────────
assert.equal(cleanSearchQuery("  taylor \n swift  "), "taylor swift");
assert.equal(cleanSearchQuery("   "), null);
assert.equal(cleanSearchQuery(42), null);
assert.equal(cleanSearchQuery("x".repeat(500))?.length, 100, "long searches are cut");

// ── explicit songs are left out unless allowed ─────────────────────────────────
const clean = parseSearchResults(SEARCH, false, "me");
assert.deepEqual(clean.tracks.map(result => result.id), ["clean1"], "explicit songs are hidden by default");
assert.equal(clean.hiddenExplicit, 3, "a song without the explicit flag counts as explicit");
assert.deepEqual(clean.playlists.map(result => result.id), ["mine1"], "other people's playlists are hidden (and nulls skipped)");
assert.equal(clean.playlists[0].subtitle, "Playlist · AJ");
assert.deepEqual(parseSearchResults(SEARCH, false, null).playlists, [], "no account id: no playlists at all");
assert.equal(clean.artists[0].subtitle, "Artist");
const everything = parseSearchResults(SEARCH, true);
assert.deepEqual(everything.tracks.map(result => result.id), ["clean1", "dirty1", "dirty2", "noflag"], "with explicit music allowed, all songs show");
assert.deepEqual(everything.playlists.map(result => result.id), ["pl1", "mine1"]);
assert.equal(everything.tracks[1].explicit, true);
assert.equal(everything.hiddenExplicit, 0);
assert.deepEqual(parseSearchResults(null, false), { tracks: [], artists: [], albums: [], playlists: [], hiddenExplicit: 0 });

// ── searching: no extra scopes, limited, remembered ─────────────────────────────
forgetSearchCache();
calls.length = 0;
const found = await searchMusic(1, "Taylor Swift", false, config, store);
assert.equal(found.tracks.length, 1);
assert.deepEqual(found.playlists.map(result => result.id), ["mine1"], "the connected account's id comes from the store");
const searchCall = calls.find(call => call.path === "/search")!;
assert.equal(searchCall.search.get("type"), "track,artist,album,playlist");
assert.ok(Number(searchCall.search.get("limit")) <= 10, "Spotify allows at most 10 per type");
await searchMusic(1, "taylor swift", false, config, store);
assert.equal(calls.filter(call => call.path === "/search").length, 1, "the same search is remembered");
const allowed = await searchMusic(1, "taylor swift", true, config, store);
assert.equal(allowed.tracks.length, 4, "the setting is part of what's remembered, so turning it on shows more");
assert.equal(calls.filter(call => call.path === "/search").length, 2);
for (let i = 0; i < 30; i++) await searchMusic(2, `search ${i}`, false, config, store);
await assert.rejects(searchMusic(2, "one too many", false, config, store),
  (error: unknown) => error instanceof SpotifyError && error.problem === "rate_limited", "30 searches a minute per household");
await searchMusic(2, "search 3", false, config, store); // remembered searches don't count
await searchMusic(3, "another household", false, config, store);
forgetSearchCache(2);
await searchMusic(2, "fresh again", false, config, store);

// ── what the screen may send ───────────────────────────────────────────────────
assert.deepEqual(parseMusicCommand("play-item", { type: "album", id: "moana", deviceId: "kitchen" }),
  { kind: "play_item", item: { type: "album", id: "moana" }, deviceId: "kitchen" });
assert.deepEqual(parseMusicCommand("play-item", { type: "track", id: "clean1" }), { kind: "play_item", item: { type: "track", id: "clean1" }, deviceId: null });
assert.equal(parseMusicCommand("play-item", { type: "show", id: "abc" }), null, "only songs, artists, albums and playlists");
assert.equal(parseMusicCommand("play-item", { type: "track", id: "spotify:track:abc" }), null, "bare ids only");
assert.equal(parseMusicCommand("play-item", { type: "track", id: "../me/tracks" }), null);
assert.equal(parseMusicCommand("play-item", { type: "track" }), null);

// ── playing a result, kid-safe ─────────────────────────────────────────────────
const play = (type: "track" | "artist" | "album" | "playlist", id: string, allowExplicit: boolean, householdId = 10) =>
  runMusicCommand(householdId, { kind: "play_item", item: { type, id }, deviceId: "kitchen" }, config, store, allowExplicit);
const refusedWith = (problem: string) => (error: unknown) => error instanceof SpotifyError && error.problem === problem;

await play("track", "clean1", false);
assert.deepEqual(lastPlay()?.body, { uris: ["spotify:track:clean1"] });
assert.equal(lastPlay()?.search.get("device_id"), "kitchen");
calls.length = 0;
await assert.rejects(play("track", "dirty1", false), refusedWith("explicit"), "an explicit song is refused when explicit music is off");
assert.equal(lastPlay(), undefined, "nothing was played");
await assert.rejects(play("track", "missing", false), refusedWith("not_found"));
await play("track", "dirty1", true);
assert.deepEqual(lastPlay()?.body, { uris: ["spotify:track:dirty1"] }, "allowed when the setting is on");
await assert.rejects(runMusicCommand(11, { kind: "play_item", item: { type: "track", id: "dirty1" }, deviceId: null }, config, store),
  refusedWith("explicit"), "off unless the caller passes the setting");

await play("album", "moana", false);
assert.deepEqual(lastPlay()?.body, { uris: ["spotify:track:clean1", "spotify:track:clean3"] }, "an album plays without its explicit songs");
await play("album", "moana", true);
assert.deepEqual(lastPlay()?.body, { context_uri: "spotify:album:moana" }, "and in full when allowed");
await assert.rejects(play("album", "allrude", false), refusedWith("explicit"), "an all-explicit album is refused");

await play("artist", "tswift", false);
assert.deepEqual(lastPlay()?.body, { uris: ["spotify:track:clean1", "spotify:track:clean2"] }, "an artist plays their non-explicit songs, not other artists'");
await play("artist", "tswift", true);
assert.deepEqual(lastPlay()?.body, { context_uri: "spotify:artist:tswift" });

calls.length = 0;
await assert.rejects(play("playlist", "pl1", false), refusedWith("cant_filter"), "a playlist Spotify won't show the songs of can't be checked");
assert.equal(lastPlay(), undefined);
playlistItems = () => json({ id: "pl1", name: "Kids Party" }); // metadata only, no items
await assert.rejects(play("playlist", "pl1", false), refusedWith("cant_filter"));
playlistItems = () => json({ total: 3, items: [{ item: TRACKS.clean1 }, { item: TRACKS.dirty1 }, { track: track("clean4", "Old Shape", false) }, { item: null }, { item: { type: "episode", id: "ep1" } }] });
await play("playlist", "pl1", false);
assert.deepEqual(lastPlay()?.body, { uris: ["spotify:track:clean1", "spotify:track:clean4"] }, "the account's own playlist plays without its explicit songs");
await play("playlist", "pl1", true);
assert.deepEqual(lastPlay()?.body, { context_uri: "spotify:playlist:pl1" });
playlistItems = () => json({ error: { status: 503, message: "Service unavailable" } }, 503);
await assert.rejects(play("playlist", "pl1", false, 12), refusedWith("unavailable"), "an outage isn't reported as an unfilterable playlist");

// The household's own playlist tiles follow the setting too.
playlistItems = () => json({ total: 2, items: [{ item: TRACKS.clean1 }, { item: TRACKS.dirty1 }] });
await runMusicCommand(13, { kind: "play", playlistId: "mine1", deviceId: null }, config, store, false);
assert.deepEqual(lastPlay()?.body, { uris: ["spotify:track:clean1"] }, "a household playlist plays without its explicit songs");
await runMusicCommand(13, { kind: "play", playlistId: "mine1", deviceId: null }, config, store, true);
assert.deepEqual(lastPlay()?.body, { context_uri: "spotify:playlist:mine1" }, "and in full when allowed");

calls.length = 0;
for (let i = 0; i < 2; i++) await play("track", "clean1", false, 14);
assert.equal(calls.filter(call => call.path === "/tracks/clean1").length, 1, "what a result plays is remembered briefly");

for (const problem of ["explicit", "cant_filter", "not_found"] as const) assert.ok(problemMessage(problem).length > 20);
assert.match(problemMessage("explicit"), /parent/);
assert.match(EXPLICIT_LIMITS, /Allow explicit content/, "Settings says what HomeHub can't filter");

// No command here ever changes the account.
for (const call of calls) {
  assert.ok(call.method === "GET" || call.path === "/me/player/play", `${call.method} ${call.path}`);
}

// ── voice: picking the best result ─────────────────────────────────────────────
const results: MusicSearchResults = {
  tracks: [
    { type: "track", id: "t1", name: "Shake It Off (Taylor's Version)", subtitle: "Taylor Swift", imageUrl: null, explicit: false },
    { type: "track", id: "t2", name: "How Far I'll Go", subtitle: "Auli'i Cravalho", imageUrl: null, explicit: false },
  ],
  artists: [{ type: "artist", id: "a1", name: "Taylor Swift", subtitle: "Artist", imageUrl: null, explicit: false }],
  albums: [{ type: "album", id: "al1", name: "Moana (Original Motion Picture Soundtrack)", subtitle: "Various Artists", imageUrl: null, explicit: false }],
  playlists: [{ type: "playlist", id: "p1", name: "Taylor Swift Mix", subtitle: "Playlist", imageUrl: null, explicit: false }],
  hiddenExplicit: 0,
};
assert.equal(pickBestResult("taylor swift", results)?.id, "a1", "an artist's name plays the artist");
assert.equal(pickBestResult("moana soundtrack", results)?.id, "al1", "every word in an album's name plays the album");
assert.equal(pickBestResult("moana", results, "album")?.id, "al1");
assert.equal(pickBestResult("shake it off taylor swift", results)?.id, "t1", "a song and its artist");
assert.equal(pickBestResult("shake it off", results)?.id, "t1", "a song's name without \"(Taylor's Version)\"");
assert.equal(pickBestResult("how far i'll go", results)?.id, "t2");
assert.equal(pickBestResult("taylor swift", results, "playlist")?.id, "p1", "asked for a playlist, gets one");
assert.equal(pickBestResult("anything", { ...results, tracks: [], artists: [], albums: [], playlists: [] }), null);

// Settings' playlist tags (whose each playlist is): only a Spotify id and a short list of whole, positive ids.
{
  const { MAX_TAGS_PER_PLAYLIST, parsePlaylistTagUpdate } = await import("../src/lib/playlistTags");
  assert.deepEqual(parsePlaylistTagUpdate("37i9dQZF1DXcBWIGoYBM5M", [3, 7, 3]), { playlistId: "37i9dQZF1DXcBWIGoYBM5M", memberIds: [3, 7] }, "repeats are dropped");
  assert.deepEqual(parsePlaylistTagUpdate("abc", []), { playlistId: "abc", memberIds: [] }, "no one: clears the tags");
  assert.equal(parsePlaylistTagUpdate("../x", [1]), null, "not a Spotify id");
  assert.equal(parsePlaylistTagUpdate("a".repeat(65), [1]), null);
  assert.equal(parsePlaylistTagUpdate("abc", "1"), null);
  assert.equal(parsePlaylistTagUpdate("abc", [1.5]), null);
  assert.equal(parsePlaylistTagUpdate("abc", [0]), null);
  assert.equal(parsePlaylistTagUpdate("abc", ["1"]), null);
  assert.equal(parsePlaylistTagUpdate("abc", Array.from({ length: MAX_TAGS_PER_PLAYLIST + 1 }, (_, i) => i + 1)), null, "too many people");
}

// ── an explicit song asked for: telling its clean version apart ──────────────────
{
  const song = (id: string, name: string, explicit: boolean, artists: Array<[string, string]> = [["cardi", "Cardi B"], ["megan", "Megan Thee Stallion"]], album = "WAP (feat. Megan Thee Stallion)"): SongEntry => ({
    result: { type: "track", id, name, subtitle: artists.map(([, artist]) => artist).join(", "), imageUrl: null, explicit },
    explicit, artistIds: artists.map(([artistId]) => artistId), artistNames: artists.map(([, artist]) => artist), album,
  });
  const wap = song("wapE", "WAP (feat. Megan Thee Stallion)", true);

  // Tags that don't make another recording are set aside; any other tag keeps it a different song.
  assert.equal(songKey("WAP (feat. Megan Thee Stallion)"), "wap");
  assert.equal(songKey("WAP (feat. Megan Thee Stallion) - Clean"), "wap");
  assert.equal(songKey("Bad Guy - Radio Edit"), "bad guy");
  assert.equal(songKey("Bad Guy [Clean Version]"), "bad guy");
  assert.equal(songKey("Bad Guy (with Justin Bieber)"), "bad guy");
  assert.equal(songKey("Bad Guy - Remastered 2011"), "bad guy");
  assert.notEqual(songKey("Bad Guy (Live)"), songKey("Bad Guy"), "a live recording isn't the song");
  assert.notEqual(songKey("Bad Guy - Acoustic"), songKey("Bad Guy"));
  assert.notEqual(songKey("Bad Guy (Karaoke Version)"), songKey("Bad Guy"));
  assert.notEqual(songKey("Bad Guy (Remix)"), songKey("Bad Guy"));
  assert.equal(songTitle("WAP (feat. Megan Thee Stallion) - Clean"), "WAP", "said without its tags");
  assert.equal(songTitle("Bad Guy - Radio Edit"), "Bad Guy");
  assert.equal(songTitle("Bad Guy (Live)"), "Bad Guy (Live)", "a tag that matters is kept");

  // The clean version: same song, same main artist, not explicit.
  assert.ok(isCleanVersionOf(song("wapC", "WAP (feat. Megan Thee Stallion)", false), wap), "same name, flagged clean");
  assert.ok(isCleanVersionOf(song("wapC2", "WAP (feat. Megan Thee Stallion) - Clean", false), wap), "\"- Clean\"");
  assert.ok(isCleanVersionOf(song("wapC3", "WAP - Radio Edit", false, [["cardi", "Cardi B"]]), wap), "\"Radio Edit\", feat. credit left off");
  assert.ok(!isCleanVersionOf(song("wapE2", "WAP (feat. Megan Thee Stallion)", true), wap), "another explicit copy isn't clean");
  assert.ok(!isCleanVersionOf({ ...song("noflag", "WAP", false), explicit: true }, wap), "a song without the flag counts as explicit");
  assert.ok(!isCleanVersionOf(wap, wap));
  // Never a karaoke, instrumental, cover or tribute version, a live one, or another artist.
  assert.ok(!isCleanVersionOf(song("k1", "WAP (Karaoke Version)", false, [["kk", "Karaoke Kings"]], "Karaoke Hits"), wap));
  assert.ok(!isCleanVersionOf(song("k2", "WAP", false, [["sing", "Sing Karaoke Band"]], "Party Karaoke"), wap), "karaoke under the song's own name");
  assert.ok(!isCleanVersionOf(song("k3", "WAP", false, [["cardi", "Cardi B"]], "WAP (Instrumental)"), wap), "the artist's own instrumental");
  assert.ok(!isCleanVersionOf(song("k4", "WAP", false, [["tb", "The Tribute Band"]], "Tribute to Cardi B"), wap), "a tribute");
  assert.ok(!isCleanVersionOf(song("k5", "WAP", false, [["cardi", "Cardi B"]], "Originally Performed by Cardi B"), wap));
  assert.ok(!isCleanVersionOf(song("k6", "WAP (Live)", false), wap));
  assert.ok(!isCleanVersionOf(song("k7", "WAP", false, [["cardi", "Cardi B"]], "Live at the Garden"), wap), "a live album");
  assert.ok(!isCleanVersionOf(song("o1", "WAP", false, [["other", "Someone Else"]]), wap), "a different artist");
  assert.ok(!isCleanVersionOf(song("o2", "WAP", false, [["megan", "Megan Thee Stallion"], ["cardi", "Cardi B"]]), wap), "the featured artist first isn't the same main artist");
  // A title's own words aren't a sign of a cover ("Tribute" is still that song).
  const tribute = song("tribE", "Tribute", true, [["td", "Tenacious D"]], "Tenacious D");
  assert.ok(isCleanVersionOf(song("tribC", "Tribute", false, [["td", "Tenacious D"]], "Tenacious D"), tribute));

  // Was this song's name what was said?
  assert.ok(songNameSaid("wap", wap));
  assert.ok(songNameSaid("wap by cardi b", wap));
  assert.ok(songNameSaid("wap cardi b megan thee stallion", wap));
  assert.ok(songNameSaid("the song wap", wap));
  assert.ok(!songNameSaid("kids party wap mix", wap), "other words around it");
  assert.ok(!songNameSaid("wa", wap), "half typed");
  assert.ok(!songNameSaid("swap", wap));

  // Which explicit song was asked for, if any.
  const results = (tracks: SongEntry[]): MusicSearchResults => ({ tracks: tracks.filter(entry => !entry.explicit).map(entry => entry.result), artists: [], albums: [], playlists: [], hiddenExplicit: tracks.filter(entry => entry.explicit).length });
  const karaoke = song("k1", "WAP (Karaoke Version)", false, [["kk", "Karaoke Kings"]], "Karaoke Hits");
  assert.equal(askedExplicitSong("wap", results([wap, karaoke]), [wap, karaoke])?.result.id, "wapE");
  assert.equal(askedExplicitSong("wap", results([karaoke, wap]), [karaoke, wap])?.result.id, "wapE", "a karaoke track ranked first isn't what was asked for");
  const hits = song("hits", "Party Rock Anthem", true, [["lmfao", "LMFAO"]]);
  assert.equal(askedExplicitSong("kids party hits", results([hits]), [hits]), null, "a mood isn't a song");
  const cleanWap = song("wapC", "WAP (feat. Megan Thee Stallion)", false);
  assert.equal(askedExplicitSong("wap", results([cleanWap, wap]), [cleanWap, wap]), null, "the song itself is clean");
  const artistToo = { ...results([wap]), artists: [{ type: "artist" as const, id: "cardi", name: "Cardi B", subtitle: "Artist", imageUrl: null, explicit: false }] };
  assert.equal(askedExplicitSong("cardi b", artistToo, [wap]), null, "an artist is an artist (their clean songs play)");
  assert.equal(askedExplicitSong("wap", results([wap]), [wap], "album"), null, "an album asked for is unchanged");

  // The one more search: the song and its main artist, no quotes inside.
  assert.equal(cleanVersionQuery(wap), 'track:"WAP" artist:"Cardi B"');
  assert.equal(cleanVersionQuery(song("q", 'Say "Hi" - Radio Edit', true, [["x", 'DJ "X"']])), 'track:"Say Hi" artist:"DJ X"');
  assert.equal(cleanVersionQuery(song("q2", "Song", true, [])), null);
}

console.log("music-search tests passed");
