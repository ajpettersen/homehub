// The gym screen's lock and its music rooms (lib/gymScreen.ts,
// lib/gymMusic.ts, controlPlaybackIn in lib/musicControl.ts): the PIN rules
// without a database, the "only these rooms" rules on their own, then the
// controls against the fake Sonos with a stubbed Spotify.
import assert from "node:assert/strict";
import {
  GYM_PIN_LOCK_MS,
  GYM_UNLOCK_MS,
  forgetGymLocks,
  forgetGymScreen,
  gymLockState,
  gymPinLocked,
  gymPinProblem,
  lockGymScreen,
  touchGymUnlock,
  unlockGymScreen,
  type GymSettings,
} from "../src/lib/gymScreen";
import { checkExitPin, clearExitPinMisses, exitPinLocked } from "../src/lib/kioskExitPin";
import { hashPassword } from "../src/lib/passwords";
import { HERE_ID, gymMusicView, parseGymMusicAction, placeLabel } from "../src/lib/gymMusic";
import { workoutClock, workoutScreenOrder } from "../src/lib/gymWorkouts";
import { controlPlaybackIn, pickPlaceSourceWhy, placeNow, type PlaceControlTrace, type PlaybackPlace } from "../src/lib/musicControl";
import { forgetPlaybackHolds } from "../src/lib/playbackHold";
import { forgetMusicCache } from "../src/lib/kioskMusic";
import { gymWeatherView } from "../src/lib/gymWeather";
import { forgetSonosCache } from "../src/lib/kioskSonos";
import type { SonosTokenStore } from "../src/lib/sonosClient";
import type { SpotifyTokenStore } from "../src/lib/spotifyClient";
import { forgetRelayGroups } from "../src/lib/sonosRelayNowPlaying";
import { FAKE_CLIENT_ID, FAKE_CLIENT_SECRET, FAKE_HOUSEHOLD, createFakeSonosState, fakePlay, startFakeSonos } from "./fake-sonos.mjs";

let failures = 0;
async function test(name: string, fn: () => unknown | Promise<unknown>) {
  try {
    await fn();
    console.log(`ok - ${name}`);
  } catch (error) {
    failures += 1;
    console.error(`not ok - ${name}`);
    console.error(error);
  }
}

// ── the PIN ───────────────────────────────────────────────────────────────────
const SCREEN = "GymScreenAAAAAAAAAAAAAAA";
const OTHER = "GymScreenBBBBBBBBBBBBBBB";
const pinHash = await hashPassword("2468");
const withPin: GymSettings = { pinHash, place: null };
const read = (settings: GymSettings | null) => async () => settings;

await test("a PIN is exactly 4 digits", () => {
  assert.equal(gymPinProblem("2468"), null);
  for (const bad of ["123", "12345", "12a4", " 1234", 1234, null, undefined]) assert.ok(gymPinProblem(bad), String(bad));
});

await test("no PIN: unlocked, nothing to type", async () => {
  forgetGymLocks();
  assert.deepEqual(gymLockState(SCREEN, null), { pinSet: false, locked: false, remainingMs: null });
  assert.deepEqual(gymLockState(SCREEN, { pinHash: null, place: null }), { pinSet: false, locked: false, remainingMs: null });
  assert.equal(await unlockGymScreen(SCREEN, 1, "0000", read(null)), "not_set");
  // A screen with no PIN never builds up misses.
  for (let i = 0; i < 6; i += 1) await unlockGymScreen(SCREEN, 1, "0000", read(null));
  assert.equal(gymPinLocked(SCREEN), false);
});

