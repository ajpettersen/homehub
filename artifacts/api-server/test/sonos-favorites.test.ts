// Sonos Favorites: how a Sonos room plays music when Spotify can't see it.
// Against the fake Sonos (with favorites) and a stubbed Spotify that, like the
// owner's, lists no Sonos rooms at all.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { parseSonosFavorites, parseSonosPlaylists, SonosError, type SonosTokenStore } from "../src/lib/sonosClient";
import { SPOTIFY_WAKE, readyRoomsForSpotify, forgetSonosCache, forgetSonosFavorites, forgetSpotifyWake, getSonosFavorites, getSonosState, playSonosFavorite, spotifyWakeFailed } from "../src/lib/kioskSonos";
import { forgetMusicCache } from "../src/lib/kioskMusic";
import { forgetSearchCache } from "../src/lib/musicSearch";
import { favoriteMayStandIn, favoriteMissingReply, matchFavorite, noSuchPlaylistReply } from "../src/lib/favoriteMatch";
import { parseVoiceCommand } from "../src/lib/voiceCommands";
import { placeForVoice, runMusicInRooms, type MusicLinks } from "../src/lib/voicePlaces";
import type { SpotifyTokenStore } from "../src/lib/spotifyClient";
// @ts-expect-error plain JS test helper
import { FAKE_CLIENT_ID, FAKE_CLIENT_SECRET, FAKE_HOUSEHOLD, createFakeSonosState, startFakeSonos } from "./fake-sonos.mjs";
/** The reply and outcome; `why` is only the log code (checked in music-play-matrix). */
const noWhy = <T extends { why?: string }>(value: T) => { const { why: _why, ...rest } = value; return rest; };

// ── parsing ──
assert.deepEqual(parseSonosFavorites({ items: [
  { id: "f1", name: "Hailey's Mix", service: { name: "Spotify" }, images: [{ url: "https://i.scdn.co/a" }] },
  { id: "bad id!", name: "x" },
  { id: "f2", name: "" },
  { id: "f3", name: "Radio", imageUrl: "http://192.168.1.5/x" },
  null,
] }), [
  { id: "f1", name: "Hailey's Mix", kind: "favorite", source: "Spotify", imageUrl: "https://i.scdn.co/a" },
  { id: "f3", name: "Radio", kind: "favorite", source: null, imageUrl: null },
]);
assert.deepEqual(parseSonosPlaylists({ playlists: [{ id: "SQ:1", name: "Party Mix", type: "playlist" }, { id: "x".repeat(40), name: "too long" }] }),
  [{ id: "SQ:1", name: "Party Mix", kind: "playlist", source: "Sonos", imageUrl: null }]);
assert.deepEqual(parseSonosFavorites(null), []);

// ── matching names to favorites ──
const FAVS = [
  { id: "f1", name: "Hailey's Mix", kind: "favorite" as const, source: "Spotify", imageUrl: null },
  { id: "f2", name: "Dinner Jazz", kind: "favorite" as const, source: "Spotify", imageUrl: null },
  { id: "f3", name: "Kids Radio", kind: "favorite" as const, source: null, imageUrl: null },
  { id: "SQ:1", name: "Party Mix", kind: "playlist" as const, source: "Sonos", imageUrl: null },
];
const fav = (said: string) => { const m = matchFavorite(said, FAVS); return m.kind === "match" ? m.item.name : m.kind === "ambiguous" ? m.options.map(o => o.name) : "none"; };
assert.equal(fav("hailey's mix"), "Hailey's Mix");
assert.equal(fav("dinner"), "Dinner Jazz", "part of the name");
assert.equal(fav("the dinner jazz playlist"), "Dinner Jazz");
assert.equal(fav("holdy's"), "Hailey's Mix", "the owner's word for it");
assert.equal(fav("holey's"), "Hailey's Mix");
assert.deepEqual(fav("mix"), ["Hailey's Mix", "Party Mix"], "two names with that word: ask");
assert.equal(fav("taylor swift"), "none");
assert.equal(fav("party"), "Party Mix", "Sonos playlists count too");

assert.equal(favoriteMissingReply("Shake It Off", ["Sport Court"], FAVS),
  "Add Shake It Off to your Sonos Favorites in the Sonos app (… → Add to My Sonos), and I can play it in the Sport Court any time. I can play these there: Hailey's Mix, Dinner Jazz and Kids Radio.");
