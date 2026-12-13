// The "woke too often" pause counts only false wakes (src/lib/kioskWakeBurst.ts).
import assert from "node:assert/strict";
import { onFalseWake, resetWakeBurst, wakeHeard, wakePauseDue, wakeTurnWas } from "../src/lib/kioskWakeBurst.ts";

const MIN = 60_000;
const WINDOW = 10 * MIN;
// Run wakes through the same steps KioskWake and KioskVoice take; return when (if) it paused.
function run(turns, limit) {
  resetWakeBurst();
  let pausedAt = null;
  let now = 0;
  const stop = onFalseWake(() => { if (pausedAt === null && wakePauseDue(limit, WINDOW, now)) pausedAt = now; });
  for (const [gapMs, outcome] of turns) {
    now += gapMs;
    if (pausedAt !== null) break;
    wakeHeard(now);
    if (outcome) wakeTurnWas(outcome);
  }
  stop();
  return pausedAt;
}

// A family really talking to Homie: 30 wakes in 15 minutes, all real. Never paused (it was, before).
assert.equal(run(Array.from({ length: 30 }, () => [30_000, "real"]), 4), null);
assert.equal(run(Array.from({ length: 30 }, () => [30_000, "real"]), 6), null);

// A TV: false wakes a minute apart. Sensitivity 10 pauses on the 6th, Eager on the 4th.
assert.equal(run(Array.from({ length: 10 }, () => [MIN, "false"]), 6), 6 * MIN);
assert.equal(run(Array.from({ length: 10 }, () => [MIN, "false"]), 4), 4 * MIN);

// Real use in between clears the false ones: TV wakes, then someone asks something, then more TV.
const mixed = [[MIN, "false"], [MIN, "false"], [MIN, "false"], [MIN, "real"], [MIN, "false"], [MIN, "false"], [MIN, "false"]];
assert.equal(run(mixed, 4), null, "three false, a real one, three false: no pause");
assert.equal(run([...mixed, [MIN, "false"]], 4), 8 * MIN, "a fourth false one since the real one: paused");

// False wakes spread out more than the window apart never add up.
assert.equal(run(Array.from({ length: 10 }, () => [4 * MIN, "false"]), 4), null);

// A wake whose turn never reported (an error, a goodbye) counts as neither.
assert.equal(run([[MIN, "false"], [MIN, null], [MIN, "false"], [MIN, null], [MIN, "false"]], 4), null);

// Only the latest wake's first report counts; follow-up turns can't flip it.
resetWakeBurst();
wakeHeard(0);
assert.equal(wakeTurnWas("real"), true);
assert.equal(wakeTurnWas("false"), false);
console.log("kiosk wake burst checks passed");
