// When the wall screen shows its framed photo (src/lib/kioskFrame.ts).
import assert from "node:assert/strict";
import { describeFrameDays, frameIsOn } from "../src/lib/kioskFrame.ts";

const frame = (overrides = {}) => ({ enabled: true, days: 127, from: "22:00", until: "06:00", photoVersion: "1", ...overrides });
// 2026-12-14 is a Monday. Local times on the screen's own clock.
const at = (day, time) => new Date(`2026-12-${String(day).padStart(2, "0")}T${time}:00`);

// Overnight, every day.
assert.equal(frameIsOn(frame(), at(14, "21:59")), false);
assert.equal(frameIsOn(frame(), at(14, "22:00")), true);
assert.equal(frameIsOn(frame(), at(15, "03:00")), true);
assert.equal(frameIsOn(frame(), at(15, "05:59")), true);
assert.equal(frameIsOn(frame(), at(15, "06:00")), false);
assert.equal(frameIsOn(frame(), at(15, "12:00")), false);

// Daytime span.
const day = frame({ from: "09:00", until: "15:00" });
assert.equal(frameIsOn(day, at(14, "08:59")), false);
assert.equal(frameIsOn(day, at(14, "09:00")), true);
assert.equal(frameIsOn(day, at(14, "14:59")), true);
assert.equal(frameIsOn(day, at(14, "15:00")), false);

// Weekdays only: an overnight span belongs to the day it starts.
const weekdays = frame({ days: 62 });
assert.equal(frameIsOn(weekdays, at(18, "23:00")), true); // Friday night
assert.equal(frameIsOn(weekdays, at(19, "02:00")), true); // …into Saturday morning
assert.equal(frameIsOn(weekdays, at(19, "23:00")), false); // Saturday night
assert.equal(frameIsOn(weekdays, at(20, "23:00")), false); // Sunday night
assert.equal(frameIsOn(weekdays, at(21, "02:00")), false); // Sunday night's early hours
assert.equal(frameIsOn(weekdays, at(14, "02:00")), false); // Monday 2 am is Sunday's night
assert.equal(frameIsOn(frame({ days: 62, from: "09:00", until: "15:00" }), at(19, "10:00")), false);

// Off, no photo or broken times: never.
assert.equal(frameIsOn(frame({ enabled: false }), at(14, "23:00")), false);
assert.equal(frameIsOn(frame({ photoVersion: "" }), at(14, "23:00")), false);
assert.equal(frameIsOn(frame({ from: "22:00", until: "22:00" }), at(14, "23:00")), false);
assert.equal(frameIsOn(null, at(14, "23:00")), false);

assert.equal(describeFrameDays(127), "Every day");
assert.equal(describeFrameDays(62), "Weekdays");
assert.equal(describeFrameDays(65), "Weekends");
assert.equal(describeFrameDays(2 | 8 | 32), "Mon, Wed, Fri");

console.log("kiosk frame tests passed");