assert.equal(favoriteMissingReply("x", ["Patio"], []), "Add x to your Sonos Favorites in the Sonos app (… → Add to My Sonos), and I can play it in the Patio any time.");
assert.equal(noSuchPlaylistReply("holdy's", ["Dinner", "Road Trip"], []), "I couldn't find a playlist called holdy's. Your playlists include Dinner and Road Trip.");
assert.ok(!favoriteMissingReply("<b>x</b>", ["Patio"], [{ ...FAVS[0], name: "<script>" }]).includes("<"), "names are cleaned");

// A song tapped on the Music tab that Spotify can't get to the room never falls back to a Favorite by its name
// while explicit is off (the Favorite could be the explicit original of a clean version). Everything else does.
const song = { kind: "play_item", item: { type: "track", id: "t1" } };
assert.equal(favoriteMayStandIn(song, false), false, "a song: no Favorite by its name");
assert.equal(favoriteMayStandIn(song, true), true, "only while explicit is off");
for (const type of ["album", "artist", "playlist"]) assert.equal(favoriteMayStandIn({ kind: "play_item", item: { type, id: "x" } }, false), true, type);
assert.equal(favoriteMayStandIn({ kind: "play" }, false), true, "a household playlist or Play");
// The Music tab's play route asks it before its Favorite fallback, and has no other way to a Favorite by name.
{
  const route = readFileSync(new URL("../src/routes/kiosk.ts", import.meta.url), "utf8");
  assert.match(route, /result\.problem === "spotify_not_found" && favoriteMayStandIn\(command, allowExplicit\)\) \{/);
  assert.equal(route.match(/matchFavorite\(/g)?.length, 1, "one Favorite-by-name fallback in routes/kiosk.ts");
  const gate = route.indexOf("favoriteMayStandIn(command, allowExplicit)");
  const fallback = route.indexOf("matchFavorite(");
  assert.ok(gate > 0 && fallback > gate && fallback - gate < 800, "the fallback sits inside the gated branch");
}

// ── against the fake Sonos ──
const SPORT = "RINCON_SPORT01400";
const SPORT2 = "RINCON_SPORT201400";
const fakeState = createFakeSonosState([[SPORT, "Sport Court"], [SPORT2, "Sport Court 2"]]);
const fake = await startFakeSonos({ state: fakeState });
process.env.SONOS_LOGIN_URL = fake.loginUrl;
process.env.SONOS_API_URL = fake.apiUrl;
const sonosConfig = { clientId: FAKE_CLIENT_ID, clientSecret: FAKE_CLIENT_SECRET, redirectUri: "https://home.test/api/sonos/callback" };
let row = { refreshToken: "rt-1", sonosHouseholdId: FAKE_HOUSEHOLD, needsReconnect: false };
const sonosStore: SonosTokenStore = {
  async load() { return { ...row }; },
  async saveRefreshToken(_h, token) { row = { ...row, refreshToken: token }; },
  async markNeedsReconnect() {},
};
const spotifyStore: SpotifyTokenStore = {
  async load() { return { refreshToken: "s", needsReconnect: false, spotifyUserId: "me" }; },
  async saveRefreshToken() {},
  async markNeedsReconnect() {},
};
const spotify = { config: { clientId: "s", clientSecret: "s", redirectUri: "https://x" }, store: spotifyStore };
const original = globalThis.fetch;
let wakeWorks = false;
// Some Sonos rooms come back to Spotify once anything plays on them (wakeByAny), or when Spotify is asked to
// move playback to the id it gave the room before (transferWakes).
let wakeByAny = false;
let transferWakes = false;
let transferred = false;
let phonePlaying = false;
const spotifyTransfers: unknown[] = [];
let keepWake = false;
SPOTIFY_WAKE.gapMs = 5;
const spotifyPlays: string[] = [];
globalThis.fetch = (async (input: URL | string, init?: RequestInit) => {
  const url = String(input);
  if (url.startsWith("https://accounts.spotify.com/")) return Response.json({ access_token: "sat", expires_in: 3600 });
  if (!url.startsWith("https://api.spotify.com/")) return original(input, init);
  const path = new URL(url).pathname.replace(/^\/v1/, "");
  // Like the owner's: Spotify sees a phone, and an idle Sonos room not at all. A room playing a Spotify
  // favorite shows up when the Sonos app's Spotify account is HomeHub's (wakeWorks).
  if (path === "/me/player/devices") {
    const sport = groupOf(SPORT);
    const playing = sport.playback === "PLAYBACK_STATE_PLAYING";
    const woken = transferred || (wakeWorks && playing && (wakeByAny || (sport.track as { service?: { name: string } } | null)?.service?.name === "Spotify"));
    return Response.json({ devices: [
      { id: "phone", name: "Adam's iPhone", type: "Smartphone", is_active: false, volume_percent: 50 },
      ...(woken ? [{ id: "sonos-sport", name: "Sport Court", type: "Speaker", is_active: false, volume_percent: 30 }] : []),
    ] });
  }
  if (path === "/me/player") {
    if (init?.method !== "PUT") return phonePlaying ? Response.json({ is_playing: true, device: { id: "phone", name: "Adam's iPhone" } }) : new Response(null, { status: 204 });
    {
      const body = JSON.parse(String(init.body)) as { device_ids: string[] };
      spotifyTransfers.push(body);
      if (transferWakes && body.device_ids[0] === "sonos-sport") transferred = true;
    }
    return new Response(null, { status: 204 });
  }
  if (path === "/me/playlists") return Response.json({ items: [{ id: "dinner1", name: "Dinner", tracks: { total: 10 } }, { id: "road1", name: "Road Trip", tracks: { total: 10 } }, { id: "hailey1", name: "Hailey's Mix", tracks: { total: 10 } }] });
  if (path === "/search") {
    const q = new URL(url).searchParams.get("q") ?? "";
    if (/kelsea/i.test(q) && new URL(url).searchParams.get("type") === "track") return Response.json({ tracks: { items: [{ type: "track", id: "k1", name: "Peter Pan", explicit: false, uri: "spotify:track:k1", artists: [{ id: "kelsea", name: "Kelsea Ballerini" }], album: { images: [] } }] } });
    if (/kelsea/i.test(q)) return Response.json({ tracks: { items: [] }, artists: { items: [{ type: "artist", id: "kelsea", name: "Kelsea Ballerini", uri: "spotify:artist:kelsea", images: [], followers: { total: 1 }, popularity: 70 }] }, albums: { items: [] }, playlists: { items: [] } });
    return Response.json({ tracks: { items: [{ type: "track", id: "shake", name: "Shake It Off", explicit: false, uri: "spotify:track:shake", artists: [{ id: "t", name: "Taylor Swift" }], album: { images: [] } }] }, artists: { items: [] }, albums: { items: [] }, playlists: { items: [] } });
  }
  if (path === "/artists/kelsea") return Response.json({ id: "kelsea", name: "Kelsea Ballerini", type: "artist" });
  if (/^\/playlists\/\w+\/items$/.test(path)) return Response.json({ total: 1, items: [{ track: { type: "track", id: "clean1", name: "Clean", explicit: false, uri: "spotify:track:clean1", is_playable: true } }] });
  if (/^\/tracks\/\w+$/.test(path)) return Response.json({ type: "track", id: "shake", name: "Shake It Off", explicit: false, uri: "spotify:track:shake" });
  if (path.startsWith("/me/player/play")) { spotifyPlays.push(url); return new Response(null, { status: 204 }); }
  return Response.json({ error: { status: 404, message: "Not found" } }, { status: 404 });
}) as typeof fetch;

const posts = () => fakeState.calls.filter((call: string) => call.startsWith("POST"));
const groupOf = (id: string) => [...fakeState.groups.values()].find((g: { playerIds: string[] }) => g.playerIds.includes(id)) as { playerIds: string[]; playback: string; track: { name: string } | null };

try {
  const favorites = await getSonosFavorites(20, sonosConfig, sonosStore);
  assert.deepEqual(favorites.map(item => `${item.kind}:${item.name}`), ["favorite:Hailey's Mix", "favorite:Dinner Jazz", "favorite:Kids Radio", "playlist:Party Mix"]);
  const reads = fakeState.calls.length;
  await getSonosFavorites(20, sonosConfig, sonosStore);
  assert.equal(fakeState.calls.length, reads, "cached");

  // Playing one: rooms grouped, loaded with REPLACE, and it plays.
  const played = await playSonosFavorite(20, [SPORT, SPORT2], { kind: "favorite", id: "fav-2" }, sonosConfig, sonosStore);
  assert.deepEqual(played.roomNames, ["Sport Court", "Sport Court 2"]);
  assert.deepEqual([...groupOf(SPORT).playerIds].sort(), [SPORT, SPORT2].sort());
  assert.equal(groupOf(SPORT).track?.name, "Dinner Jazz");
  assert.equal(groupOf(SPORT).playback, "PLAYBACK_STATE_PLAYING");
  assert.deepEqual(fakeState.lastBodies.at(-1), { favoriteId: "fav-2", action: "REPLACE", playOnCompletion: true });
  await playSonosFavorite(20, [SPORT], { kind: "playlist", id: "SQ:1" }, sonosConfig, sonosStore);
  assert.deepEqual(fakeState.lastBodies.at(-1), { playlistId: "SQ:1", action: "REPLACE", playOnCompletion: true });
  assert.deepEqual(groupOf(SPORT).playerIds, [SPORT], "back to one room");

  // Only the household's own favorites, and nothing sent for anything else.
  const before = posts().length;
  await assert.rejects(playSonosFavorite(20, [SPORT], { kind: "favorite", id: "fav-999" }, sonosConfig, sonosStore), (e: SonosError) => e.problem === "unknown_favorite");
  await assert.rejects(playSonosFavorite(20, [SPORT], { kind: "playlist", id: "fav-1" }, sonosConfig, sonosStore), (e: SonosError) => e.problem === "unknown_favorite", "kind must match");
  assert.equal(posts().length, before);

  // ── voice, the owner's phrases, Spotify seeing no Sonos room ──
  forgetSonosCache(20);
  forgetMusicCache(20);
  const state = await getSonosState(20, sonosConfig, sonosStore);
  const links: MusicLinks = { householdId: 20, spotify, sonos: { config: sonosConfig, store: sonosStore }, allowExplicit: async () => false };
  const say = async (heard: string) => {
    if (!keepWake) forgetSpotifyWake(20);
    const action = parseVoiceCommand(heard, { localTime: "12:00", roomNames: state.rooms.map(room => room.name) });
    assert.equal(action.type, "music.playlist", heard);
    const a = action as Extract<typeof action, { type: "music.playlist" }>;
    const place = placeForVoice(a.speaker, heard, state.rooms, []);
    assert.equal(place.kind, "rooms", heard);
    return runMusicInRooms(a, (place as { rooms: typeof state.rooms }).rooms, state.groups, links);
  };

  // Any Spotify search plays in a room Spotify can't see, by waking it with a Spotify favorite first.
  wakeWorks = true;
  const favoritePostsBefore = fakeState.calls.filter((c: string) => /POST .*\/favorites$/.test(c)).length;
  let woke = await say("Play songs by Kelsea Ballerini in the sport court");
  assert.equal(woke.done, true, woke.reply);
  assert.match(woke.reply, /Kelsea Ballerini.*in the Sport Court/);
  assert.equal(fakeState.calls.filter((c: string) => /POST .*\/favorites$/.test(c)).length, favoritePostsBefore + 1, "woken once with a favorite");
  assert.equal(fakeState.lastBodies.filter((b: { favoriteId?: string }) => b.favoriteId).at(-1)?.favoriteId, "fav-1", "a Spotify favorite, not the radio station");
  assert.ok(spotifyPlays.some(p => p.includes("device_id=sonos-sport")), "then Spotify plays it on the room");
  assert.equal(spotifyWakeFailed(20), null);

  // Different Spotify account in the Sonos app: the room never shows up. The favorite is stopped, the reply says why, no retry for a while.
  wakeWorks = false;
  fakeState.groups.forEach((g: { track: unknown; playback: string }) => { g.track = null; g.playback = "PLAYBACK_STATE_IDLE"; });
  spotifyPlays.length = 0;
  woke = await say("Play songs by Kelsea Ballerini in the sport court");
  assert.equal(woke.done, false);
  assert.equal(woke.reply, "Spotify can't reach the Sport Court, even after I started Hailey's Mix there. That usually means the Sonos app uses a different Spotify account than HomeHub: check Sonos app → Settings → Services → Spotify.");
  assert.equal(groupOf(SPORT).playback, "PLAYBACK_STATE_PAUSED", "the waking favorite is stopped");
  assert.equal(spotifyPlays.length, 0);
  assert.equal(spotifyWakeFailed(20)?.favoriteName, "Hailey's Mix");
  const postsAfterFail = posts().length;
  keepWake = true;
  woke = await say("Play songs by Kelsea Ballerini in the sport court");
  assert.equal(woke.done, false);
  assert.equal(posts().length, postsAfterFail, "no second wake while the last one failed");
  keepWake = false;

  // Only one wake at a time per household: a second tap while one is waking is turned away.
  forgetSpotifyWake(20);
  fakeState.groups.forEach((g: { track: unknown; playback: string }) => { g.track = null; g.playback = "PLAYBACK_STATE_IDLE"; });
  const favoritePosts = () => fakeState.calls.filter((c: string) => /POST .*\/favorites$/.test(c)).length;
  const wakesBefore = favoritePosts();
  const [first, second] = await Promise.all([
    readyRoomsForSpotify(20, [SPORT], sonosConfig, sonosStore, spotify).catch((e: SonosError) => e.problem),
    new Promise(resolve => setTimeout(resolve, 2)).then(() => readyRoomsForSpotify(20, [SPORT], sonosConfig, sonosStore, spotify).catch((e: SonosError) => e.problem)),
  ]);
  assert.deepEqual([first, second], ["spotify_not_found", "rate_limited"]);
  assert.equal(favoritePosts(), wakesBefore + 1, "woken once");
  assert.equal(groupOf(SPORT).playback, "PLAYBACK_STATE_PAUSED");

  // A woken room whose play then fails stops the waking favorite.
  forgetSpotifyWake(20);
  wakeWorks = true;
  const ready = await readyRoomsForSpotify(20, [SPORT], sonosConfig, sonosStore, spotify);
  assert.equal(ready.deviceId, "sonos-sport");
  assert.equal(groupOf(SPORT).playback, "PLAYBACK_STATE_PLAYING");
  await ready.undoWake!();
  assert.equal(groupOf(SPORT).playback, "PLAYBACK_STATE_PAUSED");
  wakeWorks = false;
  forgetSpotifyWake(20);

  // "Holdy's" is the household's Hailey's Mix, saved as a Sonos Favorite: Sonos plays it itself.
  let result = await say("Play Holdy's playlist in the sport court.");
  assert.deepEqual(noWhy(result), { done: true, reply: "Playing Hailey's Mix in the Sport Court." });
  assert.equal(groupOf(SPORT).track?.name, "Hailey's Mix");
  assert.equal(spotifyPlays.length, 0, "Spotify Connect couldn't reach it, so it wasn't used");

  result = await say("play dinner jazz in the sporkord");
  assert.deepEqual(noWhy(result), { done: true, reply: "Playing Dinner Jazz in the Sport Court." });

  // A song that isn't a favorite, and waking the room didn't help: the likely reason, and what can play.
  result = await say("play shake it off in the sport court");
  assert.equal(result.done, false);
  assert.equal(result.reply, "Spotify can't reach the Sport Court, even after I started Hailey's Mix there. That usually means the Sonos app uses a different Spotify account than HomeHub: check Sonos app → Settings → Services → Spotify.");
  // An artist in a room Spotify can't see, for each kind of Sonos Favorites the household might have.
  // Never "add it to your Sonos Favorites": Spotify music should just play.
  const saved = fakeState.favorites;
  const idle = () => fakeState.groups.forEach((g: { track: unknown; playback: string }) => { g.track = null; g.playback = "PLAYBACK_STATE_IDLE"; });
  const kelsea = "Play songs by Kelsea Ballerini in the sport court";
  const reach = "The Sport Court isn't set up for Spotify yet. A parent can fix it once in Settings → Music → Sonos speakers.";

  // (a) Spotify favorites: woken with one (covered above), and the room's Spotify id is remembered from then on.
  // (b) Only non-Spotify favorites (a radio station, a Sonos playlist): woken with the Sonos playlist, which can be
  //     paused again, before the station.
  fakeState.favorites = saved.filter((item: { service?: { name: string } }) => item.service?.name !== "Spotify");
  forgetSonosFavorites(20);
  idle();
  spotifyPlays.length = 0;
  wakeWorks = true;
  wakeByAny = true;
  result = await say(kelsea);
  assert.equal(result.done, true, result.reply);
  assert.equal(fakeState.lastBodies.filter((b: { playlistId?: string }) => b.playlistId).at(-1)?.playlistId, "SQ:1", "the Sonos playlist wakes it");
  // With no Sonos playlist either, the radio station does.
  const savedLists = fakeState.sonosPlaylists;
  fakeState.sonosPlaylists = [];
  forgetSonosFavorites(20);
  idle();
  result = await say(kelsea);
  assert.equal(result.done, true, result.reply);
  assert.equal(fakeState.lastBodies.filter((b: { favoriteId?: string }) => b.favoriteId).at(-1)?.favoriteId, "fav-3", "the radio station wakes it");
  // A station Sonos won't pause, and Spotify still can't see the room: the reply says it's still playing.
  wakeByAny = false;
  fakeState.refusePause = true;
  idle();
  result = await say(kelsea);
  assert.equal(result.reply, "The Sport Court isn't set up for Spotify yet. A parent can fix it once in Settings → Music → Sonos speakers. Kids Radio is still playing there; stop it in the Sonos app.");
  fakeState.refusePause = false;
  fakeState.sonosPlaylists = savedLists;
  forgetSonosFavorites(20);
  wakeByAny = true;
  assert.ok(spotifyPlays.some(p => p.includes("device_id=sonos-sport")), "then Spotify plays the artist there");
  // …and when playing the station doesn't bring Spotify: one clear reason, the station stopped, no favorites advice.
  wakeByAny = false;
  idle();
  spotifyPlays.length = 0;
  result = await say(kelsea);
  assert.deepEqual(noWhy(result), { done: false, reply: reach });
  assert.equal(groupOf(SPORT).playback, "PLAYBACK_STATE_PAUSED", "the station is stopped again");
  assert.equal(spotifyPlays.length, 0);
  assert.equal(spotifyWakeFailed(20)?.outcome, "not_listed");
  result = await say("play shake it off in the sport court");
  assert.ok(!/Sonos Favorites/.test(result.reply), result.reply);

  // (c) No favorites and no Sonos playlists: nothing is started on the speaker, and the same clear reason.
  const savedPlaylists = fakeState.sonosPlaylists;
  fakeState.favorites = [];
  fakeState.sonosPlaylists = [];
  forgetSonosFavorites(20);
  idle();
  const postsBefore = posts().length;
  result = await say(kelsea);
  assert.deepEqual(noWhy(result), { done: false, reply: reach });
  assert.equal(posts().length, postsBefore, "nothing started on the speaker");
  assert.equal(spotifyWakeFailed(20)?.outcome, "no_waker");
  // A room Spotify once listed: Spotify is asked to move playback to that id first, with no favorite at all.
  transferWakes = true;
  spotifyTransfers.length = 0;
  // …but never while someone is listening on another device: their music isn't moved.
  phonePlaying = true;
  result = await say(kelsea);
  assert.deepEqual(noWhy(result), { done: false, reply: reach });
  assert.equal(spotifyTransfers.length, 0, "the phone's music stays on the phone");
  phonePlaying = false;
  result = await say(kelsea);
  assert.equal(result.done, true, result.reply);
  assert.deepEqual(spotifyTransfers[0], { device_ids: ["sonos-sport"], play: false });
  assert.equal(posts().length, postsBefore, "still nothing started by Sonos");
  transferWakes = false;
  transferred = false;
  wakeWorks = false;
  fakeState.favorites = saved;
  fakeState.sonosPlaylists = savedPlaylists;
  forgetSonosFavorites(20);

  // A playlist nobody has: say so, rather than blaming the speaker.
  fakeState.favorites = fakeState.favorites.filter((item: { id: string }) => item.id !== "fav-1");
  forgetSonosFavorites(20);
  forgetMusicCache(20);
  result = await say("play zebra's playlist in the sport court");
  assert.equal(result.done, false);
  assert.match(result.reply, /^I couldn't find a playlist called zebra's\. Your playlists include Dinner, Road Trip and Hailey's Mix\. I can play these there: Dinner Jazz, Kids Radio and Party Mix\.$/);

  // Hailey's Mix is a Spotify playlist but not a Sonos Favorite any more.
  result = await say("play hailey's mix playlist in the sport court");
  assert.match(result.reply, /^Spotify can't reach the Sport Court, even after I started Dinner Jazz there\./);

  // Explicit off and the song asked for is explicit, with no clean version: says so, and doesn't play a favorite
  // that sounds like it (lib/musicSearch.ts findMusic).
  const searchBefore = globalThis.fetch;
  globalThis.fetch = (async (input: URL | string, init?: RequestInit) => String(input).includes("/v1/search")
    ? Response.json({ tracks: { items: [{ type: "track", id: "dj", name: "Dinner Jazz", explicit: true, uri: "spotify:track:dj", artists: [{ id: "a", name: "A" }], album: { images: [] } }] }, artists: { items: [] }, albums: { items: [] }, playlists: { items: [] } })
    : searchBefore(input, init)) as typeof fetch;
  result = await say("play dinner jazz song in the sport court");
  globalThis.fetch = searchBefore;
  assert.match(result.reply, /^That song is explicit, and Spotify doesn't have a clean version\./);

  // The same song with a clean version, but Spotify can't reach the room: the usual reply, never the Sonos Favorite
  // of that name, which could be the explicit original a parent saved.
  forgetSearchCache(20);
  globalThis.fetch = (async (input: URL | string, init?: RequestInit) => String(input).includes("/v1/search")
    ? Response.json({ tracks: { items: [
      { type: "track", id: "dj", name: "Dinner Jazz", explicit: true, uri: "spotify:track:dj", artists: [{ id: "a", name: "A" }], album: { images: [] } },
      { type: "track", id: "djc", name: "Dinner Jazz", explicit: false, uri: "spotify:track:djc", artists: [{ id: "a", name: "A" }], album: { images: [] } },
    ] }, artists: { items: [] }, albums: { items: [] }, playlists: { items: [] } })
    : searchBefore(input, init)) as typeof fetch;
  result = await say("play dinner jazz song in the sport court");
  globalThis.fetch = searchBefore;
  forgetSearchCache(20);
  assert.equal(result.done, false, result.reply);
  assert.equal(result.cleanVersion, "found");
  assert.equal(result.why, "sonos:spotify_not_found", "not ok:sonos_favorite");
  assert.match(result.reply, /^Spotify can't reach the Sport Court\b/);
  assert.notEqual(groupOf(SPORT).playback, "PLAYBACK_STATE_PLAYING", "no favorite left playing");
  forgetSpotifyWake(20);

    // "Play music in the sport court" with nothing queued: says what can play.
  fakeState.groups.forEach((g: { track: unknown; playback: string }) => { g.track = null; g.playback = "PLAYBACK_STATE_IDLE"; });
  result = await runMusicInRooms({ type: "music.control", command: "play", speaker: "sport court" }, [state.rooms.find(r => r.id === SPORT)!], state.groups, links);
  // The room is first woken with a Spotify favorite; Spotify still can't see it, so that favorite is stopped
  // again (not resumed) and the reply says why.
  assert.deepEqual(noWhy(result), { done: false, reply: "Spotify can't reach the Sport Court, even after I started Dinner Jazz there. That usually means the Sonos app uses a different Spotify account than HomeHub: check Sonos app → Settings → Services → Spotify." });
  assert.equal(groupOf(SPORT).playback, "PLAYBACK_STATE_PAUSED");
  // Once a wake has failed, nothing is queued and nothing new is started: it says what can play.
  fakeState.groups.forEach((g: { track: unknown; playback: string }) => { g.track = null; g.playback = "PLAYBACK_STATE_IDLE"; });
  result = await runMusicInRooms({ type: "music.control", command: "play", speaker: "sport court" }, [state.rooms.find(r => r.id === SPORT)!], state.groups, links);
  assert.deepEqual(noWhy(result), { done: false, reply: "Nothing is queued in the Sport Court. I can play these there: Dinner Jazz, Kids Radio and Party Mix." });
} finally {
  globalThis.fetch = original;
  await fake.close();
}

console.log("sonos-favorites tests passed");
