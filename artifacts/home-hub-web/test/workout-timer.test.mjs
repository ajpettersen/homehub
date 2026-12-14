import assert from "node:assert/strict";
import { back, changeRest, clock, formatClock, next, pause, start, startState, tick, validState } from "../src/lib/workoutTimer.ts";

const exercises = [
  { sets: 2, durationSeconds: null },  // bench: 2 sets, counted up
  { sets: null, durationSeconds: 30 }, // plank: one timed set
];

let s = startState(60);
assert.equal(s.phase, "work");
assert.deepEqual(clock(s, exercises, 0), { seconds: 0, countingDown: false });
s = start(s, 0);
assert.deepEqual(clock(s, exercises, 12_400), { seconds: 12, countingDown: false });
// Pause keeps the time; start carries on.
s = pause(s, 12_400);
assert.equal(clock(s, exercises, 99_000).seconds, 12);
s = start(s, 100_000);
assert.equal(clock(s, exercises, 101_000).seconds, 13);

// Next: set done → rest, counting down from 60, running.
s = next(s, exercises, 101_000);
assert.equal(s.phase, "rest");
assert.deepEqual(s.done, ["0:0"]);
assert.deepEqual(clock(s, exercises, 111_000), { seconds: 50, countingDown: true });
// Rest runs out by itself → set 2, running.
s = tick(s, exercises, 150_000);
assert.equal(s.phase, "rest");
s = tick(s, exercises, 161_500);
assert.equal(s.phase, "work");
assert.equal(s.exercise, 0);
assert.equal(s.set, 1);
assert.equal(s.runningSince, 161_000);
// Last set of bench → rest → plank (timed, counts down 30).
s = next(s, exercises, 170_000);
s = next(s, exercises, 175_000);
assert.equal(s.exercise, 1);
assert.deepEqual(clock(s, exercises, 185_000), { seconds: 20, countingDown: true });
// The plank's 30 s runs out → finished (it was the last set).
s = tick(s, exercises, 206_000);
assert.equal(s.phase, "finished");
assert.deepEqual(s.done, ["0:0", "0:1", "1:0"]);
assert.equal(next(s, exercises, 207_000), s);

// Back from finished → the last set again, not done.
s = back(s, exercises, 207_000);
assert.equal(s.phase, "work");
assert.equal(s.exercise, 1);
assert.deepEqual(s.done, ["0:0", "0:1"]);
// Back right at the start of a set → the set before.
s = back(s, exercises, 207_000);
assert.equal(s.exercise, 0);
assert.equal(s.set, 1);
assert.deepEqual(s.done, ["0:0"]);
// Back after a few seconds of a set → restart that set.
s = start(s, 300_000);
s = back(s, exercises, 310_000);
assert.equal(s.set, 1);
assert.equal(clock(s, exercises, 320_000).seconds, 0);

// Rest is 15 s to 5 min.
assert.equal(changeRest(startState(20), -15).restSeconds, 15);
assert.equal(changeRest(startState(300), 15).restSeconds, 300);

// A saved state that no longer fits (fewer exercises) is thrown away.
assert.equal(validState({ ...startState(), exercise: 5 }, exercises), false);
assert.equal(validState({ ...startState(), set: 1 }, [{ sets: 1, durationSeconds: null }]), false);
assert.equal(validState(startState(), exercises), true);
assert.equal(validState(null, exercises), false);

assert.equal(formatClock(0), "0:00");
assert.equal(formatClock(75), "1:15");
assert.equal(formatClock(600), "10:00");
console.log("workout timer tests passed");
