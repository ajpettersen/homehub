// One "where" for music: the place resolver, getting Sonos rooms ready for
// Spotify (against the fake Sonos), and voice's "play X in <place>" (with a
// stubbed Spotify).
import assert from "node:assert/strict";
import {
  matchPlaces,
  placeFit,
  placeNamedIn,
  placeNotFoundReply,
  spotifySpeakerForRoom,
  type PlaceRoom,
  type PlaceSpeaker,
} from "../src/lib/musicPlaces";
import { forgetSonosCache, getSonosState, readyRoomsForSpotify } from "../src/lib/kioskSonos";
import { forgetMusicCache, parsePlaceRooms } from "../src/lib/kioskMusic";
import { SonosError, type SonosTokenStore } from "../src/lib/sonosClient";
import type { SpotifyTokenStore } from "../src/lib/spotifyClient";
import { parseVoiceCommand } from "../src/lib/voiceCommands";
import { placeForVoice, runMusicInRooms, type MusicLinks } from "../src/lib/voicePlaces";
// @ts-expect-error plain JS test helper
import { FAKE_CLIENT_ID, FAKE_CLIENT_SECRET, FAKE_HOUSEHOLD, createFakeSonosState, fakePlay, startFakeSonos } from "./fake-sonos.mjs";

// ── the resolver ─────────────────────────────────────────────────────────────
const ROOMS: PlaceRoom[] = [
  { id: "R_SPORT", name: "Sport Court" },
  { id: "R_SPORT2", name: "Sport Court 2" },
  { id: "R_KITCHEN", name: "Kitchen" },
  { id: "R_LIVING", name: "Living Room" },
  { id: "R_UPBATH", name: "Upstairs Bath" },
  { id: "R_UPHALL", name: "Upstairs Hall" },
];
const SPEAKERS: PlaceSpeaker[] = [
  { id: "s-kitchen", name: "Kitchen", type: "Speaker" }, // the Sonos room, as Spotify lists it
  { id: "echo-kitchen", name: "Kitchen Echo", type: "Speaker" },
  { id: "echo-office", name: "Office Echo", type: "Speaker" },
  { id: "phone", name: "Adam's iPhone", type: "Smartphone" },
  { id: "laptop", name: "Den Laptop", type: "Computer" },
];
const where = (spoken: string, rooms = ROOMS, speakers = SPEAKERS) => {
  const found = matchPlaces(spoken, rooms, speakers);
  if (found.kind !== "match") return found.kind;
  return found.target.kind === "rooms" ? found.target.rooms.map(room => room.name) : found.target.speaker.name;
};

// The owner's example, and the ways it gets said.
assert.deepEqual(where("the sport court"), ["Sport Court"]);
assert.deepEqual(where("sport court"), ["Sport Court"]);
assert.deepEqual(where("Sports Court"), ["Sport Court"], "plural");
assert.deepEqual(where("the sports courts"), ["Sport Court"]);
assert.deepEqual(where("sport cort"), ["Sport Court"], "a transcription slip in the whole name");
assert.deepEqual(where("the court yard"), "none");
assert.deepEqual(where("bath"), ["Upstairs Bath"]);
assert.deepEqual(where("path"), "none", "short words must be exact");
assert.deepEqual(where("sport court two"), ["Sport Court 2"], "number words");
assert.deepEqual(where("sport court 2"), ["Sport Court 2"]);
assert.deepEqual(where("kitchin"), ["Kitchen"], "small typo in a longer word");
assert.deepEqual(where("livingroom"), ["Living Room"], "run together");
assert.deepEqual(where("the living"), ["Living Room"]);
// Several places, and every room.
assert.deepEqual(where("the sport court and the kitchen"), ["Sport Court", "Kitchen"]);
assert.deepEqual(where("sport court, kitchen and living room"), ["Sport Court", "Kitchen", "Living Room"]);
assert.deepEqual(where("upstairs"), ["Upstairs Bath", "Upstairs Hall"], "a word in several room names means all of them");
assert.deepEqual(where("everywhere"), ROOMS.map(room => room.name));
assert.deepEqual(where("the whole house"), ROOMS.map(room => room.name));
assert.equal(where("everywhere", []), "none", "no Sonos, no everywhere");
// Sonos wins over a Spotify speaker of the same name; Spotify speakers otherwise.
assert.deepEqual(where("kitchen"), ["Kitchen"]);
assert.equal(where("the kitchen echo"), "Kitchen Echo");
assert.equal(where("office"), "Office Echo");
assert.equal(where("echo"), "ambiguous", "two Echos");
assert.equal(where("adams iphone"), "Adam's iPhone");
assert.equal(where("my phone"), "Adam's iPhone");
assert.equal(where("the kitchen and the office echo"), "mixed");
assert.equal(where("the garage"), "none");
assert.equal(where(""), "none");
// Without Sonos, the Spotify speaker called Kitchen is the place.
assert.equal(where("kitchen", []), "Kitchen");

