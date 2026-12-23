// "Play WAP" with explicit music off: the clean version of that song, or
// nothing (the owner's ask, 2026-12-22). Against a pretend Spotify reached
// through SPOTIFY_API_URL (test/fake-spotify.mjs) and the fake Sonos, so the
// real search, the second search's field filters, the search limit and the
// play-time explicit check all run as they do on the server.
import assert from "node:assert/strict";
import type { SpotifyTokenStore } from "../src/lib/spotifyClient";
import type { SonosTokenStore } from "../src/lib/sonosClient";
// @ts-expect-error plain JS test helper
import { addTracks, fakeTrack, startFakeSpotify } from "./fake-spotify.mjs";
// @ts-expect-error plain JS test helper
import { FAKE_CLIENT_ID, FAKE_CLIENT_SECRET, FAKE_HOUSEHOLD, startFakeSonos } from "./fake-sonos.mjs";

const spotifyFake = await startFakeSpotify();
const sonosFake = await startFakeSonos();
// Read when HomeHub's Spotify client loads, so set before anything of HomeHub's is imported.
process.env.SPOTIFY_ACCOUNTS_URL = spotifyFake.url;
process.env.SPOTIFY_API_URL = spotifyFake.apiUrl;
process.env.SONOS_LOGIN_URL = sonosFake.loginUrl;
process.env.SONOS_API_URL = sonosFake.apiUrl;

const { findMusic, forgetSearchCache } = await import("../src/lib/musicSearch");
const { runMusicCommand, forgetMusicCache } = await import("../src/lib/kioskMusic");
const { SpotifyError } = await import("../src/lib/spotifyClient");
const { getSonosState, forgetSonosCache } = await import("../src/lib/kioskSonos");
const { runMusicInRooms } = await import("../src/lib/voicePlaces");
const { NO_CLEAN_VERSION_REPLY, cleanVersionReply } = await import("../src/lib/voiceCommands");
const { expectsReply } = await import("../src/lib/voiceConversation");
const { isOwnLine } = await import("../src/lib/voiceOwnLines");

const spotifyState = spotifyFake.state;
const spotifyStore: SpotifyTokenStore = {
  async load() { return { refreshToken: "s-rt", needsReconnect: false, spotifyUserId: "me" }; },
  async saveRefreshToken() {},
  async markNeedsReconnect() {},
};
const config = { clientId: "s", clientSecret: "s", redirectUri: "https://home.test/api/spotify/callback" };
const searches = () => spotifyState.calls.filter((call: string) => call.startsWith("GET /search"));

// ── the catalogue ────────────────────────────────────────────────────────────
const CARDI: Array<[string, string]> = [["cardi", "Cardi B"], ["megan", "Megan Thee Stallion"]];
const KARAOKE: Array<[string, string]> = [["kk", "Karaoke Kings"]];
const T = {
  wapE: fakeTrack("wapE", "WAP (feat. Megan Thee Stallion)", true, CARDI, "WAP (feat. Megan Thee Stallion)"),
  wapC: fakeTrack("wapC", "WAP (feat. Megan Thee Stallion)", false, CARDI, "WAP (feat. Megan Thee Stallion)"),
  wapKaraoke: fakeTrack("wapK", "WAP (Karaoke Version)", false, KARAOKE, "Karaoke Hits 2020"),
  // Its clean version shows up only through the second search, and is called "- Radio Edit".
  badE: fakeTrack("badE", "Bad Song", true, [["rapper", "Rapper"]], "Loud"),
  badC: fakeTrack("badC", "Bad Song - Radio Edit", false, [["rapper", "Rapper"]], "Loud (Clean)"),
  badCover: fakeTrack("badCover", "Bad Song", false, [["crew", "Cover Crew"]], "Covers Vol. 3"),
  // No clean version anywhere: only a different artist's, a karaoke one and the artist's own instrumental.
  edgyE: fakeTrack("edgyE", "No Clean Song", true, [["edgy", "Edgy"]], "Rough"),
  edgyOther: fakeTrack("edgyOther", "No Clean Song", false, [["someone", "Someone Else"]], "Sound Alikes"),
  edgyKaraoke: fakeTrack("edgyK", "No Clean Song (Karaoke)", false, KARAOKE, "Karaoke Hits 2021"),
  edgyInstrumental: fakeTrack("edgyI", "No Clean Song", false, [["edgy", "Edgy"]], "Rough (Instrumentals)"),
  // "(feat. …)" on the explicit one, "- Radio Edit" on the clean one, through the second search.
  lateE: fakeTrack("lateE", "Up Late (feat. Guest)", true, [["main", "Main"], ["guest", "Guest"]], "Nights"),
  lateC: fakeTrack("lateC", "Up Late - Radio Edit", false, [["main", "Main"]], "Up Late (Radio Edit)"),
  // A mood, not a song.
  partyE: fakeTrack("partyE", "Party Rock Anthem", true, [["lmfao", "LMFAO"]], "Sorry for Party Rocking"),
  partyC: fakeTrack("partyC", "Kids Party Song", false, [["kb", "Kids Band"]], "Party Time"),
};
addTracks(spotifyState, ...Object.values(T));
spotifyState.searches.set("wap", [T.wapE, T.wapKaraoke, T.wapC]);
spotifyState.searches.set("bad song", [T.badE, T.badCover]);
spotifyState.searches.set("no clean song", [T.edgyE, T.edgyOther, T.edgyKaraoke, T.edgyInstrumental]);
spotifyState.searches.set("up late", [T.lateE, fakeTrack("lateK", "Up Late (Karaoke)", false, KARAOKE, "Karaoke Hits")]);
spotifyState.searches.set("kids party hits", [T.partyE, T.partyC]);
spotifyState.searches.set("wap by cardi b", [T.wapE, T.wapC]);

