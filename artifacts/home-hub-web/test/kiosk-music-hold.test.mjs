// A Pause or Play the server said worked stays shown for a few seconds
// (src/components/kiosk/musicHold.ts). The bug this guards (AJ, 2026-12-15):
// he pressed Pause, and a poll answer from before it (or a speaker report that
// hadn't caught up) flipped the button back to "playing" a moment later.
import assert from "node:assert/strict";
const { MUSIC_HOLD_MS, heldGroups, heldSpotify, holdPlayback, pausedHereSince, resetMusicHold } = await import("../src/components/kiosk/musicHold.ts");
const { whatsPlaying } = await import("../src/components/kiosk/musicNow.ts");

const song = { title: "Song", subtitle: "Band", imageUrl: null };
const rooms = [{ id: "r1", name: "Sport Court" }, { id: "r2", name: "Kitchen" }];
const playing = [{ id: "g1", roomIds: ["r1"], playback: "playing", nowPlaying: song }, { id: "g2", roomIds: ["r2"], playback: "playing", nowPlaying: song }];
const shown = groups => whatsPlaying({ spotifyNow: null, activeSpeaker: null, rooms, groups, groupName: () => "Sport Court" }).shown;

// Nothing held: answers show as they are.
resetMusicHold();
assert.deepEqual(heldGroups(playing), playing);

// Pause on the Sport Court worked at t=1000. A poll that left before it lands at t=1600 saying "playing".
holdPlayback({ playing: false, roomIds: ["r1"], spotify: false }, 1_000);
const late = heldGroups(playing, 1_600);
assert.equal(late[0].playback, "paused", "the stale answer doesn't flip the button back");
assert.equal(late[1].playback, "playing", "another room playing on its own isn't touched");
assert.equal(shown(heldGroups([playing[0]], 1_600)).isPlaying, false, "the player shows paused");
// An idle group (music moved away or ended) isn't made "paused".
assert.equal(heldGroups([{ ...playing[0], playback: "idle" }], 1_600)[0].playback, "idle");
// The group regrouped meanwhile (new id): held by its rooms, not its id.
assert.equal(heldGroups([{ ...playing[0], id: "g9", roomIds: ["r1", "r2"] }], 1_600)[0].playback, "paused");

// After the hold, the speakers are believed again (a Play from the Sonos app shows).
assert.equal(heldGroups(playing, 1_000 + MUSIC_HOLD_MS)[0].playback, "playing");

// Spotify: held only when the control went to Spotify.
const phone = { isPlaying: true, title: "x" };
assert.equal(heldSpotify(phone, 1_600).isPlaying, true, "the pause went to a Sonos group, not Spotify");
holdPlayback({ playing: false, roomIds: null, spotify: true }, 2_000);
assert.equal(heldSpotify(phone, 2_500).isPlaying, false);
assert.equal(heldSpotify(null, 2_500), null);
assert.equal(heldSpotify(phone, 2_000 + MUSIC_HOLD_MS).isPlaying, true);

// Play is held the same way (a "paused" from before the Play doesn't flip it back).
holdPlayback({ playing: true, roomIds: ["r1"], spotify: false }, 3_000);
assert.equal(heldGroups([{ ...playing[0], playback: "paused" }], 3_400)[0].playback, "playing");

// Nothing automatic presses Play over someone's Pause: voice's "put the music back" asks this first.
resetMusicHold();
assert.equal(pausedHereSince(5_000), false);
holdPlayback({ playing: false, roomIds: ["r1"], spotify: false }, 6_000);
assert.equal(pausedHereSince(5_000), true, "paused after the conversation lowered the music: leave it");
assert.equal(pausedHereSince(7_000), false, "paused before it: voice put it back only for its own pause");
holdPlayback({ playing: true, roomIds: ["r1"], spotify: false }, 8_000);
assert.equal(pausedHereSince(5_000), true, "a later Play doesn't erase that someone paused");

console.log("kiosk music hold tests passed");
