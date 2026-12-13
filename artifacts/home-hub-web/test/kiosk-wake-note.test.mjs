// The amber wake dot's note (src/lib/kioskWakeNote.ts).
import assert from "node:assert/strict";
import { timeLeft, wakeNote } from "../src/lib/kioskWakeNote.ts";

const now = 1_000_000;
assert.equal(timeLeft(now + 1, now), "1 second");
assert.equal(timeLeft(now + 40_000, now), "40 seconds");
assert.equal(timeLeft(now + 60_000, now), "1 minute");
assert.equal(timeLeft(now + 61_000, now), "2 minutes");
assert.equal(timeLeft(now - 5, now), "1 second");

// The pause says its real length: 15 minutes normally, 30 on Eager.
assert.equal(wakeNote({ kind: "error", name: "Homie", message: "x", resumesAt: now + 30 * 60_000 }, now),
  "Not listening for “Homie” for 30 minutes: it woke too often. Tap Talk instead.");
assert.equal(wakeNote({ kind: "error", name: "Homie", message: "x", resumesAt: now + 14 * 60_000 + 1 }, now),
  "Not listening for “Homie” for 15 minutes: it woke too often. Tap Talk instead.");
assert.equal(wakeNote({ kind: "error", name: "Homie", message: "The microphone stopped.", retryAt: now + 20_000 }, now),
  "The microphone stopped. Trying again in 20 seconds.");
// A retry that is due (or none planned) just says what's wrong.
assert.equal(wakeNote({ kind: "error", name: "Homie", message: "The microphone stopped.", retryAt: now - 1 }, now), "The microphone stopped.");
assert.equal(wakeNote({ kind: "error", name: "Homie", message: "Tap the screen once so it can listen." }, now), "Tap the screen once so it can listen.");
for (const kind of ["off", "listening", "starting", "quiet", "paused"]) assert.equal(wakeNote({ kind, name: "Homie" }, now), null);
console.log("kiosk wake note tests passed");
