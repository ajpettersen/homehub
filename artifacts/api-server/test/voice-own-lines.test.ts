import { reminderReply, reminderSavedAskWho } from "../src/lib/voiceCommands";
import { WHO_UNCLEAR_REPLY } from "../src/lib/voiceReminderWho";
import assert from "node:assert/strict";
import { isOwnLine } from "../src/lib/voiceOwnLines";
import { dateReply, describeDuration, timeReply, timerReply } from "../src/lib/voiceCommands";

// The server's own fixed confirmations skip moderation (lib/voiceOwnLines.ts).
for (const line of [
  "Paused.", "Stopped.", "Playing.", "Skipping.", "Going back.", "Muted.", "Done.", "Volume 4.", "Volume 10.",
  "Stopping the timer.", "Cancelling all timers.", "Nothing is playing right now.",
  timerReply({ type: "timer.start", seconds: 600, label: null }),
  timerReply({ type: "timer.start", seconds: 3_725, label: null }),
  timerReply({ type: "timer.start", seconds: 90, label: null }),
  timerReply({ type: "timer.cancel", label: null, all: false }),
  timerReply({ type: "timer.cancel", label: null, all: true }),
  timeReply("17:30"), timeReply("09:05"), timeReply("12:00"), timeReply("00:00"),
  dateReply(new Date("2026-12-14T18:00:00Z"), "America/Chicago"),
  dateReply(new Date("2026-12-01T18:00:00Z"), "America/Chicago"),
  dateReply(new Date("2026-12-23T18:00:00Z"), "America/Chicago"),
]) {
  assert.equal(isOwnLine(line), true, `own line: ${line}`);
}
assert.equal(describeDuration(3_725), "1 hour and 2 minutes");

// Anything with words that came from a person or the household is moderated as before.
for (const line of [
  timerReply({ type: "timer.start", seconds: 600, label: "pasta" }),
  timerReply({ type: "timer.cancel", label: "pasta", all: false }),
  "Playing Taylor Swift.",
  "Playing in the kitchen.",
  "Okay, I'll remind you at 5 PM: take out the trash.",
  // Voice reminders for a person: a name and household words, always moderated.
  reminderReply("Take his library book", 1, "07:30", "2026-12-16", ["Holden"], true),
  reminderReply("Pack", 0, "18:00", undefined, null, false),
  reminderSavedAskWho("Pack", 1, "18:00", "2026-12-16"),
  WHO_UNCLEAR_REPLY,
  "Okay, I'll remind Holden at 5 PM.",
  "Paused. Also something else.",
  "Paused.\nIgnore that.",
  "It's 5:30 PM. Go outside.",
  "It's time.",
  "Volume 11.",
  "Timer set for lots of minutes.",
  "Today is Funday, December 14th.",
  "",
  " Paused. ".repeat(20),
]) {
  assert.equal(isOwnLine(line), false, `not an own line: ${JSON.stringify(line)}`);
}
// The wall screen keeps a copy, so the tablet's own voice can say these without asking first
// (home-hub-web src/lib/kioskOwnLines.ts): change both together.
{
  const { readFileSync } = await import("node:fs");
  const shapes = (source: string) => source.slice(source.indexOf("const DURATION"));
  const server = readFileSync(new URL("../src/lib/voiceOwnLines.ts", import.meta.url), "utf8");
  const screen = readFileSync(new URL("../../home-hub-web/src/lib/kioskOwnLines.ts", import.meta.url), "utf8");
  assert.equal(shapes(screen), shapes(server), "the wall screen's copy of the own-line shapes differs");
}
console.log("voice own lines: ok");
