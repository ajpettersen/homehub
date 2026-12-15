// Home's one-line Today (src/lib/todayLine.ts).
import assert from "node:assert/strict";
const { clock, todayLineParts } = await import("../src/lib/todayLine.ts");

assert.equal(clock("07:42"), "7:42 AM");
assert.equal(clock("12:05"), "12:05 PM");
assert.equal(clock("00:30"), "12:30 AM");
const data = { dinner: "Tacos", departures: [{ name: "Bus", time: "07:42" }, { name: "Hockey", time: "17:30" }] };
assert.deepEqual(todayLineParts(data, "06:00"), ["Dinner: Tacos", "Bus at 7:42 AM"]);
assert.deepEqual(todayLineParts(data, "07:45"), ["Dinner: Tacos", "Bus at 7:42 AM"], "just gone still shows");
assert.deepEqual(todayLineParts(data, "08:00"), ["Dinner: Tacos", "Hockey at 5:30 PM"], "the next one");
assert.deepEqual(todayLineParts(data, "20:00"), ["Dinner: Tacos"]);
assert.deepEqual(todayLineParts({ dinner: " ", departures: [] }, "08:00"), []);
assert.deepEqual(todayLineParts(null, "08:00"), []);
console.log("today line: ok");
