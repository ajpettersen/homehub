// Home check's photo sizes and wording (src/lib/homeCheckRules.ts): a photo is
// shrunk to the biggest size the model reads whole, which is also what the
// server accepts (api-server test:home-check-rules has the same numbers).
import assert from "node:assert/strict";
// Node 24 runs the TypeScript file as is (it only has erasable types).
const {
  MODEL_EDGE, MODEL_PATCHES, SMALL_EDGE, SEVERITY_ORDER,
  WALK_MIN_SECONDS, areaTitle, costLabel, countsLabel, fitsModel, listLabel, modelSize, problemText, sharpness, smallSize, stillSlots,
  REMIND_CHOICES, dueCheckText, remindFromValue, remindValue, reminderLine,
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

// --- Stills from a filmed walk-through --------------------------------------------------
assert.deepEqual(stillSlots(WALK_MIN_SECONDS - 1, 40), [], "too short to work from");
assert.deepEqual(stillSlots(Infinity, 40), []);
assert.deepEqual(stillSlots(NaN, 40), []);
assert.deepEqual(stillSlots(120, 0), []);
assert.equal(stillSlots(24, 40).length, 8, "never closer than 3 seconds apart");
assert.equal(stillSlots(180, 40).length, 40, "a 3-minute walk-through fills the limit");
assert.equal(stillSlots(600, 40).length, 40, "a long one is spread thinner, not cut off");
for (const duration of [20, 24, 95.5, 180, 600]) {
  const moments = stillSlots(duration, 40).flat();
  assert.ok(moments.every((moment, index) => moment > 0 && moment < duration && (index === 0 || moment > moments[index - 1])), `${duration}s: in order, inside the video`);
  assert.ok(stillSlots(duration, 40).every(slot => slot.length === 2), "two moments to choose between");
}
{
  // A checkerboard is all edges; the same picture smeared flat has none; black shows nothing.
  const size = 24;
  const picture = fill => { const data = new Uint8ClampedArray(size * size * 4); for (let i = 0; i < size * size; i++) { const v = fill(i % size, Math.floor(i / size)); data.set([v, v, v, 255], i * 4); } return data; };
  const crisp = sharpness(picture((x, y) => (x + y) % 2 ? 255 : 0), size, size);
  const flat = sharpness(picture(() => 128), size, size);
  const black = sharpness(picture(() => 0), size, size);
  assert.ok(crisp.sharp > 100 && flat.sharp === 0, "edges count, flat grey doesn't");
  assert.ok(Math.abs(crisp.light - 127.5) < 1 && Math.abs(flat.light - 128) < 0.01 && black.light === 0);
  assert.deepEqual(sharpness(new Uint8ClampedArray(8), size, size), { sharp: 0, light: 0 }, "too little data");
  assert.deepEqual(sharpness(picture(() => 9), 2, 2), { sharp: 0, light: 0 });
}
assert.equal(listLabel(1, 0), "1 spot");
assert.equal(listLabel(26, 3), "26 spots · 3 only at this home");

// Reminders: the picker's choices are the server's (1, 3, 6, 12 months, or never), and the line under it.
assert.deepEqual(REMIND_CHOICES.map(choice => choice.every), [null, 1, 3, 6, 12]);
assert.deepEqual(REMIND_CHOICES.map(choice => choice.label), ["Never", "Every month", "Every 3 months", "Every 6 months", "Every year"]);
for (const choice of REMIND_CHOICES) assert.equal(remindFromValue(remindValue(choice.every)), choice.every);
for (const odd of ["2", "0", "x", "3.5", "-3", "36"]) assert.equal(remindFromValue(odd), null, odd);
assert.equal(remindValue(undefined), "");
const day = date => `<${date}>`;
assert.equal(reminderLine({ every: null, dueDay: null, nextDay: null, showing: false }, day), "No reminders for this home.");
assert.equal(reminderLine({ every: 3, dueDay: null, nextDay: "2027-03-17", showing: false }, day), "Next reminder <2027-03-17>.");
assert.equal(reminderLine({ every: 3, dueDay: "2027-03-17", nextDay: "2027-06-17", showing: true }, day), "Due since <2027-03-17>.");
assert.equal(reminderLine({ every: 3, dueDay: "2027-03-17", nextDay: "2027-06-17", showing: false }, day), "Next reminder <2027-06-17>.", "past its two weeks: on to the next one");
assert.equal(reminderLine({ every: 3, dueDay: null, nextDay: null, showing: false }, day), "");
assert.equal(dueCheckText(" Cabin "), "Time for a home check at Cabin");
assert.equal(dueCheckText(""), "Time for a home check");

console.log("home check tests passed");
