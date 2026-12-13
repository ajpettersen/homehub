// The "woke too often" pause counts only false wakes (src/lib/kioskWakeBurst.ts).
import assert from "node:assert/strict";
import { ANY_WAKE_BURST, onFalseWake, resetWakeBurst, wakeHeard, wakePauseDue, wakeTurnWas } from "../src/lib/kioskWakeBurst.ts";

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
    // The backstop, checked on every wake (KioskWake).
    if (wakePauseDue(Number.POSITIVE_INFINITY, WINDOW, now)) { pausedAt = now; break; }
    if (outcome) wakeTurnWas(outcome);
  }
  stop();
  return pausedAt;
}

// A family really talking to Homie: a wake a minute for an hour, all real. Never paused (before, the 4th or 6th did it).
assert.equal(run(Array.from({ length: 60 }, () => [MIN, "real"]), 4), null);
assert.equal(run(Array.from({ length: 60 }, () => [MIN, "real"]), 6), null);
// Real use with the odd false wake (a kid says the name and wanders off): still never.
assert.equal(run(Array.from({ length: 60 }, (_, i) => [MIN, i % 5 === 0 ? "false" : "real"]), 4), null);

// A TV: false wakes a minute apart. Sensitivity 10 pauses on the 6th, Eager on the 4th.
assert.equal(run(Array.from({ length: 10 }, () => [MIN, "false"]), 6), 6 * MIN);
assert.equal(run(Array.from({ length: 10 }, () => [MIN, "false"]), 4), 4 * MIN);

// A TV whose words sometimes get answered still trips it: answered wakes don't wipe the false ones.
const mixed = [[MIN, "false"], [MIN, "false"], [MIN, "real"], [MIN, "false"], [MIN, "real"], [MIN, "false"]];
assert.equal(run(mixed, 4), 6 * MIN, "four false wakes among answered ones: paused");
// The backstop: wakes every 15 s, all answered, pause on the 20th.
assert.equal(run(Array.from({ length: 40 }, () => [15_000, "real"]), 4), ANY_WAKE_BURST * 15_000);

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
