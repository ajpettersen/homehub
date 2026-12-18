// Home check's photo sizes and wording (src/lib/homeCheckRules.ts): a photo is
// shrunk to the biggest size the model reads whole, which is also what the
// server accepts (api-server test:home-check-rules has the same numbers).
import assert from "node:assert/strict";
// Node 24 runs the TypeScript file as is (it only has erasable types).
const {
  MODEL_EDGE, MODEL_PATCHES, SMALL_EDGE, SEVERITY_ORDER,
  areaTitle, costLabel, countsLabel, fitsModel, modelSize, problemText, smallSize,
} = await import("../src/lib/homeCheckRules.ts");

// --- The size the model reads whole ---------------------------------------------------
assert.equal(fitsModel(2576, 1000), true);
assert.equal(fitsModel(2577, 1000), false);
assert.equal(fitsModel(2576, 1932), false, "a 4:3 photo at the edge limit has too many patches");
for (const [w, h] of [[4032, 3024], [3024, 4032], [8064, 6048], [5712, 4284], [4000, 1800], [1800, 4000], [9000, 300], [300, 9000], [2600, 2600], [12000, 9000]]) {
  const size = modelSize(w, h);
  assert.ok(fitsModel(size.width, size.height), `${w}×${h} → ${size.width}×${size.height} fits`);
  assert.ok(size.width <= w && size.height <= h, "never enlarged");
  assert.ok(Math.abs(size.width / size.height - w / h) < 0.02 * (w / h) + 0.02, `${w}×${h} keeps its shape`);
  // As big as it can be: one patch wider no longer fits.
  const wider = { width: size.width + 28, height: Math.round((size.width + 28) / (w / h)) };
  if (w >= h && wider.width <= w) assert.equal(fitsModel(wider.width, wider.height), false, `${w}×${h} is shrunk no more than needed`);
  assert.ok(Math.ceil(size.width / 28) * Math.ceil(size.height / 28) <= MODEL_PATCHES && Math.max(size.width, size.height) <= MODEL_EDGE);
}
assert.deepEqual(modelSize(4032, 3024), { width: 2212, height: 1659 }, "what an iPhone photo becomes");
assert.deepEqual(modelSize(3024, 4032), { width: 1659, height: 2212 });
assert.deepEqual(modelSize(800, 600), { width: 800, height: 600 }, "a small photo is left alone");
assert.deepEqual(modelSize(0, 600), { width: 0, height: 0 });
assert.deepEqual(modelSize(NaN, 600), { width: 0, height: 0 });
assert.deepEqual(smallSize(4032, 3024), { width: SMALL_EDGE, height: 819 });
assert.deepEqual(smallSize(3024, 4032), { width: 819, height: SMALL_EDGE });
assert.deepEqual(smallSize(640, 480), { width: 640, height: 480 });
assert.deepEqual(smallSize(0, 0), { width: 0, height: 0 });

// --- Words -------------------------------------------------------------------------------
assert.deepEqual(SEVERITY_ORDER, ["fix_now", "this_season", "watch"]);
assert.equal(countsLabel({ fix_now: 2, this_season: 0, watch: 1 }), "2 fix now · 1 to watch");
assert.equal(countsLabel({ fix_now: 0, this_season: 0, watch: 0 }), "Nothing to fix");
assert.equal(costLabel(150, 300), "$150–$300");
assert.equal(costLabel(0, 40), "About $40");
assert.equal(costLabel(1500, 1500), "About $1,500");
assert.equal(costLabel(0, 0), "");
assert.equal(areaTitle("Mechanical"), "Mechanical room");
assert.equal(areaTitle("Somewhere new"), "Somewhere new");
for (const problem of ["busy", "limit", "no_key", "declined", "cut_off", "unreadable", "failed", null, "anything"]) {
  assert.match(problemText(problem), /^[A-Z].*\.$/, `plain words for ${problem}`);
}

console.log("home check tests passed");
