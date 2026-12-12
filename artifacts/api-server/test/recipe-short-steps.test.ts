import assert from "node:assert/strict";
import { cleanShortSteps, stepsHash } from "../src/lib/recipeStepText";

const original = [
  "Heat a large skillet over medium heat and brush it lightly with 1 tbsp olive oil so the tortillas don't stick.",
  "Bake at 375°F for 25-30 minutes, until the top is golden brown and bubbling around the edges.",
  "Serve.",
];

// A good answer: shorter, every number kept.
assert.deepEqual(
  cleanShortSteps(original, ["Heat a skillet on medium; brush with 1 tbsp oil.", "Bake at 375°F, 25-30 minutes, until golden.", "Serve right away."]),
  ["Heat a skillet on medium; brush with 1 tbsp oil.", "Bake at 375°F, 25-30 minutes, until golden.", "Serve."],
);
// A dropped number keeps that step as written; markdown and numbering are stripped.
assert.deepEqual(
  cleanShortSteps(original, ["**Heat** a skillet and oil it.", "2. Bake at 375°F for 25-30 minutes.", "Serve."]),
  [original[0], "Bake at 375°F for 25-30 minutes.", "Serve."],
);
// Wrong count or shape: nothing used.
assert.equal(cleanShortSteps(original, ["Only one"]), null);
assert.equal(cleanShortSteps(original, "nope"), null);
// A non-string or too-long item falls back to the original.
assert.deepEqual(cleanShortSteps(["Mix 2 cups flour with the sugar until combined well."], [42]), ["Mix 2 cups flour with the sugar until combined well."]);

assert.equal(stepsHash(original), stepsHash([...original]));
assert.notEqual(stepsHash(original), stepsHash([...original, "Enjoy."]));
console.log("recipe-short-steps: all passed");
