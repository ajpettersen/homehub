// The wall screen's resting clock (src/lib/kioskIdleClock.ts): when it rests, and what it shares the screen with.
import assert from "node:assert/strict";
import { IDLE_CLOCK_DEFAULT_MINUTES, awakeMinutesOf, highLowText, idleClockDue } from "../src/lib/kioskIdleClock.ts";

const MIN = 60_000;
const base = { now: 100 * MIN, lastTouch: 0, lastBusy: 0, awakeMinutes: 15, night: false, morning: false, frameIdle: false };

assert.equal(IDLE_CLOCK_DEFAULT_MINUTES, 15);
assert.equal(idleClockDue(base), true, "a freshly loaded screen rests: it wakes only on a touch");
assert.equal(idleClockDue({ ...base, lastTouch: 90 * MIN }), false, "10 minutes after a touch: awake");
assert.equal(idleClockDue({ ...base, lastTouch: 85 * MIN }), true, "15 minutes after the last touch: back to the clock");
assert.equal(idleClockDue({ ...base, lastTouch: 85 * MIN + 1 }), false, "a moment before 15 minutes");
assert.equal(idleClockDue({ ...base, lastTouch: 70 * MIN, lastBusy: 95 * MIN }), false, "a timer that just ended counts as activity");
assert.equal(idleClockDue({ ...base, lastTouch: 95 * MIN, awakeMinutes: 5 }), true, "a parent's shorter setting");
assert.equal(idleClockDue({ ...base, lastTouch: 95 * MIN, awakeMinutes: 0 }), false, "a bad setting falls back to 15");
// Who else has the screen.
assert.equal(idleClockDue({ ...base, night: true }), false, "night: the night clock is the resting clock");
assert.equal(idleClockDue({ ...base, morning: true }), false, "the School morning view never rests");
assert.equal(idleClockDue({ ...base, frameIdle: true }), false, "a picture frame with idle timing rests instead");

assert.equal(awakeMinutesOf(30), 30);
for (const bad of [0, 121, 2.5, "15", null, undefined]) assert.equal(awakeMinutesOf(bad), 15, String(bad));
assert.equal(highLowText({ highF: 33.6, lowF: 20.2 }), "H 34° · L 20°");
assert.equal(highLowText(null), null);
assert.equal(highLowText({ highF: 30 }), null);
console.log("kiosk idle clock tests passed");