await test("with a PIN it starts locked; the right PIN unlocks it for 10 minutes after the last touch", async () => {
  forgetGymLocks();
  let clock = 1_000_000;
  const now = () => clock;
  assert.equal(gymLockState(SCREEN, withPin, clock).locked, true);
  assert.equal(await unlockGymScreen(SCREEN, 1, "2468", read(withPin), now), "ok");
  assert.deepEqual(gymLockState(SCREEN, withPin, clock), { pinSet: true, locked: false, remainingMs: GYM_UNLOCK_MS });
  // Reading the state (a poll) never keeps it open.
  clock += GYM_UNLOCK_MS - 1;
  assert.equal(gymLockState(SCREEN, withPin, clock).locked, false);
  // A touch does.
  assert.equal(touchGymUnlock(SCREEN, withPin, clock).remainingMs, GYM_UNLOCK_MS);
  clock += GYM_UNLOCK_MS - 1;
  assert.equal(gymLockState(SCREEN, withPin, clock).locked, false);
  clock += 2;
  assert.equal(gymLockState(SCREEN, withPin, clock).locked, true, "10 minutes untouched: locked");
  // A touch on a locked screen never opens it.
  assert.equal(touchGymUnlock(SCREEN, withPin, clock).locked, true);
  // Another screen is its own lock.
  assert.equal(gymLockState(OTHER, withPin, clock).locked, true);
});

await test("Lock locks at once; a new or cleared PIN ends an unlock", async () => {
  forgetGymLocks();
  assert.equal(await unlockGymScreen(SCREEN, 1, "2468", read(withPin)), "ok");
  lockGymScreen(SCREEN);
  assert.equal(gymLockState(SCREEN, withPin).locked, true);
  assert.equal(await unlockGymScreen(SCREEN, 1, "2468", read(withPin)), "ok");
  const changed: GymSettings = { pinHash: await hashPassword("1357"), place: null };
  assert.equal(gymLockState(SCREEN, changed).locked, true, "the unlock was for the old PIN");
  assert.equal(await unlockGymScreen(SCREEN, 1, "2468", read(withPin)), "ok");
  forgetGymScreen(SCREEN);
  assert.equal(gymLockState(SCREEN, withPin).locked, true);
});

await test("5 wrong PINs lock it for 15 minutes, even the right one", async () => {
  forgetGymLocks();
  let clock = 5_000_000;
  const now = () => clock;
  for (let i = 0; i < 4; i += 1) assert.equal(await unlockGymScreen(SCREEN, 1, "0000", read(withPin), now), "wrong");
  assert.equal(await unlockGymScreen(SCREEN, 1, "1111", read(withPin), now), "locked");
  assert.equal(await unlockGymScreen(SCREEN, 1, "2468", read(withPin), now), "locked");
  assert.equal(gymLockState(SCREEN, withPin, clock).locked, true);
  clock += GYM_PIN_LOCK_MS + 1;
  assert.equal(await unlockGymScreen(SCREEN, 1, "2468", read(withPin), now), "ok");
  // The right PIN clears the count.
  for (let i = 0; i < 4; i += 1) assert.equal(await unlockGymScreen(SCREEN, 1, "0000", read(withPin), now), "wrong");
  assert.equal(gymPinLocked(SCREEN, clock), false);
});

await test("a burst of tries at once can't get past the lock (each counts before the check)", async () => {
  forgetGymLocks();
  let reads = 0;
  const slow = async () => { reads += 1; await new Promise(resolve => setTimeout(resolve, 20)); return withPin; };
  const results = await Promise.all(Array.from({ length: 12 }, (_, i) => unlockGymScreen(SCREEN, 1, String(1000 + i), slow)));
  assert.ok(reads <= 5, `only 5 tries reached the check (${reads})`);
  assert.equal(results.filter(result => result === "locked").length >= 7, true);
  assert.equal(await unlockGymScreen(SCREEN, 1, "2468", read(withPin)), "locked");
});

await test("the gym PIN's misses never touch the exit PIN's lock, nor the other way round", async () => {
  forgetGymLocks();
  clearExitPinMisses(1);
  for (let i = 0; i < 5; i += 1) await unlockGymScreen(SCREEN, 1, "0000", read(withPin));
  assert.equal(gymPinLocked(SCREEN), true);
  assert.equal(exitPinLocked(1), false, "the kitchen's Exit / Give stars / thermostat PIN still works");
  assert.equal(await checkExitPin(1, "9999", async () => pinHash), "wrong");
  forgetGymLocks();
  for (let i = 0; i < 5; i += 1) await checkExitPin(1, "9999", async () => pinHash);
  assert.equal(exitPinLocked(1), true);
  assert.equal(gymPinLocked(SCREEN), false);
  assert.equal(await unlockGymScreen(SCREEN, 1, "2468", read(withPin)), "ok");
  clearExitPinMisses(1);
  // Nor does the exit PIN unlock the gym screen.
  forgetGymLocks();
  const exitHash = await hashPassword("8642");
  assert.equal(await checkExitPin(1, "8642", async () => exitHash), "ok");
  assert.equal(await unlockGymScreen(SCREEN, 1, "8642", read(withPin)), "wrong");
});

