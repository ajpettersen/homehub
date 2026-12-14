// Which tab the wall screen opens after a voice command (src/lib/kioskVoiceTab.ts).
import assert from "node:assert/strict";
import { musicAfter, voiceTab } from "../src/lib/kioskVoiceTab.ts";

assert.equal(voiceTab([{ type: "music.playlist", done: true }]), "music");
assert.equal(voiceTab([{ type: "rooms.move", done: true }]), "music");
assert.equal(voiceTab([{ type: "music.control", command: "pause" }]), "music");
assert.equal(voiceTab([{ type: "timer.start" }]), "home");
assert.equal(voiceTab([{ type: "reminder.add", done: true }]), "home");
assert.equal(voiceTab([{ type: "chore.complete", done: true }]), "kids/chores");
assert.equal(voiceTab([{ type: "read", topic: "meals" }]), "meals");
assert.equal(voiceTab([{ type: "grocery.ask", done: true }]), "kids/grocery");
assert.equal(voiceTab([{ type: "coloring.make", done: true, subject: "a dragon" }]), "kids/coloring");
assert.equal(voiceTab([{ type: "coloring.make", done: false }]), null);
assert.equal(voiceTab([{ type: "read", topic: "chores" }]), "kids/chores");
assert.equal(voiceTab([{ type: "read", topic: "calendar" }]), "calendar");
assert.equal(voiceTab([{ type: "read", topic: "points" }]), "kids/chores");
assert.equal(voiceTab([{ type: "read", topic: "fantasy" }]), "kids/teams");
// Nowhere: chit-chat, the time, refusals, things that didn't work.
assert.equal(voiceTab([{ type: "answer", reply: "Hi!" }]), null);
assert.equal(voiceTab([{ type: "read", topic: "time" }]), null);
assert.equal(voiceTab([{ type: "refused" }]), null);
assert.equal(voiceTab([{ type: "music.playlist", done: false }]), null);
assert.equal(voiceTab([]), null);
// The last one with a tab wins; one that failed doesn't override.
assert.equal(voiceTab([{ type: "timer.start" }, { type: "music.playlist", done: true }]), "music");
assert.equal(voiceTab([{ type: "chore.complete", done: true }, { type: "music.playlist", done: false }]), "kids/chores");

// Whether music is left playing (the wake listener listens harder over it).
assert.equal(musicAfter([{ type: "music.playlist", done: true }]), true);
assert.equal(musicAfter([{ type: "music.more" }]), true);
assert.equal(musicAfter([{ type: "music.control", command: "pause" }]), false);
assert.equal(musicAfter([{ type: "music.control", command: "play" }]), true);
assert.equal(musicAfter([{ type: "music.control", command: "next" }]), null);
assert.equal(musicAfter([{ type: "music.playlist", done: false }]), null);
assert.equal(musicAfter([{ type: "music.playlist" }, { type: "music.control", command: "pause" }]), false);
assert.equal(musicAfter([{ type: "timer.start" }]), null);
console.log("voice tab checks passed");