const fresh = () => { spotifyState.calls.length = 0; spotifyState.plays.length = 0; };

// ── finding it ───────────────────────────────────────────────────────────────
// In the results already: no second search, and the karaoke track ranked above it never wins.
fresh();
let found = await findMusic(1, "wap", null, false, config, spotifyStore);
assert.equal(found.cleanVersion, "found");
assert.equal(found.best?.id, "wapC");
assert.equal(found.best?.clean, true, "marked for the Music tab");
assert.deepEqual(found.song, { title: "WAP", artist: "Cardi B" });
assert.equal(searches().length, 1, "found among the results: no second search");
assert.equal(cleanVersionReply(found.song!, " in the Kitchen"), "Playing the clean version of WAP by Cardi B in the Kitchen.");
found = await findMusic(1, "wap by cardi b", null, false, config, spotifyStore);
assert.equal(found.best?.id, "wapC", "with the artist said");

// Only through the second, targeted search (which goes through the same limit and memory).
fresh();
found = await findMusic(2, "bad song", null, false, config, spotifyStore);
assert.equal(found.cleanVersion, "found");
assert.equal(found.best?.id, "badC", "\"- Radio Edit\" is the same song; the other artist's cover isn't");
assert.deepEqual(found.song, { title: "Bad Song", artist: "Rapper" });
assert.equal(searches().length, 2);
const targeted = new URL(`http://x${searches()[1].slice("GET ".length)}`).searchParams;
assert.equal(targeted.get("q"), 'track:"Bad Song" artist:"Rapper"');
assert.equal(targeted.get("type"), "track", "songs only");
await findMusic(2, "bad song", null, false, config, spotifyStore);
assert.equal(searches().length, 2, "both searches are remembered");

// "(feat. …)" on one, "- Radio Edit" on the other.
fresh();
found = await findMusic(3, "up late", null, false, config, spotifyStore);
assert.equal(found.cleanVersion, "found");
assert.equal(found.best?.id, "lateC");
assert.deepEqual(found.song, { title: "Up Late", artist: "Main" });

// No clean version: nothing to play. Not the other artist's, the karaoke track or the artist's instrumental.
fresh();
found = await findMusic(4, "no clean song", null, false, config, spotifyStore);
assert.equal(found.cleanVersion, "none");
assert.equal(found.best, null, "no Top result and nothing for voice to play");
assert.equal(searches().length, 2, "it looked once more");
assert.ok(found.results.tracks.some(track => track.id === "edgyOther"), "the other results are still listed for the Music tab");

// A mood isn't a song: as before, the best clean match plays, with no second search.
fresh();
found = await findMusic(5, "kids party hits", null, false, config, spotifyStore);
assert.equal(found.cleanVersion, "n/a");
assert.equal(found.best?.id, "partyC");
assert.equal(searches().length, 1);

// Explicit music allowed (not the case today): the song itself.
found = await findMusic(6, "wap", null, true, config, spotifyStore);
assert.equal(found.cleanVersion, "n/a");
assert.equal(found.best?.id, "wapE");

