// What's playing and what Play/Pause controls (src/components/kiosk/musicNow.ts),
// shared by the Music tab and Home's Music tile. The bug this guards: Home's tile
// showed a Sonos group as playing whatever it really did, so after a pause it still
// offered Pause and the next tap paused again.
import assert from "node:assert/strict";
const { whatsPlaying, flipPlayback, musicPlaceName, lastRoomsFor } = await import("../src/components/kiosk/musicNow.ts");

const rooms = [{ id: "r1", name: "Sport Court" }, { id: "r2", name: "Kitchen" }];
const song = { title: "Song", subtitle: "Band", imageUrl: null };
const group = (id, roomIds, playback, nowPlaying = song) => ({ id, roomIds, playback, nowPlaying });
const groupName = g => (g.id === "g1" ? "Sport Court" : "Kitchen");
const run = (groups, spotifyNow = null, activeSpeaker = spotifyNow?.speaker ?? null) => whatsPlaying({ spotifyNow, activeSpeaker, rooms, groups, groupName });

// A Sonos group playing by itself (started through the relay or the Sonos app; Spotify knows nothing).
let groups = [group("g1", ["r1"], "playing"), group("g2", ["r2"], "idle", null)];
let now = run(groups);
assert.equal(now.sourceGroup.id, "g1");
assert.equal(now.shown.isPlaying, true, "playing: the button offers Pause");

// Pause, shown at once: the same group, now paused. The tile keeps showing the song and offers Play.
groups = flipPlayback(groups, "g1", false);
now = run(groups);
assert.equal(now.sourceGroup.id, "g1", "the paused group with music on it is still what Play controls");
assert.equal(now.shown.title, "Song", "the tile doesn't vanish when paused");
assert.equal(now.shown.isPlaying, false, "paused: the button offers Play (was stuck on Pause)");
assert.equal(flipPlayback(groups, "g1", true)[0].playback, "playing", "and Play flips it back");
assert.equal(flipPlayback(groups, null, true)[0].playback, "paused", "no group: nothing changes");

// Spotify playing on a Sonos room: that room's group, Spotify's view, the group's playback.
const onCourt = { isPlaying: true, title: "Spotify song", subtitle: "Artist", imageUrl: null, speaker: { id: "d1", name: "Sport Court" } };
now = run([group("g1", ["r1"], "paused", null)], onCourt);
assert.equal(now.sourceGroup, null, "a group with nothing on it and not playing isn't the source");
now = run([group("g1", ["r1"], "playing")], onCourt);
assert.equal(now.sourceGroup.id, "g1");
assert.equal(now.shown.title, "Spotify song", "Spotify on the group: Spotify's title");
now = run([group("g1", ["r1"], "paused")], { ...onCourt, isPlaying: true });
assert.equal(now.shown.isPlaying, false, "Spotify still says playing, the Sonos group says paused: paused wins");

// Spotify playing on a phone: never the Sonos group, so Pause goes to Spotify (like the server).
const onPhone = { ...onCourt, speaker: { id: "p1", name: "Emily's iPhone" } };
now = run([group("g1", ["r1"], "paused")], onPhone);
assert.equal(now.sourceGroup, null);
assert.equal(now.shown.isPlaying, true);

// A group playing with no title yet still shows, by where it plays.
now = run([group("g1", ["r1"], "playing", null)]);
assert.deepEqual([now.shown.title, now.shown.subtitle, now.shown.isPlaying], ["Playing", "Sport Court", true]);

assert.equal(musicPlaceName("Sport Court + 2"), "sport court");
// A phone's old, paused Spotify session while a Sonos group is paused from here: the group shows, and Play goes to it.
{
  const stale = { isPlaying: false, title: "Old phone song", subtitle: "", imageUrl: null, speaker: { id: "p1", name: "Emily's iPhone" } };
  const paused = [group("g1", ["r1"], "paused"), group("g2", ["r2"], "idle", null)];
  const before = whatsPlaying({ spotifyNow: stale, activeSpeaker: stale.speaker, rooms, groups: paused, groupName });
  assert.equal(before.sourceGroup, null, "without the last place, the phone's session (as before)");
  const after = whatsPlaying({ spotifyNow: stale, activeSpeaker: stale.speaker, rooms, groups: paused, groupName, lastRoomIds: ["r1"] });
  assert.equal(after.sourceGroup.id, "g1", "the group last played here wins over the phone's old session");
  assert.equal(after.shown.title, "Song", "and its song shows, not the phone's");
  assert.equal(after.shown.isPlaying, false);
  const empty = whatsPlaying({ spotifyNow: stale, activeSpeaker: stale.speaker, rooms, groups: [group("g1", ["r1"], "paused", null)], groupName, lastRoomIds: ["r1"] });
  assert.deepEqual([empty.shown.title, empty.shown.subtitle, empty.shown.isPlaying], ["Paused", "Sport Court", false], "no title from Sonos: where it's paused");
}
// The screen keeps its own copy of where Play goes back to: a deploy while paused empties the server's.
{
  const store = new Map();
  globalThis.localStorage = { getItem: key => store.get(key) ?? null, setItem: (key, value) => store.set(key, String(value)), removeItem: key => store.delete(key) };
  assert.deepEqual(lastRoomsFor(undefined, 0), [], "nothing kept yet");
  assert.deepEqual(lastRoomsFor(["r1"], 1000), ["r1"], "the server's answer is used and kept");
  assert.deepEqual(lastRoomsFor([], 2000), ["r1"], "the server forgot (restart): this screen's copy");
  assert.deepEqual(lastRoomsFor(undefined, 13 * 60 * 60_000), [], "kept 12 hours only");
  store.set("homehub.kiosk.lastSonosRooms", "not json");
  assert.deepEqual(lastRoomsFor(undefined, 0), [], "a broken copy is ignored");
  delete globalThis.localStorage;
}
console.log("kiosk music now: ok");