// ── today's workouts, as Harper dated them ────────────────────────────────────
await test("workouts: by Harper's time of day, then those without one as added", () => {
  const at = (minutes: number) => new Date(Date.UTC(2026, 11, 23, 6, minutes));
  const rows = [
    { id: 5, createdAt: at(1), scheduledTime: null },
    { id: 3, createdAt: at(2), scheduledTime: "17:30" },
    { id: 9, createdAt: at(0), scheduledTime: "06:15:00" },
    { id: 4, createdAt: at(3), scheduledTime: "not a time" },
    { id: 7, createdAt: at(4), scheduledTime: "06:15" },
  ];
  assert.deepEqual(workoutScreenOrder(rows).map(row => row.id), [9, 7, 3, 5, 4]);
  assert.equal(workoutClock("06:15:00"), "06:15");
  assert.equal(workoutClock("24:00"), null);
  assert.equal(workoutClock(null), null);
});

// ── the music: only these rooms ───────────────────────────────────────────────
const rooms = [
  { id: "S", name: "Sport Court", groupId: "gS" }, { id: "S2", name: "Sport Court 2", groupId: "gS2" },
  { id: "K", name: "Kitchen", groupId: "gK" }, { id: "B", name: "Basement", groupId: "gB" },
];
const group = (id: string, roomIds: string[], playback: "playing" | "paused" | "idle", title: string | null = "Song") => ({
  id, name: id, coordinatorId: roomIds[0], roomIds, playback, volume: 30, playModes: null,
  nowPlaying: title ? { title, subtitle: "Artist", imageUrl: null, source: null } : null,
});
const speaker = (name: string, id = `sp-${name}`) => ({ id, name, type: "Speaker", isActive: true, volumePercent: 40, supportsVolume: true });
const now = (isPlaying: boolean, on: string | null, title = "Spotify song") => ({
  title, subtitle: "Spotify artist", imageUrl: "https://i.scdn.co/image/x", isPlaying, progressMs: 0, durationMs: 1, canSkip: true, speaker: on ? speaker(on) : null,
});
const SPORT: PlaybackPlace = { roomIds: ["S"], roomNames: ["Sport Court"] };
/** AJ's sport court: two Sonos rooms, played together. */
const BOTH: PlaybackPlace = { roomIds: ["S", "S2"], roomNames: ["Sport Court", "Sport Court 2"] };

await test("the place's name, as the kitchen names rooms played together", () => {
  assert.equal(placeLabel(["Sport Court"]), "Sport Court");
  assert.equal(placeLabel(["Sport Court", "Sport Court 2"]), "Sport Court and Sport Court 2");
  assert.equal(placeLabel(["Sport Court", "Sport Court 2", "Gym"]), "Sport Court + 2 more");
});

await test("the Sport Court's group playing: controls go there", () => {
  const sonos = { rooms, groups: [group("gS", ["S"], "playing"), group("gK", ["K"], "playing")] as never };
  assert.deepEqual(pickPlaceSourceWhy({ kind: "pause" }, null, sonos, SPORT).source, { via: "sonos", roomId: "S", groupId: "gS" });
  assert.deepEqual(pickPlaceSourceWhy({ kind: "next" }, null, sonos, SPORT).source, { via: "sonos", roomId: "S", groupId: "gS" });
});

