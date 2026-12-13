// When the wall screen shows its picture frame (src/lib/kioskFrame.ts).
import assert from "node:assert/strict";
import { FRAME_PEEK_MS, describeFrameDays, frameDue, frameScheduledNow } from "../src/lib/kioskFrame.ts";

// 2026-12-14 is a Monday. Local times on the screen's own clock.
const at = (day, time) => new Date(`2026-12-${String(day).padStart(2, "0")}T${time}:00`);
const MIN = 60_000;

// ── The schedule ──
const night = { days: 127, from: "22:00", until: "06:00" };
assert.equal(frameScheduledNow(night, at(14, "21:59")), false);
assert.equal(frameScheduledNow(night, at(14, "22:00")), true);
assert.equal(frameScheduledNow(night, at(15, "03:00")), true);
assert.equal(frameScheduledNow(night, at(15, "05:59")), true);
assert.equal(frameScheduledNow(night, at(15, "06:00")), false);
assert.equal(frameScheduledNow(night, at(15, "12:00")), false);
const day = { days: 127, from: "09:00", until: "15:00" };
assert.equal(frameScheduledNow(day, at(14, "08:59")), false);
assert.equal(frameScheduledNow(day, at(14, "09:00")), true);
assert.equal(frameScheduledNow(day, at(14, "14:59")), true);
assert.equal(frameScheduledNow(day, at(14, "15:00")), false);
// Weekdays only: an overnight span belongs to the day it starts.
const weekdays = { ...night, days: 62 };
assert.equal(frameScheduledNow(weekdays, at(18, "23:00")), true); // Friday night
assert.equal(frameScheduledNow(weekdays, at(19, "02:00")), true); // …into Saturday morning
assert.equal(frameScheduledNow(weekdays, at(19, "23:00")), false); // Saturday night
assert.equal(frameScheduledNow(weekdays, at(21, "02:00")), false); // Sunday night's early hours
assert.equal(frameScheduledNow(weekdays, at(14, "02:00")), false); // Monday 2 am is Sunday's night
assert.equal(frameScheduledNow({ ...day, days: 62 }, at(19, "10:00")), false); // Saturday daytime
// No schedule or broken times: never.
assert.equal(frameScheduledNow(null, at(14, "23:00")), false);
assert.equal(frameScheduledNow({ days: 127, from: "22:00", until: "22:00" }, at(14, "23:00")), false);

// ── frameDue ──
const photo = { photoVersion: "1" };
const clock = (date, extra = {}) => ({ now: date.getTime(), lastTouch: 0, lastBusy: 0, loadedAt: date.getTime() - 60 * MIN, night: false, ...extra });
const noon = at(14, "12:00");

// Idle only: after N minutes without a touch (page load counts as activity).
const idle5 = { ...photo, idleMinutes: 5, schedule: null };
assert.equal(frameDue(idle5, clock(noon, { lastTouch: noon.getTime() - 4 * MIN })), false);
assert.equal(frameDue(idle5, clock(noon, { lastTouch: noon.getTime() - 5 * MIN })), true);
assert.equal(frameDue(idle5, clock(noon, { loadedAt: noon.getTime() - 2 * MIN })), false, "just reloaded");
assert.equal(frameDue(idle5, clock(noon, { lastBusy: noon.getTime() - 1 * MIN })), false, "a timer just ended");
// The night clock's hours belong to the night clock.
assert.equal(frameDue(idle5, clock(at(14, "23:00"), { night: true })), false);
assert.equal(frameDue({ ...idle5, idleMinutes: 0 }, clock(noon)), false);

// Schedule only: on from the start (a reload isn't a touch); a tap gives the dashboard 2 minutes.
const sched = { ...photo, idleMinutes: 0, schedule: night };
const late = at(14, "23:00");
assert.equal(frameDue(sched, clock(late, { night: true, loadedAt: late.getTime() })), true, "reload during frame hours");
assert.equal(frameDue(sched, clock(late, { night: true, lastTouch: late.getTime() - FRAME_PEEK_MS + 1000 })), false, "just tapped");
assert.equal(frameDue(sched, clock(late, { night: true, lastTouch: late.getTime() - FRAME_PEEK_MS })), true, "2 minutes after the tap");
assert.equal(frameDue(sched, clock(noon)), false, "outside its hours");

// Both: the schedule's hours use the 2-minute rule, the rest of the day the idle timing.
const both = { ...photo, idleMinutes: 15, schedule: day };
const ten = at(14, "10:00");
assert.equal(frameDue(both, clock(ten, { lastTouch: ten.getTime() - 3 * MIN })), true, "scheduled: 2 minutes");
const four = at(14, "16:00");
assert.equal(frameDue(both, clock(four, { lastTouch: four.getTime() - 3 * MIN })), false, "outside: idle 15");
assert.equal(frameDue(both, clock(four, { lastTouch: four.getTime() - 15 * MIN })), true);

assert.equal(frameDue(null, clock(noon)), false);

// ── Labels ──
assert.equal(describeFrameDays(127), "Every day");
assert.equal(describeFrameDays(62), "Weekdays");
assert.equal(describeFrameDays(65), "Weekends");
assert.equal(describeFrameDays(2 | 8 | 32), "Mon, Wed, Fri");

console.log("kiosk-frame: ok");