assert.equal(placeFit("sport", "Sport Court"), "partial");
assert.equal(placeFit("den", "Den Laptop"), "partial");
assert.equal(placeFit("dentist", "Den Laptop"), null, "whole words only");
assert.equal(placeFit("kids", "Kids Room"), "exact", "a trailing 'room' is optional");

// What the AI picked must be what the person said.
assert.equal(placeNamedIn("Sport Court", "play the beatles in the sports court"), true);
assert.equal(placeNamedIn("Kitchen", "play the beatles"), false);
assert.equal(placeNamedIn("everywhere", "play it in the whole house"), true);
assert.equal(placeNamedIn("everywhere", "play the beatles"), false);

// Sonos rooms in Spotify's list.
assert.equal(spotifySpeakerForRoom("Kitchen", [{ id: "p", name: "Kitchen", type: "Smartphone" }, { id: "s", name: "Kitchen", type: "Speaker" }])?.id, "s");
assert.equal(spotifySpeakerForRoom("Sport Court", [{ id: "g", name: "Sport Court + 1", type: "Speaker" }])?.id, "g", "a group is listed under its lead");
assert.equal(spotifySpeakerForRoom("Sport Court", [{ id: "x", name: "Sport Court 2", type: "Speaker" }]), null);

// Plain words when nothing is found, with Echo help; names are cleaned and capped.
const missing = placeNotFoundReply("the garage", ["Kitchen", "Kitchen Echo<script>"]);
assert.match(missing, /^I can't see the garage right now\. If it's an Echo, say "Alexa, play Spotify" on it once/);
assert.ok(!missing.includes("<"));
assert.ok(placeNotFoundReply("x", Array.from({ length: 20 }, (_, i) => `Speaker ${i}`)).includes("14 more"));

// Voice: the place the person said, never one the AI made up.
const heardPlace = (spoken: string | null, heard: string) => placeForVoice(spoken, heard, ROOMS, SPEAKERS);
assert.deepEqual(heardPlace("sports court", "play the beatles in the sports court"), { kind: "rooms", rooms: [ROOMS[0]] });
assert.deepEqual(heardPlace("kitchen echo", "play jazz on the kitchen echo"), { kind: "speaker", name: "Kitchen Echo" });
assert.deepEqual(heardPlace("Kitchen", "play the beatles"), { kind: "default" }, "the AI's own choice of room is ignored");
assert.deepEqual(heardPlace("garage", "play the beatles"), { kind: "default" });
assert.deepEqual(heardPlace(null, "play the beatles"), { kind: "default" });
const notThere = heardPlace("garage", "play the beatles in the garage");
assert.equal(notThere.kind, "reply");
assert.match((notThere as { reply: string }).reply, /The places I can see are Sport Court, Sport Court 2, Kitchen, Living Room, Upstairs Bath, Upstairs Hall and 4 more\.$/, "Kitchen isn't listed twice");
assert.match((heardPlace("echo", "play jazz on the echo") as { reply: string }).reply, /^Which one: Kitchen Echo or Office Echo\?$/);

// Voice phrases carry the place through.
const action = (text: string) => parseVoiceCommand(text, { localTime: "12:00", roomNames: ROOMS.map(room => room.name) });
assert.deepEqual(action("play the beatles in the sport court"), { type: "music.playlist", name: "beatles", speaker: "sport court", prefer: null });
assert.deepEqual(action("play shake it off in the sports court and the kitchen"), { type: "music.playlist", name: "shake it off", speaker: "sports court and the kitchen", prefer: null });
assert.deepEqual(action("play dinner music on the kitchen echo"), { type: "music.playlist", name: "dinner music", speaker: "kitchen echo", prefer: null });