await test("two rooms grouped: controls reach their group, whichever room leads it", () => {
  const sonos = { rooms, groups: [group("gS2", ["S2", "S"], "playing"), group("gK", ["K"], "playing")] as never };
  assert.deepEqual(pickPlaceSourceWhy({ kind: "pause" }, null, sonos, BOTH).source, { via: "sonos", roomId: "S2", groupId: "gS2" });
  assert.deepEqual(pickPlaceSourceWhy({ kind: "volume", percent: 20 }, null, sonos, BOTH).source, { via: "sonos", roomId: "S2", groupId: "gS2" });
  // Not grouped yet: the group with music on it, whichever of the two rooms that is.
  const apart = { rooms, groups: [group("gS", ["S"], "idle", null), group("gS2", ["S2"], "paused", "Gym song")] as never };
  assert.deepEqual(pickPlaceSourceWhy({ kind: "play" }, null, apart, BOTH).source, { via: "sonos", roomId: "S2", groupId: "gS2" });
  // Both idle: volume sets the first room's group; nothing else has anything to reach.
  const idle = { rooms, groups: [group("gS", ["S"], "idle", null), group("gS2", ["S2"], "idle", null)] as never };
  assert.deepEqual(pickPlaceSourceWhy({ kind: "volume", percent: 20 }, null, idle, BOTH).source, { via: "sonos", roomId: "S", groupId: "gS" });
  assert.equal(pickPlaceSourceWhy({ kind: "next" }, null, idle, BOTH).source, null);
  // One of the two grouped under the kitchen with the kitchen's music on: that is the group it's in.
  const underKitchen = { rooms, groups: [group("gK", ["K", "S2"], "playing", "Kitchen song"), group("gS", ["S"], "idle", null)] as never };
  assert.deepEqual(placeNow(BOTH, null, underKitchen).group?.id, "gK");
});

await test("music only in the kitchen: nothing for the gym to pause, skip or play", () => {
  const sonos = { rooms, groups: [group("gS", ["S"], "idle", null), group("gS2", ["S2"], "idle", null), group("gK", ["K"], "playing")] as never };
  const spotify = { nowPlaying: now(true, "Kitchen") as never, speakers: [] };
  for (const place of [SPORT, BOTH]) {
    for (const kind of ["pause", "next", "previous", "play"] as const) {
      assert.deepEqual(pickPlaceSourceWhy({ kind }, spotify, sonos, place), { source: null, onDevice: null, why: "nothing_here" }, kind);
    }
    // A phone playing somewhere: not the gym's either.
    assert.equal(pickPlaceSourceWhy({ kind: "pause" }, { nowPlaying: now(true, "AJ's phone") as never, speakers: [] }, sonos, place).source, null);
    // Volume still sets the gym room's own level, never the kitchen's.
    assert.deepEqual(pickPlaceSourceWhy({ kind: "volume", percent: 20 }, spotify, sonos, place).source, { via: "sonos", roomId: "S", groupId: "gS" });
  }
});

await test("Spotify on the Sport Court (no Sonos session): sent to that speaker only", () => {
  const pick = pickPlaceSourceWhy({ kind: "pause" }, { nowPlaying: now(true, "Sport Court") as never, speakers: [] }, { rooms, groups: [group("gS", ["S"], "idle", null)] as never }, SPORT);
  assert.deepEqual(pick, { source: { via: "spotify" }, onDevice: "sp-Sport Court", why: "spotify_on_room" });
  // The second room of the two counts as here too.
  const second = pickPlaceSourceWhy({ kind: "next" }, { nowPlaying: now(true, "Sport Court 2") as never, speakers: [] },
    { rooms, groups: [group("gS", ["S"], "idle", null), group("gS2", ["S2"], "idle", null)] as never }, BOTH);
  assert.deepEqual(second, { source: { via: "spotify" }, onDevice: "sp-Sport Court 2", why: "spotify_on_room" });
});

await test("Spotify leading a group the Sport Court is in counts as here; a kitchen group without it doesn't", () => {
  const sonos = { rooms, groups: [group("gK", ["K", "S"], "idle", null), group("gB", ["B"], "idle", null)] as never };
  assert.equal(pickPlaceSourceWhy({ kind: "next" }, { nowPlaying: now(true, "Kitchen + 1") as never, speakers: [] }, sonos, SPORT).why, "spotify_on_room");
  const apart = { rooms, groups: [group("gK", ["K", "B"], "idle", null), group("gS", ["S"], "idle", null)] as never };
  assert.equal(pickPlaceSourceWhy({ kind: "next" }, { nowPlaying: now(true, "Kitchen + 1") as never, speakers: [] }, apart, SPORT).source, null);
  // Sonos not answering: Spotify's speaker by a saved room name.
  assert.equal(pickPlaceSourceWhy({ kind: "pause" }, { nowPlaying: now(true, "Sport Court 2") as never, speakers: [] }, null, BOTH).why, "spotify_on_room");
  assert.equal(pickPlaceSourceWhy({ kind: "pause" }, { nowPlaying: now(true, "Kitchen") as never, speakers: [] }, null, BOTH).source, null);
});

