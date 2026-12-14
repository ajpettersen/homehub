// Play/Pause on the wall screen (Home's Music tile and the Music tab), over every mix of:
// Sonos only, Spotify on a Sonos room, Spotify on a phone, both; playing, paused, idle;
// rooms grouped or not; with or without a remembered "last place". Checks that the server's
// rule (lib/musicControl.ts) and the screen's (home-hub-web components/kiosk/musicNow.ts)
// agree on what Play controls, that Spotify playing elsewhere is never taken over, and that
// Pause → Play → Pause, with polling in between, comes back to the same music.
import assert from "node:assert/strict";
import { pickPlaybackSourceWhy, type PlaybackControl } from "../src/lib/musicControl";
import { lastSonosPlace, rememberSonosPlace, forgetSonosPlace } from "../src/lib/lastSonosPlace";
import { whatsPlaying } from "../../home-hub-web/src/components/kiosk/musicNow";

type Playback = "playing" | "paused" | "idle";
interface Group { id: string; name: string; coordinatorId: string; roomIds: string[]; playback: Playback; volume: number; playModes: null; nowPlaying: { title: string; subtitle: string; imageUrl: null; source: null } | null }
interface Spotify { isPlaying: boolean; on: "phone" | "Sport Court" | "Kitchen" }
interface World { groups: Group[]; spotify: Spotify | null; last: string[] }

const rooms = [{ id: "S", name: "Sport Court", groupId: "gS" }, { id: "K", name: "Kitchen", groupId: "gK" }];
const song = { title: "Song", subtitle: "", imageUrl: null, source: null };
const group = (id: string, roomIds: string[], playback: Playback, music = true): Group => ({
  id, name: id, coordinatorId: roomIds[0], roomIds, playback, volume: 30, playModes: null, nowPlaying: music && playback !== "idle" ? { ...song } : null,
});
const speakerFor = (on: Spotify["on"]) => ({ id: `sp-${on}`, name: on === "phone" ? "Emily's iPhone" : on, type: on === "phone" ? "Smartphone" : "Speaker", isActive: true, volumePercent: 30, supportsVolume: true });

function spotifyView(world: World) {
  if (!world.spotify) return null;
  return { nowPlaying: { title: "Spotify song", subtitle: "", imageUrl: null, isPlaying: world.spotify.isPlaying, progressMs: 0, durationMs: 1, canSkip: true, speaker: speakerFor(world.spotify.on) }, speakers: [] } as never;
}

function server(world: World, control: PlaybackControl) {
  return pickPlaybackSourceWhy(control, spotifyView(world), { rooms, groups: world.groups } as never, world.last);
}

function screen(world: World) {
  const now = world.spotify ? { isPlaying: world.spotify.isPlaying, title: "Spotify song", subtitle: "", imageUrl: null, speaker: { id: `sp-${world.spotify.on}`, name: speakerFor(world.spotify.on).name } } : null;
  return whatsPlaying({ spotifyNow: now, activeSpeaker: now?.speaker ?? null, rooms, groups: world.groups, groupName: g => g.id, lastRoomIds: world.last });
}

// ── every combination ─────────────────────────────────────────────────────────
const playbacks: Playback[] = ["playing", "paused", "idle"];
const layouts: Array<(a: Playback, b: Playback) => Group[]> = [
  (a, b) => [group("gS", ["S"], a), group("gK", ["K"], b)], // ungrouped
  (a) => [group("gSK", ["S", "K"], a)], // grouped
  (a, b) => [group("gS", ["S"], a, false), group("gK", ["K"], b)], // a paused room with nothing on it
];
const spotifies: Array<Spotify | null> = [null];
for (const on of ["phone", "Sport Court", "Kitchen"] as const) for (const isPlaying of [true, false]) spotifies.push({ on, isPlaying });
const lasts = [[], ["S"], ["K"]];

let checked = 0;
for (const layout of layouts) for (const a of playbacks) for (const b of playbacks) for (const spotify of spotifies) for (const last of lasts) {
  const world: World = { groups: layout(a, b), spotify, last };
  const label = JSON.stringify({ groups: world.groups.map(g => `${g.id}:${g.playback}${g.nowPlaying ? "" : "(empty)"}`), spotify, last });
  const shownBy = screen(world);
  const play = server(world, { kind: "play" });
  const pause = server(world, { kind: "pause" });
  const phonePlaying = spotify?.on === "phone" && spotify.isPlaying;

  // Never take over Spotify playing elsewhere.
  if (phonePlaying) {
    assert.equal(play.source.via, "spotify", label);
    assert.equal(pause.source.via, "spotify", label);
    assert.equal(shownBy.sourceGroup, null, label);
    checked++;
    continue;
  }
  // Something playing on Sonos: Pause goes to a playing group, the same one the screen shows playing.
  const playing = world.groups.filter(g => g.playback === "playing");
  if (playing.length) {
    assert.equal(pause.source.via, "sonos", label);
    assert.ok(playing.some(g => pause.source.via === "sonos" && g.id === pause.source.groupId), label);
    assert.equal(shownBy.sourceGroup?.id, pause.source.via === "sonos" ? pause.source.groupId : null, `screen and server agree on Pause: ${label}`);
    assert.equal(shownBy.shown?.isPlaying, true, `the button offers Pause: ${label}`);
  }
  // Nothing playing: what Play resumes is what the screen shows (paused), the remembered group first.
  if (!playing.length && !(spotify?.isPlaying)) {
    const lastGroup = world.groups.find(g => g.playback !== "idle" && g.roomIds.some(id => last.includes(id)));
    if (lastGroup) assert.equal(play.source.via === "sonos" && play.source.groupId, lastGroup.id, `the last group wins: ${label}`);
    assert.equal(shownBy.sourceGroup?.id ?? null, play.source.via === "sonos" ? play.source.groupId : null, `screen and server agree on Play: ${label}`);
    if (shownBy.shown) assert.equal(shownBy.shown.isPlaying, false, `the button offers Play: ${label}`);
  }
  checked++;
}
assert.ok(checked >= 500, `ran ${checked} combinations`);

