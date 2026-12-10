import assert from "node:assert/strict";
import {
  EXIT_PIN_LOCK_MS, EXIT_PIN_MAX_MISSES, clearExitPinMisses, exitPinLocked, exitPinProblem, recordExitPinMiss,
} from "../src/lib/kioskExitPin";

assert.equal(exitPinProblem("1234"), null);
assert.equal(exitPinProblem("12345678"), null);
assert.notEqual(exitPinProblem("123"), null);
assert.notEqual(exitPinProblem("123456789"), null);
assert.notEqual(exitPinProblem("12a4"), null);
assert.notEqual(exitPinProblem(1234), null);
assert.notEqual(exitPinProblem(" 1234"), null);

// Locks after the last allowed miss, per household, and unlocks after the wait.
const t = 1_000_000;
for (let i = 0; i < EXIT_PIN_MAX_MISSES - 1; i++) recordExitPinMiss(7, t);
assert.equal(exitPinLocked(7, t), false);
recordExitPinMiss(7, t);
assert.equal(exitPinLocked(7, t), true);
assert.equal(exitPinLocked(8, t), false);
assert.equal(exitPinLocked(7, t + EXIT_PIN_LOCK_MS + 1), false);
// After the lock runs out, one more miss starts counting again, not a new lock.
recordExitPinMiss(7, t + EXIT_PIN_LOCK_MS + 1);
assert.equal(exitPinLocked(7, t + EXIT_PIN_LOCK_MS + 1), false);
clearExitPinMisses(7);

console.log("kiosk exit PIN tests passed");
