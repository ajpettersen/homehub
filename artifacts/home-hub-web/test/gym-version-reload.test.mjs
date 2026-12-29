// The gym screen reloading for a new version by itself, and coming back to where it was (src/lib/gymPlace.ts).
import assert from "node:assert/strict";
import { CHEER_MS, gymReloadDue, placeFrom, placeText } from "../src/lib/gymPlace.ts";
import { LONG_WAIT_IDLE_MS, READY_IDLE_MS, RELOAD_COOLDOWN_MS } from "../src/lib/kioskVersionReload.ts";

const MINUTE = 60_000;
const evening = Date.parse("2026-01-15T18:00:00-06:00"), morning = Date.parse("2026-01-15T07:30:00-06:00");
const ask = (over = {}, now = evening) => gymReloadDue({
  running: "a", latest: "b", now, lastTouch: now - READY_IDLE_MS, lastReloadAt: null, padUp: false, unsaved: false, cheeredAt: null, ...over,
});
assert.equal(ask(), true);
assert.equal(ask({ latest: "a" }), false, "the same version");
assert.equal(ask({ latest: null }), false, "a server that doesn't say");
assert.equal(ask({ running: null }), false);
assert.equal(ask({ lastTouch: evening - READY_IDLE_MS + 1 }), false, "touched in the last 2 minutes");
assert.equal(ask({ lastTouch: evening - LONG_WAIT_IDLE_MS }), false, "30 quiet seconds are never enough here");
assert.equal(ask({ padUp: true }), false, "a number pad, score pad or keypad");
assert.equal(ask({ unsaved: true }), false, "a check waiting to be saved");
assert.equal(ask({ cheeredAt: evening - CHEER_MS + 1 }), false, "a kid being cheered");
assert.equal(ask({ cheeredAt: evening - CHEER_MS }), true);
assert.equal(ask({ lastReloadAt: evening - RELOAD_COOLDOWN_MS + 1 }), false, "at most once in 10 minutes");
assert.equal(ask({ lastReloadAt: evening - RELOAD_COOLDOWN_MS }), true);

// 6 to 10 AM Central: ten untouched minutes, summer and winter.
for (const now of [morning, Date.parse("2026-07-15T06:00:00-05:00"), Date.parse("2026-07-15T09:59:00-05:00")]) {
  assert.equal(ask({}, now), false, "2 minutes isn't enough mid-workout");
  assert.equal(ask({ lastTouch: now - 10 * MINUTE + 1 }, now), false);
  assert.equal(ask({ lastTouch: now - 10 * MINUTE }, now), true);
}
assert.equal(ask({}, Date.parse("2026-01-15T05:59:00-06:00")), true);
assert.equal(ask({}, Date.parse("2026-01-15T10:00:00-06:00")), true);

// Back where it was.
const place = { tab: "workouts", kind: "run", picked: { workoutId: "101", section: "finisher" }, resting: false, lastTouch: evening - 5 * MINUTE };
assert.deepEqual(placeFrom(placeText(place, evening), evening + 4_000), place, "the tab, the part, and how long it's been untouched");
const resting = { tab: "music", kind: null, picked: null, resting: true, lastTouch: 5 };
assert.deepEqual(placeFrom(placeText(resting, evening), evening), resting);
assert.equal(placeFrom(placeText(place, evening), evening + 3 * MINUTE), null, "not another visit's");
assert.equal(placeFrom(placeText(place, evening), evening - 1), null);
for (const junk of [null, "", "{", "[]", "5", "{}"]) assert.equal(placeFrom(junk, evening), null, String(junk));
assert.deepEqual(placeFrom(JSON.stringify({ at: evening, tab: "x", kind: "y", picked: { workoutId: 1 }, lastTouch: evening + 9 }), evening),
  { tab: "workouts", kind: null, picked: null, resting: false, lastTouch: evening });

console.log("gym version reload: when, and back to the same place, ok");
