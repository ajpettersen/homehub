// The wall screen's "nothing cut off" fit (src/components/kiosk/kioskTextFit.ts):
// rows that wrap, type that steps down evenly to a readable floor, then fewer
// rows per page (owner, 2026-12-17).
import assert from "node:assert/strict";
import { ROW_TYPE, ROW_TYPE_SMALLEST, allFit, fitCount, nextStep, pagesByHeight } from "../src/components/kiosk/kioskTextFit.ts";

// Type steps get smaller, never below 16px (chore names, read across a kitchen).
const sizeOf = step => {
  const named = { "text-2xl": 24, "text-xl": 20, "text-lg": 18, "text-base": 16, "text-sm": 14 };
  const match = /text-\[(\d+)px\]/.exec(step);
  return match ? Number(match[1]) : named[step.split(" ")[0]];
};
const px = ROW_TYPE.map(sizeOf);
for (let i = 1; i < px.length; i++) assert.ok(px[i] < px[i - 1], `step ${i} is smaller`);
assert.ok(Math.min(...px) >= 16, "never below 16px");
assert.equal(ROW_TYPE_SMALLEST, ROW_TYPE.length - 1);

// Fit.
assert.equal(allFit([80, 80], 160), true);
assert.equal(allFit([80, 81], 160), false);
assert.equal(fitCount([80, 80, 80], 300), 3);
assert.equal(fitCount([80, 80, 80], 200), 2);
assert.equal(fitCount([80, 80, 80], 200, 48), 1, "room kept for +N more");
assert.equal(fitCount([300], 100), 1, "never all title and no content");
assert.equal(fitCount([], 100), 0);

// Pages hold whole rows, at least one each, and cover every row once.
assert.deepEqual(pagesByHeight([], 100), [[0, 0]]);
assert.deepEqual(pagesByHeight([60, 60, 60], 130), [[0, 2], [2, 3]]);
assert.deepEqual(pagesByHeight([200, 60], 100), [[0, 1], [1, 2]]);
const heights = [56, 84, 112, 56, 56, 84, 112, 112];
const pages = pagesByHeight(heights, 230);
assert.equal(pages[0][0], 0);
assert.equal(pages.at(-1)[1], heights.length);
for (let i = 1; i < pages.length; i++) assert.equal(pages[i][0], pages[i - 1][1]);
for (const [from, to] of pages) {
  assert.ok(to > from);
  const used = heights.slice(from, to).reduce((a, b) => a + b, 0);
  assert.ok(to - from === 1 || used <= 230);
}

// Steps only go down while there's a smaller one, and never back up for the same content.
assert.equal(nextStep(0, 0, false, ROW_TYPE_SMALLEST), 1);
assert.equal(nextStep(0, 0, true, ROW_TYPE_SMALLEST), 0);
assert.equal(nextStep(2, 1, false, ROW_TYPE_SMALLEST), 2, "keeps what it asked for");
assert.equal(nextStep(0, ROW_TYPE_SMALLEST, false, ROW_TYPE_SMALLEST), 0, "the floor: fewer rows instead");

console.log("kiosk text fit: ok");