// The second search counts toward the 30 a minute; past it, nothing plays and the reason is Spotify's limit.
forgetSearchCache();
for (let i = 0; i < 29; i++) await findMusic(7, `filler ${i}`, null, false, config, spotifyStore);
found = await findMusic(7, "bad song", null, false, config, spotifyStore);
assert.equal(found.cleanVersion, "failed");
assert.equal(found.best, null);
assert.ok(found.error instanceof SpotifyError && found.error.problem === "rate_limited");

// ── playing it: the same kid-safe play, which reads the song fresh ───────────
fresh();
await runMusicCommand(20, { kind: "play_item", item: { type: "track", id: "wapC" }, deviceId: "sp-kitchen" }, config, spotifyStore, false);
assert.deepEqual(spotifyState.plays.at(-1)?.body, { uris: ["spotify:track:wapC"] });
assert.ok(spotifyState.calls.includes("GET /tracks/wapC"), "checked with Spotify at play time");
await assert.rejects(runMusicCommand(20, { kind: "play_item", item: { type: "track", id: "wapE" }, deviceId: "sp-kitchen" }, config, spotifyStore, false),
  (error: unknown) => error instanceof SpotifyError && error.problem === "explicit", "the explicit one still never plays");

// ── voice: "play WAP in the kitchen" ─────────────────────────────────────────
const sonosConfig = { clientId: FAKE_CLIENT_ID, clientSecret: FAKE_CLIENT_SECRET, redirectUri: "https://home.test/api/sonos/callback" };
let sonosRow = { refreshToken: "rt-1", sonosHouseholdId: FAKE_HOUSEHOLD, needsReconnect: false };
const sonosStore: SonosTokenStore = {
  async load() { return { ...sonosRow }; },
  async saveRefreshToken(_household, token) { sonosRow = { ...sonosRow, refreshToken: token }; },
  async markNeedsReconnect() {},
};
const household = 30;
forgetSearchCache();
forgetSonosCache(household);
forgetMusicCache(household);
const sonos = await getSonosState(household, sonosConfig, sonosStore);
const kitchen = sonos.rooms.find(room => room.name === "Kitchen")!;
const links = { householdId: household, spotify: { config, store: spotifyStore }, sonos: { config: sonosConfig, store: sonosStore }, allowExplicit: async () => false };

fresh();
let result = await runMusicInRooms({ type: "music.playlist", name: "wap", speaker: "kitchen", prefer: null }, [kitchen], sonos.groups, links);
assert.equal(result.done, true);
assert.equal(result.reply, "Playing the clean version of WAP by Cardi B in the Kitchen.");
assert.equal(result.cleanVersion, "found", "for the log line");
assert.deepEqual(spotifyState.plays.at(-1)?.body, { uris: ["spotify:track:wapC"] });
assert.equal(isOwnLine(result.reply), false, "Spotify's words: moderated like any reply");

// The AI's play_music with kind "track" is the same action with `prefer`.
fresh();
result = await runMusicInRooms({ type: "music.playlist", name: "bad song", speaker: "kitchen", prefer: "track" }, [kitchen], sonos.groups, links);
assert.equal(result.reply, "Playing the clean version of Bad Song by Rapper in the Kitchen.");
assert.deepEqual(spotifyState.plays.at(-1)?.body, { uris: ["spotify:track:badC"] });

fresh();
result = await runMusicInRooms({ type: "music.playlist", name: "no clean song", speaker: "kitchen", prefer: null }, [kitchen], sonos.groups, links);
assert.deepEqual({ done: result.done, reply: result.reply, cleanVersion: result.cleanVersion }, { done: false, reply: NO_CLEAN_VERSION_REPLY, cleanVersion: "none" });
assert.equal(spotifyState.plays.length, 0, "nothing played in its place");
assert.equal(expectsReply(NO_CLEAN_VERSION_REPLY, "play no clean song in the kitchen"), true, "it listens for something else");
assert.equal(isOwnLine(NO_CLEAN_VERSION_REPLY), false);

// Never a title or a query in what's logged: the outcome carries a code only.
assert.ok(!Object.values(result).some(value => typeof value === "string" && value !== result.reply && /no clean song/i.test(value)));

await spotifyFake.close();
await sonosFake.close();
console.log("music clean-version tests passed");
