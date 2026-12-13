import assert from "node:assert/strict";
import { adjustTimer, canTakeOff, nextTimerNumber, timerAriaName, timerTitle } from "../src/lib/kioskTimerMath.ts";

const now = 1_000_000;
const timer = { id: "a", label: "Pasta", durationMs: 10 * 60_000, endsAt: now + 4 * 60_000 };

// Adding time to a running timer.
assert.deepEqual(adjustTimer(timer, 60_000, now), { ...timer, endsAt: now + 5 * 60_000, durationMs: 11 * 60_000 });
assert.equal(adjustTimer(timer, 5 * 60_000, now).endsAt, now + 9 * 60_000);
// Taking time off.
assert.equal(adjustTimer(timer, -60_000, now).endsAt, now + 3 * 60_000);
assert.equal(adjustTimer(timer, -60_000, now).durationMs, 9 * 60_000);
// Never to zero or below: with a minute or less left, -1 min does nothing and is disabled.
const short = { ...timer, endsAt: now + 60_000 };
assert.equal(adjustTimer(short, -60_000, now), short);
assert.equal(canTakeOff(60_000, -60_000), false);
assert.equal(canTakeOff(61_000, -60_000), true);
assert.equal(adjustTimer({ ...timer, endsAt: now + 61_000 }, -60_000, now).endsAt, now + 1_000);
// A ringing timer: adding time snoozes it from now, for that long.
const ringing = { ...timer, endsAt: now - 20_000 };
assert.deepEqual(adjustTimer(ringing, 5 * 60_000, now), { ...timer, endsAt: now + 5 * 60_000, durationMs: 5 * 60_000 });
assert.equal(adjustTimer(ringing, -60_000, now), ringing);

// Two timers with the same label can be told apart, and none is renamed while it runs.
const plain = { id: "p", label: "Timer", durationMs: 60_000, endsAt: now + 60_000 };
assert.equal(nextTimerNumber([], "Timer"), undefined);
assert.equal(nextTimerNumber([timer], "Timer"), undefined);
assert.equal(nextTimerNumber([plain], "Timer"), 2);
const second = { ...plain, id: "q", number: 2 };
assert.equal(nextTimerNumber([plain, second], "Timer"), 3);
assert.equal(nextTimerNumber([second], "Timer"), 3, "the first one's gone, but Timer 2 keeps its name and the next isn't a second Timer 2");
assert.equal(nextTimerNumber([timer], "Pasta"), 2);
assert.equal(timerTitle(plain), "Timer");
assert.equal(timerTitle(second), "Timer 2");
assert.equal(timerAriaName(plain), "Timer");
assert.equal(timerAriaName(second), "Timer 2");
assert.equal(timerAriaName(timer), "Pasta timer");
assert.equal(timerAriaName({ ...timer, number: 2 }), "Pasta 2 timer");

console.log("kiosk timer math tests passed");
