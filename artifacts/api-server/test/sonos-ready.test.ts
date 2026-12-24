// Sonos rooms ready for Spotify: one play path for tap, voice and the app
// (lib/playInRooms.ts), keeping the last-played room visible to Spotify
// (keepRoomsReady), never touching music playing elsewhere, grouping phrases,
// and how long a play takes. Against the fake Sonos and a stubbed Spotify.
import assert from "node:assert/strict";
import type { SonosTokenStore } from "../src/lib/sonosClient";
import type { SpotifyTokenStore } from "../src/lib/spotifyClient";
import {
  HELPER_HANDOFF, KEEP_READY, SPOTIFY_WAKE, forgetKeepReady, forgetRoomSpeakers, forgetSonosCache, forgetSonosFavorites, forgetSpotifyWake,
  keepRoomsReady, readyRoomsForSpotify, reportSpeakerEventsTo, runSonosCommand, type SpeakerEvent,
} from "../src/lib/kioskSonos";
import { forgetMusicCache, getMusicState } from "../src/lib/kioskMusic";
import { forgetLastPlaylist, playIn, type PlayLinks } from "../src/lib/playInRooms";
import { relayPoll, resetRelays } from "../src/lib/sonosRelay";
import { rememberSpotifySpeakers, rememberedSpeakerFor, storeSpotifySpeakersIn } from "../src/lib/spotifySpeakerMemory";
import { parseRoomPhrase } from "../src/lib/voiceSonos";
// @ts-expect-error plain JS test helper
import { FAKE_CLIENT_ID, FAKE_CLIENT_SECRET, FAKE_HOUSEHOLD, createFakeSonosState, startFakeSonos } from "./fake-sonos.mjs";

// ── grouping phrases, like the Sonos app ──
const ROOMS = ["Sport Court", "Kitchen", "Basement"];
const phrase = (text: string) => parseRoomPhrase(text, ROOMS);
assert.deepEqual(phrase("just the sport court"), { type: "rooms.move", rooms: ["Sport Court"] });
assert.deepEqual(phrase("only the kitchen"), { type: "rooms.move", rooms: ["Kitchen"] });
assert.deepEqual(phrase("just play it in the basement"), { type: "rooms.move", rooms: ["Basement"] });
assert.deepEqual(phrase("play it only in the sport court"), { type: "rooms.move", rooms: ["Sport Court"] });
assert.deepEqual(phrase("the kitchen only"), { type: "rooms.move", rooms: ["Kitchen"] });
assert.deepEqual(phrase("move it to the sport court"), { type: "rooms.move", rooms: ["Sport Court"] });
assert.deepEqual(phrase("add the kitchen"), { type: "rooms.add", rooms: ["Kitchen"] });
assert.deepEqual(phrase("play it in the basement too"), { type: "rooms.add", rooms: ["Basement"] });
assert.deepEqual(phrase("play it everywhere"), { type: "rooms.everywhere" });
assert.deepEqual(phrase("everywhere"), { type: "rooms.everywhere" });
assert.equal(phrase("just a minute"), null, "not a room");
assert.equal(phrase("only five more minutes"), null);

// ── against the fake Sonos ──
const SPORT = "RINCON_SPORT01400";
const KITCHEN = "RINCON_KITCHEN1400";
const fakeState = createFakeSonosState([[SPORT, "Sport Court"], [KITCHEN, "Kitchen"]]);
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
const H = 30;
const links = (allowExplicit = false): PlayLinks => ({ householdId: H, spotify, sonos: { config: sonosConfig, store: sonosStore }, allowExplicit });
SPOTIFY_WAKE.gapMs = 2;

