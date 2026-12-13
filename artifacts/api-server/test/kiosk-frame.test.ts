// The wall screen's picture frame rules (src/lib/kioskFrame.ts).
import assert from "node:assert/strict";
import { FRAME_DEFAULT_MINUTES, FRAME_IDLE_CHOICES, SCHEDULE_DEFAULTS, frameForScreen, frameFromRow, parseIdleMinutes, parseSchedule } from "../src/lib/kioskFrame";

// Idle timing: only the listed choices; 0 is never.
for (const choice of FRAME_IDLE_CHOICES) assert.equal(parseIdleMinutes(choice), choice);
for (const bad of [-1, 3, 0.5, 61, 1000, "5", null, undefined, NaN, {}]) assert.equal(parseIdleMinutes(bad), null, String(bad));
assert.ok((FRAME_IDLE_CHOICES as readonly number[]).includes(FRAME_DEFAULT_MINUTES) && FRAME_DEFAULT_MINUTES > 0);

// Schedule: real, different times; at least one day; nothing past Saturday.
assert.deepEqual(parseSchedule({ on: true, days: 127, from: "22:00", until: "06:30" }), { on: true, days: 127, from: "22:00", until: "06:30" });
assert.deepEqual(parseSchedule({ on: false, days: 62, from: "09:00", until: "15:00" }), { on: false, days: 62, from: "09:00", until: "15:00" });
for (const bad of [
  { on: true, days: 127, from: "24:00", until: "06:00" },
  { on: true, days: 127, from: "07:00", until: "07:00" },
  { on: true, days: 127, from: "7:00", until: "08:00" },
  { on: true, days: 0, from: "22:00", until: "06:00" },
  { on: true, days: 128, from: "22:00", until: "06:00" },
  { on: true, days: 1.5, from: "22:00", until: "06:00" },
  { on: "yes", days: 127, from: "22:00", until: "06:00" },
  { days: 127, from: "22:00", until: "06:00" },
  null, "on", 5,
]) assert.equal(parseSchedule(bad), null, JSON.stringify(bad));

// No row (or before migration 0095): never, no photo.
assert.deepEqual(frameFromRow(null), { idleMinutes: 0, schedule: SCHEDULE_DEFAULTS, photoVersion: null });
const at = new Date("2026-12-13T10:00:00Z");
const row = { idleMinutes: 5, scheduleOn: true, days: 62, frameFrom: "09:00", frameUntil: "15:00", photoUpdatedAt: at, hasPhoto: true };
assert.deepEqual(frameFromRow(row), { idleMinutes: 5, schedule: { on: true, days: 62, from: "09:00", until: "15:00" }, photoVersion: String(at.getTime()) });
// Numbers the screen doesn't offer read as off rather than an odd timing.
assert.equal(frameFromRow({ ...row, idleMinutes: 7 }).idleMinutes, 0);
assert.deepEqual(frameFromRow({ ...row, frameFrom: "nope" }).schedule, SCHEDULE_DEFAULTS);
// A removed photo has no version even if the old time lingered.
assert.equal(frameFromRow({ ...row, hasPhoto: false }).photoVersion, null);

// The screen gets the frame only with a photo and something that brings it up.
const off = { on: false, days: 127, from: "22:00", until: "06:00" };
const on = { on: true, days: 62, from: "09:00", until: "15:00" };
assert.equal(frameForScreen({ idleMinutes: 0, schedule: off, photoVersion: "1" }), null);
assert.equal(frameForScreen({ idleMinutes: 10, schedule: on, photoVersion: null }), null);
assert.deepEqual(frameForScreen({ idleMinutes: 10, schedule: off, photoVersion: "1" }), { idleMinutes: 10, schedule: null, photoVersion: "1" });
assert.deepEqual(frameForScreen({ idleMinutes: 0, schedule: on, photoVersion: "1" }), { idleMinutes: 0, schedule: { days: 62, from: "09:00", until: "15:00" }, photoVersion: "1" });
assert.deepEqual(frameForScreen({ idleMinutes: 5, schedule: on, photoVersion: "1" }), { idleMinutes: 5, schedule: { days: 62, from: "09:00", until: "15:00" }, photoVersion: "1" });

console.log("kiosk-frame: ok");
