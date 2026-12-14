import assert from "node:assert/strict";
import { hashPassword } from "../src/lib/passwords";
import {
  EXIT_PIN_LOCK_MS, EXIT_PIN_MAX_MISSES, checkExitPin, clearExitPinMisses, exitPinLocked, exitPinProblem, recordExitPinMiss,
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

// A burst of wrong tries at once can't race the lock: each is counted before
// anything is awaited, so only the first few are even checked.
const hash = await hashPassword("2468");
let checked = 0;
const slowHash = async () => { checked += 1; await new Promise(resolve => setTimeout(resolve, 20)); return hash; };
const burst = await Promise.all(Array.from({ length: 30 }, (_, i) => checkExitPin(9, String(1000 + i), slowHash)));
assert.equal(checked, EXIT_PIN_MAX_MISSES);
assert.ok(burst.every(result => result === "locked"));
assert.equal(await checkExitPin(9, "2468", slowHash), "locked");
clearExitPinMisses(9);
// The right PIN works and clears the misses; no PIN set doesn't count as a miss.
for (let i = 0; i < EXIT_PIN_MAX_MISSES - 1; i++) assert.equal(await checkExitPin(10, "0000", slowHash), "wrong");
assert.equal(await checkExitPin(10, "2468", slowHash), "ok");
assert.equal(exitPinLocked(10), false);
for (let i = 0; i < 10; i++) assert.equal(await checkExitPin(11, "0000", async () => null), "not_set");
assert.equal(exitPinLocked(11), false);

console.log("kiosk exit PIN tests passed");