// The screen's "play here" rooms.
assert.equal(parsePlaceRooms({}), null);
assert.deepEqual(parsePlaceRooms({ roomIds: ["RINCON_A1400", "RINCON_A1400"] }), ["RINCON_A1400"]);
assert.equal(parsePlaceRooms({ roomIds: [] }), undefined);
assert.equal(parsePlaceRooms({ roomIds: "RINCON_A1400" }), undefined);
assert.equal(parsePlaceRooms({ roomIds: ["../../x"] }), undefined);
assert.equal(parsePlaceRooms({ roomIds: Array.from({ length: 33 }, (_, i) => `RINCON_${i}`) }), undefined);

// ── against the fake Sonos, with a stubbed Spotify ───────────────────────────
const SPORT = "RINCON_SPORT01400";
const SPORT2 = "RINCON_SPORT201400";
const KITCHEN = "RINCON_KITCHEN01400";
const PATIO = "RINCON_PATIO01400";
const fakeState = createFakeSonosState([[SPORT, "Sport Court"], [SPORT2, "Sport Court 2"], [KITCHEN, "Kitchen"], [PATIO, "Patio"]]);
const fake = await startFakeSonos({ state: fakeState });
process.env.SONOS_LOGIN_URL = fake.loginUrl;
process.env.SONOS_API_URL = fake.apiUrl;
const sonosConfig = { clientId: FAKE_CLIENT_ID, clientSecret: FAKE_CLIENT_SECRET, redirectUri: "https://home.test/api/sonos/callback" };
let sonosRow = { refreshToken: "rt-1", sonosHouseholdId: FAKE_HOUSEHOLD, needsReconnect: false };
const sonosStore: SonosTokenStore = {
  async load() { return { ...sonosRow }; },
  async saveRefreshToken(_household, token) { sonosRow = { ...sonosRow, refreshToken: token }; },
  async markNeedsReconnect() {},
};
const spotifyStore: SpotifyTokenStore = {
  async load() { return { refreshToken: "s-rt", needsReconnect: false, spotifyUserId: "me" }; },
  async saveRefreshToken() {},
  async markNeedsReconnect() {},
};
const spotify = { config: { clientId: "s", clientSecret: "s", redirectUri: "https://x" }, store: spotifyStore };

/** What Spotify lists. Sonos rooms show up by name; the Patio never does. */
let devices = [
  { id: "sp-sport", name: "Sport Court", type: "Speaker", is_active: false, volume_percent: 30 },
  { id: "sp-kitchen", name: "Kitchen", type: "Speaker", is_active: false, volume_percent: 30 },
  { id: "echo", name: "Kitchen Echo", type: "Speaker", is_active: false, volume_percent: 30 },
];
const spotifyCalls: { method: string; path: string; body: unknown }[] = [];
const original = globalThis.fetch;
globalThis.fetch = (async (input: URL | string, init?: RequestInit) => {
  const url = String(input);
  if (url.startsWith("https://accounts.spotify.com/")) return Response.json({ access_token: "sat", expires_in: 3600 });
  if (!url.startsWith("https://api.spotify.com/")) return original(input, init);
  const parsed = new URL(url);
  const path = parsed.pathname.replace(/^\/v1/, "");
  spotifyCalls.push({ method: init?.method ?? "GET", path: path + parsed.search, body: typeof init?.body === "string" ? JSON.parse(init.body) : null });
  if (path === "/me/player/devices") return Response.json({ devices });
  if (path === "/me/player") return new Response(null, { status: 204 });
  if (path === "/me/playlists") return Response.json({ items: [{ id: "dinner1", name: "Dinner", tracks: { total: 10 } }] });
  if (path === "/search") {
    return Response.json({
      tracks: { items: [{ type: "track", id: "heresun", name: "Here Comes the Sun", explicit: false, uri: "spotify:track:heresun", artists: [{ id: "beatles", name: "The Beatles" }], album: { images: [] } }] },
      artists: { items: [] }, albums: { items: [] }, playlists: { items: [] },
    });
  }
  if (path === "/me/player/play") return new Response(null, { status: 204 });
  return Response.json({ error: { status: 404, message: "Not found" } }, { status: 404 });
}) as typeof fetch;
const stub = globalThis.fetch;