await test("the screen sees only its own rooms' music, as one speaker named for them", () => {
  const busyKitchen = { rooms, groups: [group("gS", ["S"], "idle", null), group("gK", ["K"], "playing", "Kitchen song")] as never };
  assert.deepEqual(gymMusicView(SPORT, { nowPlaying: now(true, "Kitchen") as never, speakers: [] }, busyKitchen), { name: "Sport Court", nowPlaying: null, speakers: [] });
  const sport = { rooms, groups: [group("gS", ["S"], "paused", "Gym song")] as never };
  const paused = gymMusicView(SPORT, null, sport);
  assert.equal(paused.nowPlaying?.title, "Gym song");
  assert.equal(paused.nowPlaying?.isPlaying, false);
  assert.equal(paused.nowPlaying?.canSkip, true);
  // The place is the only speaker, under a made-up id: never a Sonos player or Spotify device id.
  assert.deepEqual(paused.speakers, [{ id: HERE_ID, name: "Sport Court", type: "Speaker", isActive: true, volumePercent: 30, supportsVolume: true }]);
  assert.deepEqual(paused.nowPlaying?.speaker, paused.speakers[0]);
  // A paused group with nothing on it isn't shown.
  assert.equal(gymMusicView(SPORT, null, { rooms, groups: [group("gS", ["S"], "paused", null)] as never }).nowPlaying, null);
  // Spotify's session on the gym: its title and cover, the group's playing/paused, volume and shuffle/repeat.
  const modes = { shuffle: true, repeat: "all" as const };
  const view = gymMusicView(SPORT, { nowPlaying: { ...now(true, "Sport Court"), playModes: { shuffle: false, repeat: "off" } } as never, speakers: [] },
    { rooms, groups: [{ ...group("gS", ["S"], "paused"), playModes: modes }] as never });
  assert.equal(view.nowPlaying?.title, "Spotify song");
  assert.equal(view.nowPlaying?.isPlaying, false);
  assert.deepEqual(view.nowPlaying?.playModes, modes);
  assert.equal(view.nowPlaying?.speaker?.id, HERE_ID);
  assert.equal(view.nowPlaying?.speaker?.volumePercent, 30);
  // The Sport Court grouped under the kitchen: what the group plays is what plays here.
  const grouped = gymMusicView(SPORT, { nowPlaying: now(true, "Kitchen + 1") as never, speakers: [] }, { rooms, groups: [group("gK", ["K", "S"], "playing")] as never });
  assert.equal(grouped.nowPlaying?.title, "Spotify song");
  assert.equal(grouped.nowPlaying?.speaker?.name, "Sport Court", "named for the place, never the group leader");
  // A room that's gone from Sonos keeps the saved name.
  assert.equal(gymMusicView({ roomIds: ["X"], roomNames: ["Old gym"] }, null, { rooms, groups: [] }).name, "Old gym");
});

await test("two rooms: one name, the group's music and volume", () => {
  const together = { rooms, groups: [{ ...group("gS", ["S", "S2"], "playing", "Gym song"), volume: 44 }, group("gK", ["K"], "playing", "Kitchen song")] as never };
  const view = gymMusicView(BOTH, null, together);
  assert.equal(view.name, "Sport Court and Sport Court 2");
  assert.equal(view.nowPlaying?.title, "Gym song");
  assert.equal(view.speakers[0]?.name, "Sport Court and Sport Court 2");
  assert.equal(view.speakers[0]?.volumePercent, 44);
  // Spotify leading the two ("Sport Court + 1"): Spotify's richer view.
  const spotify = gymMusicView(BOTH, { nowPlaying: now(true, "Sport Court + 1") as never, speakers: [] }, together);
  assert.equal(spotify.nowPlaying?.title, "Spotify song");
  // Sonos's names now, else the saved ones.
  const renamed = { rooms: rooms.map(room => (room.id === "S2" ? { ...room, name: "Court 2" } : room)), groups: [] };
  assert.equal(gymMusicView(BOTH, null, renamed).name, "Sport Court and Court 2");
  assert.equal(gymMusicView(BOTH, null, null).name, "Sport Court and Sport Court 2");
  // Two of the rooms playing apart (one from the Sonos app): the playing one is what's shown and controlled.
  const apart = { rooms, groups: [group("gS", ["S"], "paused", "Old song"), group("gS2", ["S2"], "playing", "Radio")] as never };
  assert.equal(gymMusicView(BOTH, null, apart).nowPlaying?.title, "Radio");
  assert.deepEqual(pickPlaceSourceWhy({ kind: "pause" }, null, apart, BOTH).source, { via: "sonos", roomId: "S2", groupId: "gS2" });
});