// ── Pause → Play → Pause, polling in between ─────────────────────────────────
// A small model of the house: a control changes the group (or Spotify) it went to; polling
// remembers the one group playing, like getSonosState does.
function poll(world: World) {
  const playing = world.groups.filter(g => g.playback === "playing");
  if (playing.length === 1) world.last = playing[0].roomIds;
}
function act(world: World, kind: "play" | "pause") {
  const { source } = server(world, { kind });
  if (source.via === "sonos") {
    const g = world.groups.find(item => item.id === source.groupId)!;
    g.playback = kind === "play" ? "playing" : "paused";
    world.last = g.roomIds;
    // Spotify playing on that room is the same music: it stops and starts with the group.
    const room = rooms.find(item => item.name === world.spotify?.on);
    if (world.spotify && room && g.roomIds.includes(room.id)) world.spotify.isPlaying = kind === "play";
  } else if (world.spotify) {
    world.spotify.isPlaying = kind === "play";
  }
  poll(world);
  return source;
}
function playingNow(world: World): string[] {
  return [...world.groups.filter(g => g.playback === "playing").map(g => g.id), ...(world.spotify?.isPlaying && world.spotify.on === "phone" ? ["spotify:phone"] : [])];
}

const starts: Array<[string, () => World]> = [
  ["Sonos only, one room", () => ({ groups: [group("gS", ["S"], "playing"), group("gK", ["K"], "idle")], spotify: null, last: [] })],
  ["Sonos grouped", () => ({ groups: [group("gSK", ["S", "K"], "playing")], spotify: null, last: [] })],
  ["Spotify on a Sonos room", () => ({ groups: [group("gS", ["S"], "playing"), group("gK", ["K"], "idle")], spotify: { on: "Sport Court", isPlaying: true }, last: [] })],
  ["Spotify on the grouped rooms", () => ({ groups: [group("gSK", ["S", "K"], "playing")], spotify: { on: "Kitchen", isPlaying: true }, last: [] })],
  // The bug: an old, paused Spotify session on a phone while Sonos plays.
  ["Sonos playing, a phone's old session paused", () => ({ groups: [group("gS", ["S"], "playing"), group("gK", ["K"], "idle")], spotify: { on: "phone", isPlaying: false }, last: [] })],
  ["Sonos grouped, a phone's old session paused", () => ({ groups: [group("gSK", ["S", "K"], "playing")], spotify: { on: "phone", isPlaying: false }, last: [] })],
  ["Spotify playing on a phone only", () => ({ groups: [group("gS", ["S"], "idle"), group("gK", ["K"], "paused")], spotify: { on: "phone", isPlaying: true }, last: [] })],
];
for (const [name, make] of starts) {
  const world = make();
  poll(world);
  const before = playingNow(world);
  assert.equal(before.length, 1, name);
  act(world, "pause");
  assert.deepEqual(playingNow(world), [], `${name}: Pause stops it`);
  assert.equal(screen(world).shown?.isPlaying ?? false, false, `${name}: the button offers Play`);
  poll(world);
  act(world, "play");
  assert.deepEqual(playingNow(world), before, `${name}: Play brings back the same music, nothing else`);
  assert.equal(screen(world).shown?.isPlaying, true, `${name}: the button offers Pause`);
  poll(world);
  act(world, "pause");
  assert.deepEqual(playingNow(world), [], `${name}: Pause again stops it`);
}

// Someone starts Spotify on the phone after the Sonos pause: Play still never touches the phone's music.
{
  const world: World = { groups: [group("gS", ["S"], "playing")], spotify: { on: "phone", isPlaying: false }, last: [] };
  poll(world);
  act(world, "pause");
  world.spotify!.isPlaying = true;
  assert.equal(server(world, { kind: "play" }).source.via, "spotify", "phone playing: left alone");
  assert.equal(server(world, { kind: "pause" }).source.via, "spotify", "and Pause controls what's actually playing");
}

// The memory: room ids only, 12 hours, forgotten on disconnect.
rememberSonosPlace(5, ["S", "", "S"], 0);
assert.deepEqual(lastSonosPlace(5, 1000), ["S"]);
assert.deepEqual(lastSonosPlace(5, 13 * 60 * 60_000), []);
rememberSonosPlace(5, ["K"]);
forgetSonosPlace(5);
assert.deepEqual(lastSonosPlace(5), []);

console.log(`play/pause matrix: ${checked} combinations and ${starts.length + 1} sequences passed`);