// A stubbed Spotify. `listed`: which Sonos rooms its device list shows. `active`: the current Spotify speaker
// (a phone, playing or paused), or none. A transfer to a room's old id brings the room back when `takesTransfer`.
const spot = {
  listed: new Set<string>(["Sport Court"]),
  active: null as null | { id: string; name: string; playing: boolean },
  takesTransfer: true,
  /** When true, a Spotify play on a room makes its Sonos group play (as Sonos would report it). */
  playMovesSonos: false,
  /** Extra devices, e.g. a Sonos group listed under its leader ("Kitchen + 1"). */
  extra: [] as Array<{ id: string; name: string }>,
  delayMs: 0,
  noPlaylists: false,
  calls: [] as string[],
  plays: [] as string[],
  transfers: [] as Array<{ device_ids: string[]; play: boolean }>,
};
const ROOM_IDS: Record<string, string> = { "Sport Court": "sp-sport", Kitchen: "sp-kitchen" };
const original = globalThis.fetch;
globalThis.fetch = (async (input: URL | string, init?: RequestInit) => {
  const url = String(input);
  if (url.startsWith("https://accounts.spotify.com/")) return Response.json({ access_token: "sat", expires_in: 3600 });
  if (!url.startsWith("https://api.spotify.com/")) return original(input, init);
  if (spot.delayMs) await new Promise(done => setTimeout(done, spot.delayMs));
  const path = new URL(url).pathname.replace(/^\/v1/, "");
  const method = init?.method ?? "GET";
  spot.calls.push(`${method} ${path}`);
  if (path === "/me/player/devices") {
    // A Sonos room playing Spotify content (a woken favorite) shows up, like the real thing.
    for (const [name, id] of [["Sport Court", SPORT], ["Kitchen", KITCHEN]] as const) {
      const group = [...fakeState.groups.values()].find((g: { playerIds: string[] }) => g.playerIds.includes(id)) as { playback: string; track: { service?: { name: string } } | null } | undefined;
      if (group?.playback === "PLAYBACK_STATE_PLAYING" && group.track?.service?.name === "Spotify") spot.listed.add(name);
    }
    return Response.json({ devices: [
      { id: "phone", name: "Adam's iPhone", type: "Smartphone", is_active: spot.active?.id === "phone", volume_percent: 50 },
      ...[...spot.listed].map(name => ({ id: ROOM_IDS[name], name, type: "Speaker", is_active: false, volume_percent: 30 })),
      ...spot.extra.map(device => ({ ...device, type: "Speaker", is_active: false, volume_percent: 30 })),
    ] });
  }
  if (path === "/me/player" && method === "GET") {
    return spot.active ? Response.json({ is_playing: spot.active.playing, device: { id: spot.active.id, name: spot.active.name, type: "Smartphone" }, item: null }) : new Response(null, { status: 204 });
  }
  if (path === "/me/player" && method === "PUT") {
    const body = JSON.parse(String(init!.body)) as { device_ids: string[]; play: boolean };
    spot.transfers.push(body);
    const name = Object.keys(ROOM_IDS).find(key => ROOM_IDS[key] === body.device_ids[0]);
    if (!spot.takesTransfer || !name) return Response.json({ error: { status: 404, message: "Device not found" } }, { status: 404 });
    spot.listed.add(name);
    spot.active = { id: body.device_ids[0], name, playing: body.play };
    return new Response(null, { status: 204 });
  }
  if (path.startsWith("/me/player/play")) {
    spot.plays.push(url);
    // Spotify Connect playing on a Sonos room: its Sonos group plays (Spotify, as Sonos reports it).
    const device = new URL(url).searchParams.get("device_id");
    const roomId = device === "sp-sport" ? SPORT : device === "sp-kitchen" ? KITCHEN : null;
    const group = roomId ? [...fakeState.groups.values()].find((g: { playerIds: string[] }) => g.playerIds.includes(roomId)) as { playback: string; track: unknown } | undefined : undefined;
    if (group && spot.playMovesSonos) { group.playback = "PLAYBACK_STATE_PLAYING"; group.track = { name: "Clean", artist: { name: "A" }, album: { name: "" }, imageUrl: null, service: { name: "Spotify Connect" } }; }
    return new Response(null, { status: 204 });
  }
  if (path === "/me/playlists") return Response.json({ items: spot.noPlaylists ? [] : [{ id: "dinnerList0001", name: "Dinner", tracks: { total: 10 } }] });
  if (/^\/playlists\/\w+\/items$/.test(path)) return Response.json({ total: 1, items: [{ track: { type: "track", id: "dinnerSong01", name: "Clean", explicit: false, uri: "spotify:track:dinnerSong01", is_playable: true } }] });
  if (path === "/tracks/relayClean01") return Response.json({ type: "track", id: "relayClean01", name: "Clean", explicit: false, uri: "spotify:track:relayClean01" });
  if (path === "/tracks/relayRude001") return Response.json({ type: "track", id: "relayRude001", name: "Rude", explicit: true, uri: "spotify:track:relayRude001" });
  if (path === "/tracks/clean1") return Response.json({ type: "track", id: "clean1", name: "Clean", explicit: false, uri: "spotify:track:clean1" });
  if (path === "/tracks/rude1") return Response.json({ type: "track", id: "rude1", name: "Rude", explicit: true, uri: "spotify:track:rude1" });
  return Response.json({ error: { status: 404, message: "Not found" } }, { status: 404 });
}) as typeof fetch;