await test("a gym command never carries a room, speaker or device from the request", () => {
  const sneaky = { roomIds: ["K"], deviceId: "sp-Kitchen", device: "x", playlistId: "37i9dQZF1DX0XUsuxWHRQd", percent: 30, type: "track", id: "4uLU6hMCjMI75M1A2tKUQC" };
  const play = parseGymMusicAction("play", sneaky);
  assert.ok(play && play.kind === "play" && play.command.kind === "play");
  assert.equal(play.command.deviceId, null);
  assert.equal("roomIds" in play.command, false);
  const item = parseGymMusicAction("play-item", sneaky);
  assert.ok(item && item.kind === "play" && item.command.kind === "play_item");
  assert.equal(item.command.deviceId, null);
  assert.deepEqual(parseGymMusicAction("volume", sneaky), { kind: "control", control: { kind: "volume", percent: 30 } });
  assert.deepEqual(parseGymMusicAction("play", { roomIds: ["K"] }), { kind: "control", control: { kind: "play" } });
  assert.deepEqual(parseGymMusicAction("pause", sneaky), { kind: "control", control: { kind: "pause" } });
  // Shuffle and repeat: playback state for what plays here (the kitchen's buttons), checked like its.
  assert.deepEqual(parseGymMusicAction("shuffle", { ...sneaky, on: true }), { kind: "control", control: { kind: "shuffle", on: true } });
  assert.deepEqual(parseGymMusicAction("repeat", { ...sneaky, mode: "one" }), { kind: "control", control: { kind: "repeat", mode: "one" } });
  assert.equal(parseGymMusicAction("shuffle", sneaky), null);
  assert.equal(parseGymMusicAction("repeat", { mode: "forever" }), null);
  // Nothing that moves, groups or changes the account.
  for (const action of ["transfer", "move", "everywhere", "add-room", "favorite", "follow", "save"]) assert.equal(parseGymMusicAction(action, sneaky), null, action);
});

// ── against the fake Sonos ─────────────────────────────────────────────────────
const SPORT_ID = "RINCON_SPORT01400";
const SPORT2_ID = "RINCON_SPORT201400";
const KITCHEN_ID = "RINCON_KITCHEN01400";
const fakeState = createFakeSonosState([[SPORT_ID, "Sport Court"], [SPORT2_ID, "Sport Court 2"], [KITCHEN_ID, "Kitchen"]]);
const fake = await startFakeSonos({ state: fakeState });
process.env.SONOS_LOGIN_URL = fake.loginUrl;
process.env.SONOS_API_URL = fake.apiUrl;
const sonosStore: SonosTokenStore = {
  async load() { return { refreshToken: "rt-1", sonosHouseholdId: FAKE_HOUSEHOLD, needsReconnect: false }; },
  async saveRefreshToken() {},
  async markNeedsReconnect() {},
};
const sonos = { config: { clientId: FAKE_CLIENT_ID, clientSecret: FAKE_CLIENT_SECRET, redirectUri: "https://home.test/api/sonos/callback" }, store: sonosStore };
const spotifyStore: SpotifyTokenStore = {
  async load() { return { refreshToken: "s-rt", needsReconnect: false, spotifyUserId: "me" }; },
  async saveRefreshToken() {},
  async markNeedsReconnect() {},
};
const spotify = { config: { clientId: "s", clientSecret: "s", redirectUri: "https://x" }, store: spotifyStore };

