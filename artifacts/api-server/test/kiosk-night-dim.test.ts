import assert from "node:assert/strict";
import { NIGHT_DIM_CHOICES, NIGHT_DIM_DEFAULTS, NIGHT_DIM_MAX, NIGHT_DIM_MIN, nightDimFromRow, parseNightDim } from "../src/lib/kioskNightDimRules";

// No row: on, at 8%.
assert.deepEqual(nightDimFromRow(null), { enabled: true, level: 8 });
assert.deepEqual(NIGHT_DIM_DEFAULTS, { enabled: true, level: 8 });
assert.deepEqual(nightDimFromRow({ enabled: false, level: 15 }), { enabled: false, level: 15 });
// A level out of range in the database falls back to the default rather than going dark or bright.
assert.deepEqual(nightDimFromRow({ enabled: true, level: 0 }), { enabled: true, level: 8 });
assert.deepEqual(nightDimFromRow({ enabled: true, level: 90 }), { enabled: true, level: 8 });

// Saving takes exactly {enabled: boolean, level: whole number 1–30}.
assert.deepEqual(parseNightDim({ enabled: true, level: 3 }), { enabled: true, level: 3 });
assert.deepEqual(parseNightDim({ enabled: false, level: 30, extra: "x" }), { enabled: false, level: 30 });
for (const bad of [null, "on", {}, { enabled: "true", level: 8 }, { enabled: true }, { enabled: true, level: 0 },
  { enabled: true, level: 31 }, { enabled: true, level: 7.5 }, { enabled: true, level: "8" }, { enabled: true, level: Number.NaN }]) {
  assert.equal(parseNightDim(bad), null, JSON.stringify(bad));
}
for (const choice of NIGHT_DIM_CHOICES) assert.ok(choice >= NIGHT_DIM_MIN && choice <= NIGHT_DIM_MAX);
assert.ok((NIGHT_DIM_CHOICES as readonly number[]).includes(NIGHT_DIM_DEFAULTS.level));

console.log("kiosk night dim tests passed");