const events: SpeakerEvent[] = [];
reportSpeakerEventsTo(event => events.push(event));
const groupPosts = () => fakeState.calls.filter((call: string) => /modifyGroupMembers|groups\/createGroup/.test(call)).length;
const posts = () => fakeState.calls.filter((call: string) => call.startsWith("POST")).length;
const reset = () => {
  forgetSonosCache(H); forgetMusicCache(H); forgetSpotifyWake(H); forgetSonosFavorites(H); forgetKeepReady(H); forgetRoomSpeakers(H);
  spot.calls.length = 0; spot.plays.length = 0; spot.transfers.length = 0; events.length = 0;
};
const track = (id: string) => ({ kind: "play_item" as const, item: { type: "track" as const, id }, deviceId: null });

try {
  // 1. Spotify lists the room: it plays there, through the room's own Spotify id.
  reset();
  let played = await playIn(links(), [SPORT], track("clean1"));
  assert.equal(played.ok, true, JSON.stringify(played));
  assert.ok(played.ok && played.how === "ready");
  assert.ok(spot.plays.at(-1)!.includes("device_id=sp-sport"));
  assert.deepEqual(events.map(e => e.outcome), ["played_ready"]);
  assert.ok(events.every(e => !JSON.stringify(e).includes("Sport")), "events hold no names");

  // Same rooms again: already grouped exactly, so no regroup at all.
  const regroups = groupPosts();
  await playIn(links(), [SPORT], track("clean1"));
  assert.equal(groupPosts(), regroups, "no redundant regroup");

  // Two rooms, one Spotify lists: grouped under it, like the Sonos app.
  played = await playIn(links(), [KITCHEN, SPORT], track("clean1"));
  assert.ok(played.ok && played.roomNames.join() === "Sport Court,Kitchen", JSON.stringify(played));

  // 2. A play the explicit setting refuses changes nothing on the speakers, even though the reads ran alongside.
  forgetSonosCache(H);
  const before = posts();
  played = await playIn(links(false), [KITCHEN], track("rude1"));
  assert.equal(played.ok, false);
  assert.ok(!played.ok && played.from === "spotify", JSON.stringify(played));
  assert.equal(posts(), before, "nothing regrouped for a refused play");

  // 3. Drop-out and recovery: the room was played in (so it's kept ready), then drops out of Spotify's list.
  reset();
  KEEP_READY.everyMs = 0;
  spot.listed = new Set(["Sport Court"]);
  await getMusicState(H, spotify.config, spotifyStore); // the Music tab's poll remembers each speaker's id
  assert.ok((await playIn(links(), [SPORT], track("clean1"))).ok);
  // Later the music ends and the room goes idle.
  fakeState.groups.forEach((g: { track: unknown; playback: string }) => { g.track = null; g.playback = "PLAYBACK_STATE_IDLE"; });
  forgetSonosCache(H);
  spot.listed.delete("Sport Court");
  spot.active = null;
  spot.transfers.length = 0;
  assert.equal(await keepRoomsReady(H, sonosConfig, sonosStore, spotify), "transferred");
  assert.deepEqual(spot.transfers, [{ device_ids: ["sp-sport"], play: false }], "paused: no sound");
  assert.equal(spot.plays.length, 1, "nothing played by keeping it ready");
  assert.equal(await keepRoomsReady(H, sonosConfig, sonosStore, spotify), "listed");
  // …so the next play is the quick one.
  played = await playIn(links(), [SPORT], track("clean1"));
  assert.ok(played.ok && played.how === "ready", JSON.stringify(played));

  // Only for a while after HomeHub played there: later, a parent's phone shouldn't start in an empty room.
  spot.listed.delete("Sport Court");
  spot.active = null;
  spot.transfers.length = 0;
  KEEP_READY.forMs = 0;
  await new Promise(done => setTimeout(done, 2));
  assert.equal(await keepRoomsReady(H, sonosConfig, sonosStore, spotify), "stale");
  assert.deepEqual(spot.transfers, []);
  KEEP_READY.forMs = 60 * 60_000;
  // Spotify refusing the old id stops the tries until the next play.
  spot.takesTransfer = false;
  assert.equal(await keepRoomsReady(H, sonosConfig, sonosStore, spotify), "transfer_refused");
  assert.equal(await keepRoomsReady(H, sonosConfig, sonosStore, spotify), "stale");
  assert.equal(spot.transfers.length, 1);
  spot.takesTransfer = true;
  spot.listed.add("Sport Court");
  assert.ok((await playIn(links(), [SPORT], track("clean1"))).ok);

  // 4. Music playing elsewhere is never moved or interrupted by keeping rooms ready.
  spot.listed.delete("Sport Court");
  spot.active = { id: "phone", name: "Adam's iPhone", playing: true };
  spot.transfers.length = 0;
  assert.equal(await keepRoomsReady(H, sonosConfig, sonosStore, spotify), "busy");
  spot.active = { id: "phone", name: "Adam's iPhone", playing: false };
  assert.equal(await keepRoomsReady(H, sonosConfig, sonosStore, spotify), "busy", "a paused phone is still someone's");
  assert.deepEqual(spot.transfers, []);
  // …and a room playing something of its own (the radio) isn't touched either.
  spot.active = null;
  const sportGroup = [...fakeState.groups.values()].find((g: { playerIds: string[] }) => g.playerIds.includes(SPORT)) as { playback: string };
  sportGroup.playback = "PLAYBACK_STATE_PLAYING";
  forgetSonosCache(H);
  assert.equal(await keepRoomsReady(H, sonosConfig, sonosStore, spotify), "in_use");
  // …nor a room paused on music (someone pressed Pause): a transfer would put Spotify on it in place of what
  // was paused, and a Sonos speaker may start playing on a transfer (AJ, 2026-12-15).
  sportGroup.playback = "PLAYBACK_STATE_PAUSED";
  forgetSonosCache(H);
  assert.equal(await keepRoomsReady(H, sonosConfig, sonosStore, spotify), "in_use");
  assert.deepEqual(spot.transfers, []);

  // Asked to play while the phone plays: the play itself moves Spotify (one stream per account, as in the
  // Spotify app), but the wake never borrows the phone's music by transferring it to the room's old id.
  spot.active = { id: "phone", name: "Adam's iPhone", playing: true };
  forgetSonosCache(H);
  played = await playIn(links(), [SPORT], track("clean1"));
  assert.deepEqual(spot.transfers, [], "no transfer while the phone plays");
  assert.ok(played.ok && played.how === "wake", JSON.stringify(played));
  spot.active = null;

  // 5. Spotify won't take the old id and the room can't be woken: one plain reason, logged as an outcome.
  reset();
  KEEP_READY.everyMs = 0;
  spot.listed = new Set();
  spot.takesTransfer = false;
  fakeState.groups.forEach((g: { track: unknown; playback: string }) => { g.track = null; g.playback = "PLAYBACK_STATE_IDLE"; });
  const savedFavs = fakeState.favorites;
  const savedLists = fakeState.sonosPlaylists;
  fakeState.favorites = [];
  fakeState.sonosPlaylists = [];
  played = await playIn(links(), [SPORT], track("clean1"));
  assert.equal(played.ok, false);
  assert.ok(!played.ok && played.reply === "The Sport Court isn't set up for Spotify yet. A parent can fix it once in Settings → Music → Sonos speakers.", JSON.stringify(played));
  assert.deepEqual(events.map(e => [e.event, e.outcome]), [["sonos_favorites", undefined], ["wake_failed", "no_waker"], ["play_in_rooms", "spotify_not_found"]]);
  // What Sonos sent against what HomeHub kept, counts only: tells "no favorites" from "favorites HomeHub can't read".
  assert.deepEqual(events[0], { event: "sonos_favorites", householdId: H, favoritesSent: 0, favoritesKept: 0, playlistsSent: 0, playlistsKept: 0, spotifyFavorites: 0 });
  // The room is busy with the Sonos app's own music: the reply says it was left alone, not that HomeHub played.
  const kitchenGroup = () => [...fakeState.groups.values()].find((g: { playerIds: string[] }) => g.playerIds.includes(SPORT)) as { playback: string; track: unknown };
  kitchenGroup().playback = "PLAYBACK_STATE_PLAYING";
  kitchenGroup().track = { name: "Morning Radio", artist: { name: "KQRS" }, album: { name: "" }, imageUrl: null, service: { name: "TuneIn" } };
  forgetSonosCache(H);
  played = await playIn(links(), [SPORT], track("clean1"));
  assert.ok(!played.ok && played.reply.endsWith(" The Sport Court is still playing Morning Radio from the Sonos app; I left that alone."), JSON.stringify(played));
  assert.equal(kitchenGroup().playback, "PLAYBACK_STATE_PLAYING", "and it really was left alone");
  fakeState.groups.forEach((g: { track: unknown; playback: string }) => { g.track = null; g.playback = "PLAYBACK_STATE_IDLE"; });
  fakeState.favorites = savedFavs;
  fakeState.sonosPlaylists = savedLists;
  spot.takesTransfer = true;

  // 5b. The Sport Court is grouped under the Kitchen, and Spotify lists the group only as "Kitchen + 1" (lowercase
  //     here, as names can come either way): it plays through the Kitchen, then the Kitchen leaves.
  reset();
  spot.listed = new Set();
  spot.extra = [{ id: "sp-kitchen", name: "kitchen + 1" }];
  spot.playMovesSonos = true;
  HELPER_HANDOFF.checkMs = 5;
  fakeState.groups.forEach((g: { track: unknown; playback: string }) => { g.track = null; g.playback = "PLAYBACK_STATE_IDLE"; });
  await runSonosCommand(H, { kind: "add", roomId: SPORT, toRoomId: KITCHEN }, sonosConfig, sonosStore);
  const groupWith = (id: string) => ([...fakeState.groups.values()].find((g: { playerIds: string[] }) => g.playerIds.includes(id)) as { playerIds: string[] }).playerIds;
  assert.deepEqual([...groupWith(SPORT)].sort(), [KITCHEN, SPORT].sort());
  played = await playIn(links(), [SPORT], track("clean1"));
  assert.ok(played.ok && played.how === "group" && played.roomNames.join() === "Sport Court", JSON.stringify(played));
  assert.ok(spot.plays.at(-1)!.includes("device_id=sp-kitchen"), "played through the group's leader");
  assert.deepEqual(groupWith(SPORT), [SPORT], "then the Kitchen left: just the Sport Court");
  assert.ok(events.some(e => e.outcome === "played_group"));
  // A play that may not wake or borrow a room (the gym screen's, `wake: false`) still goes through the leader
  // of the group its room is already in.
  fakeState.groups.forEach((g: { track: unknown; playback: string }) => { g.track = null; g.playback = "PLAYBACK_STATE_IDLE"; });
  await runSonosCommand(H, { kind: "add", roomId: SPORT, toRoomId: KITCHEN }, sonosConfig, sonosStore);
  assert.deepEqual([...groupWith(SPORT)].sort(), [KITCHEN, SPORT].sort());
  forgetSonosCache(H);
  played = await playIn(links(), [SPORT], track("clean1"), { wake: false });
  assert.ok(played.ok && played.how === "group" && played.roomNames.join() === "Sport Court", JSON.stringify(played));
  assert.ok(spot.plays.at(-1)!.includes("device_id=sp-kitchen"), "played through the group's leader");
  assert.deepEqual(groupWith(SPORT), [SPORT], "then the Kitchen left");
  spot.extra = [];

  // 5c. Spotify can't see the Sport Court at all, but it lists the (idle) Kitchen: Spotify plays there, the Sport
  //     Court joins, the Kitchen leaves, and the Sport Court keeps playing.
  HELPER_HANDOFF.checkMs = 5;
  reset();
  spot.playMovesSonos = true;
  spot.listed = new Set(["Kitchen"]);
  fakeState.groups.forEach((g: { track: unknown; playback: string }) => { g.track = null; g.playback = "PLAYBACK_STATE_IDLE"; });
  const groupOfRoom = (id: string) => [...fakeState.groups.values()].find((g: { playerIds: string[] }) => g.playerIds.includes(id)) as { playerIds: string[]; playback: string };
  played = await playIn(links(), [SPORT], track("clean1"));
  assert.ok(played.ok && played.how === "helper" && played.roomNames.join() === "Sport Court", JSON.stringify(played));
  assert.ok(spot.plays.at(-1)!.includes("device_id=sp-kitchen"), "played through the Kitchen");
  assert.deepEqual(groupOfRoom(SPORT).playerIds, [SPORT], "the Kitchen left");
  assert.equal(groupOfRoom(SPORT).playback, "PLAYBACK_STATE_PLAYING", "the Sport Court kept playing");
  assert.equal(groupOfRoom(KITCHEN).playback, "PLAYBACK_STATE_IDLE", "and the Kitchen is quiet");
  assert.deepEqual(events.filter(e => e.event === "helper_handoff").map(e => e.outcome), ["kept_playing"]);
  // The Kitchen was muted while it handed over, and unmuted only after it left.
  const muteCalls = fakeState.calls.filter((call: string) => call.includes("/playerVolume/mute"));
  assert.equal(muteCalls.length, 2, "muted, then unmuted");
  assert.equal(fakeState.muted.size, 0, "nothing left muted");
  // The same play with `wake: false` (the gym screen's) never borrows the Kitchen: Spotify can't reach the
  // Sport Court, and the Kitchen isn't asked whether it's muted, muted, grouped or played in.
  fakeState.groups.forEach((g: { track: unknown; playback: string }) => { g.track = null; g.playback = "PLAYBACK_STATE_IDLE"; });
  forgetSonosCache(H);
  forgetSpotifyWake(H);
  spot.listed = new Set(["Kitchen"]);
  spot.plays.length = 0;
  const noBorrow = fakeState.calls.length;
  played = await playIn(links(), [SPORT], track("clean1"), { wake: false });
  assert.ok(!played.ok && played.problem === "spotify_not_found", JSON.stringify(played));
  assert.equal(spot.plays.length, 0, "nothing played through the Kitchen");
  assert.ok(!fakeState.calls.slice(noBorrow).some((call: string) => /playerVolume|modifyGroupMembers|favorites|playlists/.test(call)), fakeState.calls.slice(noBorrow).join(", "));
  assert.deepEqual([groupOfRoom(KITCHEN).playerIds, groupOfRoom(KITCHEN).playback], [[KITCHEN], "PLAYBACK_STATE_IDLE"]);
  // If the music stopped when the Kitchen left (real Sonos not confirmed), it's reported and left alone: the
  // Kitchen never rejoins and nothing is restarted (someone may have paused it).
  fakeState.musicStopsWithCoordinator = true;
  fakeState.groups.forEach((g: { track: unknown; playback: string }) => { g.track = null; g.playback = "PLAYBACK_STATE_IDLE"; });
  forgetSonosCache(H);
  spot.listed = new Set(["Kitchen"]);
  events.length = 0;
  played = await playIn(links(), [SPORT], track("clean1"));
  assert.ok(played.ok && played.how === "helper", JSON.stringify(played));
  assert.deepEqual(groupOfRoom(SPORT).playerIds, [SPORT], "the Kitchen didn't rejoin");
  assert.equal(groupOfRoom(KITCHEN).playback, "PLAYBACK_STATE_IDLE", "the Kitchen stays quiet");
  assert.equal(fakeState.muted.size, 0);
  assert.deepEqual(events.filter(e => e.event === "helper_handoff").map(e => e.outcome), ["paused"]);
  fakeState.musicStopsWithCoordinator = false;
  // A room the family muted on purpose isn't borrowed, and stays muted.
  fakeState.groups.forEach((g: { track: unknown; playback: string }) => { g.track = null; g.playback = "PLAYBACK_STATE_IDLE"; });
  await runSonosCommand(H, { kind: "remove", roomId: KITCHEN }, sonosConfig, sonosStore).catch(() => undefined);
  fakeState.muted.add(KITCHEN);
  forgetSonosCache(H);
  spot.listed = new Set(["Kitchen"]);
  forgetSpotifyWake(H);
  spot.plays.length = 0;
  const savedFavs2 = fakeState.favorites, savedLists2 = fakeState.sonosPlaylists;
  fakeState.favorites = [];
  fakeState.sonosPlaylists = [];
  forgetSonosFavorites(H);
  played = await playIn(links(), [SPORT], track("clean1"));
  assert.equal(played.ok, false, JSON.stringify(played));
  assert.equal(spot.plays.length, 0, "nothing played through the muted Kitchen");
  assert.ok(fakeState.muted.has(KITCHEN), "still muted");
  fakeState.muted.delete(KITCHEN);
  fakeState.favorites = savedFavs2;
  fakeState.sonosPlaylists = savedLists2;

  // A helper room that's paused (someone may come back to it) or playing something of its own is never borrowed.
  fakeState.groups.forEach((g: { track: unknown; playback: string }) => { g.track = null; g.playback = "PLAYBACK_STATE_IDLE"; });
  await runSonosCommand(H, { kind: "remove", roomId: KITCHEN }, sonosConfig, sonosStore).catch(() => undefined);
  groupOfRoom(KITCHEN).playback = "PLAYBACK_STATE_PAUSED";
  forgetSonosCache(H);
  spot.listed = new Set(["Kitchen"]);
  fakeState.favorites = [];
  fakeState.sonosPlaylists = [];
  forgetSonosFavorites(H);
  forgetSpotifyWake(H);
  spot.plays.length = 0;
  played = await playIn(links(), [SPORT], track("clean1"));
  assert.equal(played.ok, false, JSON.stringify(played));
  assert.equal(spot.plays.length, 0, "nothing played in the busy Kitchen");
  fakeState.favorites = savedFavs;
  fakeState.sonosPlaylists = savedLists;
  spot.playMovesSonos = false;

  // 5d. The wall screen app's Sonos relay is connected and found the Sport Court: the speaker plays the Spotify
  //     links itself (no Spotify Connect, no regrouping through the cloud), even though Spotify lists nothing.
  reset();
  spot.listed = new Set();
  spot.plays.length = 0;
  const relayRoomList = [{ uuid: SPORT, name: "Sport Court" }];
  const callsBefore = fakeState.calls.filter((call: string) => call.startsWith("POST")).length;
  let relayPolled = relayPoll(H, 1, relayRoomList, [], { waitMs: 2_000 });
  const viaRelay = playIn(links(), [SPORT], track("relayClean01"));
  const delivered = await relayPolled;
  assert.equal(delivered.length, 1);
  assert.deepEqual(delivered[0].command, { kind: "play", rooms: [SPORT], links: ["spotify:track:relayClean01"] });
  relayPolled = relayPoll(H, 1, relayRoomList, [{ id: delivered[0].id, ok: true }], { waitMs: 20 });
  played = await viaRelay;
  assert.ok(played.ok && played.how === "relay" && played.roomNames.join() === "Sport Court", JSON.stringify(played));
  assert.equal(spot.plays.length, 0, "Spotify Connect wasn't used");
  assert.equal(fakeState.calls.filter((call: string) => call.startsWith("POST")).length, callsBefore, "nothing changed through the cloud");
  await relayPolled;
  // The explicit filter still applies: nothing is sent to the speaker.
  relayPolled = relayPoll(H, 1, relayRoomList, [], { waitMs: 50 });
  played = await playIn(links(), [SPORT], track("relayRude001"));
  assert.ok(!played.ok && played.problem === "explicit", JSON.stringify(played));
  assert.deepEqual(await relayPolled, []);
  // Sonos has no Spotify account: the speaker says so, and the reply says how to fix it.
  relayPolled = relayPoll(H, 1, relayRoomList, [], { waitMs: 2_000 });
  const refusedPlay = playIn(links(), [SPORT], track("relayClean01"));
  const refusedCmd = await relayPolled;
  relayPolled = relayPoll(H, 1, relayRoomList, [{ id: refusedCmd[0].id, ok: false, problem: "spotify_not_added" }], { waitMs: 20 });
  played = await refusedPlay;
  assert.ok(!played.ok && played.problem === "spotify_not_added" && /Sonos app/.test(played.reply), JSON.stringify(played));
  await relayPolled;
  // A room the relay didn't find (the Kitchen) goes the usual way.
  resetRelays();
  relayPolled = relayPoll(H, 1, relayRoomList, [], { waitMs: 50 });
  spot.listed = new Set(["Kitchen"]);
  played = await playIn(links(), [KITCHEN], track("clean1"));
  assert.ok(played.ok && played.how !== "relay", JSON.stringify(played));
  assert.deepEqual(await relayPolled, []);
  resetRelays();

  const groupOfRoom5e = (id: string) => [...fakeState.groups.values()].find((g: { playerIds: string[] }) => g.playerIds.includes(id)) as { playback: string };
  // 5e. A plain "play music here" (voice "play music in the Sport Court", the Rooms view's start button) through
  //     the relay: never a silent nothing, and never through Spotify Connect.
  reset();
  forgetSonosCache(H);
  forgetMusicCache(H);
  forgetLastPlaylist(H);
  spot.listed = new Set();
  spot.plays.length = 0;
  const plainPlay = { kind: "play" as const, playlistId: null, deviceId: null };
  // An idle room: the household's playlist, on the speaker itself, said by name.
  relayPolled = relayPoll(H, 1, relayRoomList, [], { waitMs: 2_000 });
  let plain = playIn(links(), [SPORT], plainPlay);
  let sent = await relayPolled;
  assert.equal(sent.length, 1);
  assert.ok(sent[0].command.kind === "play" && sent[0].command.rooms.join() === SPORT, JSON.stringify(sent));
  relayPolled = relayPoll(H, 1, relayRoomList, [{ id: sent[0].id, ok: true }], { waitMs: 20 });
  played = await plain;
  assert.ok(played.ok && played.how === "relay" && played.playing === "Dinner", JSON.stringify(played));
  await relayPolled;
  // A paused room picks its own music back up.
  groupOfRoom5e(SPORT).playback = "PLAYBACK_STATE_PAUSED";
  forgetSonosCache(H);
  relayPolled = relayPoll(H, 1, relayRoomList, [], { waitMs: 2_000 });
  plain = playIn(links(), [SPORT], plainPlay);
  sent = await relayPolled;
  assert.deepEqual(sent[0].command, { kind: "resume", room: SPORT });
  relayPolled = relayPoll(H, 1, relayRoomList, [{ id: sent[0].id, ok: true }], { waitMs: 20 });
  played = await plain;
  assert.ok(played.ok && played.how === "relay" && !played.playing, JSON.stringify(played));
  await relayPolled;
  // Paused on nothing the speaker can play (it refuses): the household's music instead.
  relayPolled = relayPoll(H, 1, relayRoomList, [], { waitMs: 2_000 });
  plain = playIn(links(), [SPORT], plainPlay);
  sent = await relayPolled;
  assert.equal(sent[0].command.kind, "resume");
  relayPolled = relayPoll(H, 1, relayRoomList, [{ id: sent[0].id, ok: false, problem: "failed" }], { waitMs: 2_000 });
  sent = await relayPolled;
  assert.equal(sent[0]?.command.kind, "play", "then the playlist");
  relayPolled = relayPoll(H, 1, relayRoomList, [{ id: sent[0].id, ok: true }], { waitMs: 20 });
  played = await plain;
  assert.ok(played.ok && played.playing === "Dinner", JSON.stringify(played));
  await relayPolled;
  assert.equal(spot.plays.length, 0, "Spotify Connect wasn't used");
  // The household's Spotify is playing on a phone: a plain "play music here" doesn't cut it off.
  groupOfRoom5e(SPORT).playback = "PLAYBACK_STATE_IDLE";
  forgetSonosCache(H);
  forgetMusicCache(H);
  spot.active = { id: "phone", name: "Adam's iPhone", playing: true };
  relayPolled = relayPoll(H, 1, relayRoomList, [], { waitMs: 50 });
  played = await playIn(links(), [SPORT], plainPlay);
  assert.ok(!played.ok && played.problem === "playing_elsewhere" && /iPhone/.test(played.reply), JSON.stringify(played));
  assert.deepEqual(await relayPolled, [], "nothing sent to the speaker");
  spot.active = null;
  forgetMusicCache(H);
  // No household playlists to fall back on: it says so instead of claiming it played.
  groupOfRoom5e(SPORT).playback = "PLAYBACK_STATE_IDLE";
  forgetSonosCache(H);
  forgetMusicCache(H);
  spot.noPlaylists = true;
  relayPolled = relayPoll(H, 1, relayRoomList, [], { waitMs: 50 });
  played = await playIn(links(), [SPORT], plainPlay);
  assert.ok(!played.ok && played.problem === "nothing_to_play" && /Nothing is queued/.test(played.reply), JSON.stringify(played));
  assert.deepEqual(await relayPolled, []);
  spot.noPlaylists = false;
  forgetMusicCache(H);
  resetRelays();

  // 6. Latency: the checks, Sonos's groups and Spotify's devices are looked up together, not one after another.
  reset();
  spot.listed = new Set(["Sport Court"]);
  await playIn(links(), [SPORT], track("clean1")); // warm the token and the play body
  forgetSonosCache(H);
  forgetMusicCache(H);
  fakeState.delayMs = 60;
  spot.delayMs = 60;
  const t0 = Date.now();
  played = await playIn(links(), [SPORT], track("clean1"));
  const ms = Date.now() - t0;
  fakeState.delayMs = 0;
  spot.delayMs = 0;
  assert.ok(played.ok);
  // In turn it was: check (60) → groups (60+) → devices (60) → play (60) ≈ 240+ ms. Together: ≈ 60–120 + play.
  assert.ok(ms < 230, `a play in a ready room took ${ms} ms`);
  console.log(`play in a ready room: ${ms} ms with 60 ms per Sonos/Spotify round trip`);

  // 7. Remembered ids survive a restart through the store (the database in production).
  const saved: Array<{ id: string; name: string }> = [];
  storeSpotifySpeakersIn({
    async load() { return [{ id: "sp-old-sport", name: "Sport Court", type: "Speaker" }, { id: "sp-sport", name: "Sport Court", type: "Speaker" }]; },
    async save(_h, speakers) { saved.push(...speakers); },
  });
  forgetRoomSpeakers(H);
  assert.equal((await rememberedSpeakerFor(H, "Sport Court"))?.id, "sp-sport", "loaded after a restart; the newest id wins");
  rememberSpotifySpeakers(H, [{ id: "sp-kitchen", name: "Kitchen", type: "Speaker" }]);
  rememberSpotifySpeakers(H, [{ id: "sp-kitchen", name: "Kitchen", type: "Speaker" }]);
  await new Promise(done => setTimeout(done, 5));
  assert.deepEqual(saved, [{ id: "sp-kitchen", name: "Kitchen", type: "Speaker" }], "saved once, only when new");
  storeSpotifySpeakersIn(null);
} finally {
  globalThis.fetch = original;
  await fake.close();
}

console.log("sonos-ready tests passed");