const groupOf = (id: string) => [...fakeState.groups.values()].find((g: { playerIds: string[] }) => g.playerIds.includes(id)) as { coordinatorId: string; playerIds: string[] };
const plays = () => spotifyCalls.filter(call => call.path.startsWith("/me/player/play"));

try {
  // One room Spotify can see: nothing to regroup, its Spotify id comes back.
  const one = await readyRoomsForSpotify(10, [SPORT], sonosConfig, sonosStore, spotify);
  assert.deepEqual(one, { deviceId: "sp-sport", roomNames: ["Sport Court"] });

  // Several rooms: grouped, led by one Spotify can see.
  const two = await readyRoomsForSpotify(10, [PATIO, SPORT, KITCHEN], sonosConfig, sonosStore, spotify);
  assert.equal(two.deviceId, "sp-sport", "the Patio isn't in Spotify, so the Sport Court leads");
  assert.deepEqual(two.roomNames, ["Sport Court", "Patio", "Kitchen"]);
  assert.equal(groupOf(SPORT).coordinatorId, SPORT);
  assert.deepEqual([...groupOf(SPORT).playerIds].sort(), [KITCHEN, PATIO, SPORT].sort());

  // Back to one room: the others leave its group.
  await readyRoomsForSpotify(10, [SPORT], sonosConfig, sonosStore, spotify);
  assert.deepEqual(groupOf(SPORT).playerIds, [SPORT]);

  // The room was grouped under another: it's taken out first, so it leads.
  fakePlay(fakeState, [KITCHEN, SPORT]);
  assert.equal(groupOf(SPORT).coordinatorId, KITCHEN);
  await readyRoomsForSpotify(10, [SPORT], sonosConfig, sonosStore, spotify);
  assert.deepEqual(groupOf(SPORT).playerIds, [SPORT]);
  assert.equal(groupOf(SPORT).coordinatorId, SPORT);

  // A room Spotify can't see: plain words, and the speakers are left as they were.
  fakePlay(fakeState, [KITCHEN, PATIO]);
  const before = fakeState.calls.filter((call: string) => call.startsWith("POST")).length;
  await assert.rejects(readyRoomsForSpotify(10, [PATIO], sonosConfig, sonosStore, spotify), (e: SonosError) => e.problem === "spotify_not_found");
  assert.equal(fakeState.calls.filter((call: string) => call.startsWith("POST")).length, before, "no regrouping");
  await assert.rejects(readyRoomsForSpotify(10, ["RINCON_NOPE01400"], sonosConfig, sonosStore, spotify), (e: SonosError) => e.problem === "unknown_room");
  await assert.rejects(readyRoomsForSpotify(10, [SPORT], sonosConfig, sonosStore, null), (e: SonosError) => e.problem === "spotify_problem");

  // ── voice: "play X in the sport court" just plays ──
  forgetSonosCache(10);
  forgetMusicCache(10);
  const sonosState = await getSonosState(10, sonosConfig, sonosStore);
  const links: MusicLinks = { householdId: 10, spotify, sonos: { config: sonosConfig, store: sonosStore }, allowExplicit: async () => true };
  const room = (name: string) => sonosState.rooms.find(r => r.name === name)!;

  let result = await runMusicInRooms({ type: "music.playlist", name: "here comes the sun", speaker: "sport court", prefer: null }, [room("Sport Court")], sonosState.groups, links);
  assert.deepEqual(result, { done: true, reply: "Playing Here Comes the Sun by The Beatles in the Sport Court." });
  assert.deepEqual(plays().at(-1), { method: "PUT", path: "/me/player/play?device_id=sp-sport", body: { uris: ["spotify:track:heresun"] } });

  // One of the household's playlists, in two rooms.
  result = await runMusicInRooms({ type: "music.playlist", name: "dinner", speaker: "sport court and kitchen", prefer: null }, [room("Sport Court"), room("Kitchen")], sonosState.groups, links);
  assert.deepEqual(result, { done: true, reply: "Playing Dinner in the Sport Court and the Kitchen." });
  assert.deepEqual(plays().at(-1), { method: "PUT", path: "/me/player/play?device_id=sp-sport", body: { context_uri: "spotify:playlist:dinner1" } });
  assert.deepEqual([...groupOf(SPORT).playerIds].sort(), [KITCHEN, SPORT].sort());

  // A room Spotify can't see: nothing plays, and it says how to fix it.
  const playsBefore = plays().length;
  result = await runMusicInRooms({ type: "music.playlist", name: "dinner", speaker: "patio", prefer: null }, [room("Patio")], sonosState.groups, links);
  assert.deepEqual(result, { done: false, reply: "Spotify can't see the Patio right now. Play something there once from the Spotify or Sonos app, then try again." });
  assert.equal(plays().length, playsBefore);

  // "Play music on the patio" with Spotify not seeing it: Sonos carries on with what the room had.
  fakePlay(fakeState, [PATIO]);
  result = await runMusicInRooms({ type: "music.control", command: "play", speaker: "patio" }, [room("Patio")], sonosState.groups, links);
  assert.equal(result.done, true);
  assert.ok(fakeState.calls.some((call: string) => /^POST \/groups\/RINCON_PATIO[^/]*\/playback\/play$/.test(call)));

  // Pause, skip and volume go to the Sonos room.
  forgetSonosCache(10);
  const now = await getSonosState(10, sonosConfig, sonosStore);
  result = await runMusicInRooms({ type: "music.control", command: "pause", speaker: "kitchen" }, [room("Kitchen"), room("Sport Court")], now.groups, links);
  assert.deepEqual(result, { done: true, reply: "Paused in the Kitchen and the Sport Court." });
  assert.equal(fakeState.calls.filter((call: string) => call.endsWith("/playback/pause")).length, 1, "grouped rooms are paused once");
  result = await runMusicInRooms({ type: "music.volume", change: "set", percent: 50, speaker: "patio" }, [room("Patio")], now.groups, links);
  assert.deepEqual(result, { done: true, reply: "Volume 5 in the Patio." });

  // Nothing found: the speakers aren't touched.
  globalThis.fetch = (async (input: URL | string, init?: RequestInit) => {
    const url = String(input);
    if (url.includes("/search")) return Response.json({ tracks: { items: [] }, artists: { items: [] }, albums: { items: [] }, playlists: { items: [] } });
    return stub(input, init);
  }) as typeof fetch;
  const posts = fakeState.calls.filter((call: string) => call.startsWith("POST")).length;
  result = await runMusicInRooms({ type: "music.playlist", name: "zzzz", speaker: "sport court", prefer: null }, [room("Sport Court")], now.groups, links);
  assert.deepEqual(result, { done: false, reply: "I couldn't find zzzz on Spotify." });
  assert.equal(fakeState.calls.filter((call: string) => call.startsWith("POST")).length, posts);
  globalThis.fetch = stub;

  // A play that will be refused (explicit music off and the song can't be checked) leaves the speakers alone.
  const postsBefore = fakeState.calls.filter((call: string) => call.startsWith("POST")).length;
  result = await runMusicInRooms({ type: "music.playlist", name: "here comes the sun", speaker: "patio", prefer: null }, [room("Patio"), room("Kitchen")], now.groups, { ...links, allowExplicit: async () => false });
  assert.equal(result.done, false);
  assert.equal(fakeState.calls.filter((call: string) => call.startsWith("POST")).length, postsBefore, "no regrouping before a refused play");

  // An Echo Spotify can't see.
  devices = devices.filter(device => device.id !== "echo");
  const echo = placeForVoice("kitchen echo", "play jazz on the kitchen echo", now.rooms, devices.map(d => ({ id: d.id, name: d.name, type: d.type })));
  assert.equal(echo.kind, "reply");
  assert.match((echo as { reply: string }).reply, /^I can't see the kitchen echo right now\. If it's an Echo, say "Alexa, play Spotify" on it once, then try again\./);
} finally {
  globalThis.fetch = original;
  await fake.close();
}

console.log("music-places tests passed");