let player: unknown = null;
const spotifyCalls: string[] = [];
const original = globalThis.fetch;
globalThis.fetch = (async (input: URL | string, init?: RequestInit) => {
  const url = String(input);
  if (url.startsWith("https://accounts.spotify.com/")) return Response.json({ access_token: "sat", expires_in: 3600 });
  if (!url.startsWith("https://api.spotify.com/")) return original(input, init);
  const parsed = new URL(url);
  const path = parsed.pathname.replace(/^\/v1/, "");
  spotifyCalls.push(`${init?.method ?? "GET"} ${path}${parsed.search}`);
  if (path === "/me/player") return player ? Response.json(player) : new Response(null, { status: 204 });
  if (path === "/me/player/devices") return Response.json({ devices: [] });
  return new Response(null, { status: 204 });
}) as typeof fetch;

const fresh = () => { forgetMusicCache(1); forgetSonosCache(1); forgetPlaybackHolds(); forgetRelayGroups(1); spotifyCalls.length = 0; };
const groupOf = (id: string) => [...fakeState.groups.values()].find((g: { playerIds: string[] }) => g.playerIds.includes(id)) as { playback: string; volume: number };
const SPORT_PLACE: PlaybackPlace = { roomIds: [SPORT_ID], roomNames: ["Sport Court"] };
const BOTH_PLACE: PlaybackPlace = { roomIds: [SPORT_ID, SPORT2_ID], roomNames: ["Sport Court", "Sport Court 2"] };
const deps = { spotify, sonos };

try {
  await test("music in the kitchen only: the gym's Pause leaves it playing, Next is refused", async () => {
    fresh();
    fakePlay(fakeState, [KITCHEN_ID], "Kitchen song");
    const trace: PlaceControlTrace = {};
    assert.equal(await controlPlaybackIn(1, SPORT_PLACE, { kind: "pause" }, deps, trace), null);
    assert.equal(trace.outcome, "already_paused");
    assert.equal(groupOf(KITCHEN_ID).playback, "PLAYBACK_STATE_PLAYING");
    fresh();
    const next: PlaceControlTrace = {};
    assert.equal(await controlPlaybackIn(1, SPORT_PLACE, { kind: "next" }, deps, next), null);
    assert.equal(next.outcome, "nothing_here");
    assert.equal(spotifyCalls.filter(call => !call.startsWith("GET")).length, 0, "nothing sent to Spotify");
  });

  await test("Spotify playing in the kitchen (Connect): the gym never pauses it", async () => {
    fresh();
    player = { is_playing: true, item: { type: "track", name: "x", artists: [], album: { images: [] }, duration_ms: 1 }, device: { id: "sp-kitchen", name: "Kitchen", type: "Speaker", is_active: true, volume_percent: 30 }, actions: { disallows: {} } };
    const trace: PlaceControlTrace = {};
    assert.equal(await controlPlaybackIn(1, SPORT_PLACE, { kind: "pause" }, deps, trace), null);
    assert.equal(spotifyCalls.some(call => call.startsWith("PUT /me/player/pause")), false);
    player = null;
  });

  await test("music in the Sport Court: Pause and volume reach its group, the kitchen keeps playing", async () => {
    fresh();
    fakePlay(fakeState, [SPORT_ID], "Gym song");
    fakePlay(fakeState, [KITCHEN_ID], "Kitchen song");
    const trace: PlaceControlTrace = {};
    const went = await controlPlaybackIn(1, SPORT_PLACE, { kind: "pause" }, deps, trace);
    assert.equal(went?.via, "sonos");
    assert.equal(groupOf(SPORT_ID).playback, "PLAYBACK_STATE_PAUSED");
    assert.equal(groupOf(KITCHEN_ID).playback, "PLAYBACK_STATE_PLAYING");
    fresh();
    await controlPlaybackIn(1, SPORT_PLACE, { kind: "volume", percent: 12 }, deps);
    assert.equal(groupOf(SPORT_ID).volume, 12);
    assert.notEqual(groupOf(KITCHEN_ID).volume, 12);
  });

  await test("the two sport court rooms grouped: Pause and volume reach their group only", async () => {
    fresh();
    fakePlay(fakeState, [SPORT2_ID, SPORT_ID], "Gym song");
    fakePlay(fakeState, [KITCHEN_ID], "Kitchen song");
    const trace: PlaceControlTrace = {};
    const went = await controlPlaybackIn(1, BOTH_PLACE, { kind: "pause" }, deps, trace);
    assert.equal(went?.via, "sonos");
    assert.equal(groupOf(SPORT_ID).playback, "PLAYBACK_STATE_PAUSED");
    assert.equal(groupOf(SPORT_ID), groupOf(SPORT2_ID), "still one group");
    assert.equal(groupOf(KITCHEN_ID).playback, "PLAYBACK_STATE_PLAYING");
    fresh();
    await controlPlaybackIn(1, BOTH_PLACE, { kind: "volume", percent: 18 }, deps);
    assert.equal(groupOf(SPORT2_ID).volume, 18);
    assert.notEqual(groupOf(KITCHEN_ID).volume, 18);
  });

  await test("Spotify on the second sport court room (Sonos not asked): commands carry that speaker's device id", async () => {
    fresh();
    player = { is_playing: true, item: { type: "track", name: "x", artists: [], album: { images: [] }, duration_ms: 1 }, device: { id: "sp-court2", name: "Sport Court 2", type: "Speaker", is_active: true, volume_percent: 30 }, actions: { disallows: {} } };
    await controlPlaybackIn(1, BOTH_PLACE, { kind: "next" }, { spotify, sonos: null });
    assert.ok(spotifyCalls.includes("POST /me/player/next?device_id=sp-court2"), spotifyCalls.join(", "));
    // Shuffle and repeat too: should Spotify's session move off the gym just before, they change nothing elsewhere.
    fresh();
    await controlPlaybackIn(1, BOTH_PLACE, { kind: "shuffle", on: true }, { spotify, sonos: null });
    assert.ok(spotifyCalls.includes("PUT /me/player/shuffle?state=true&device_id=sp-court2"), spotifyCalls.join(", "));
    fresh();
    await controlPlaybackIn(1, BOTH_PLACE, { kind: "repeat", mode: "one" }, { spotify, sonos: null });
    assert.ok(spotifyCalls.includes("PUT /me/player/repeat?state=track&device_id=sp-court2"), spotifyCalls.join(", "));
    fresh();
    await controlPlaybackIn(1, BOTH_PLACE, { kind: "repeat", mode: "off" }, { spotify, sonos: null });
    assert.ok(spotifyCalls.includes("PUT /me/player/repeat?state=off&device_id=sp-court2"), spotifyCalls.join(", "));
    player = null;
  });
} finally {
  globalThis.fetch = original;
  await fake.close();
}

if (failures) {
  console.error(`${failures} gym screen test(s) failed`);
  process.exit(1);
}
console.log("gym screen tests passed");

// The resting screen's weather (lib/gymWeather.ts): only the five things shown, never the place, hours or days ahead.
{
  const full = {
    temperatureF: 31.6, feelsLikeF: 25, windMph: 9, humidityPct: 70, code: 71, isDay: true, highF: 34.4, lowF: 19.5,
    rainChancePct: 40, sunrise: "2026-12-24T07:48", sunset: "2026-12-24T16:35",
    forecast: [{ date: "2026-12-24", highF: 34, lowF: 19, code: 71, rainChancePct: 40 }],
    hourly: [{ time: "2026-12-24T13:00", tempF: 30, code: 71, rainChancePct: 40 }], utcOffsetSeconds: -21600,
  } as unknown as Parameters<typeof gymWeatherView>[0];
  assert.deepEqual(gymWeatherView(full), { temperatureF: 32, code: 71, isDay: true, highF: 34, lowF: 20 });
  assert.equal(gymWeatherView(null), null);
  assert.equal(gymWeatherView({ ...full!, temperatureF: Number.NaN }), null, "no reading, no weather");
  assert.deepEqual(gymWeatherView({ ...full!, highF: undefined as unknown as number, lowF: Number.NaN }),
    { temperatureF: 32, code: 71, isDay: true, highF: null, lowF: null }, "a missing high or low is left out");
}
console.log("gym weather view tests passed");
