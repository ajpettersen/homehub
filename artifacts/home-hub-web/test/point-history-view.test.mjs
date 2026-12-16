// Kids → Stars history: testing folded away, nothing deleted (src/lib/pointHistoryView.ts).
import assert from "node:assert/strict";
const { looksLikeReset, looksLikeTest, splitPointHistory } = await import("../src/lib/pointHistoryView.ts");

const r = (id, points, type, description) => ({ id: String(id), points, type, description });

assert.equal(looksLikeTest({ description: "Test" }), true);
assert.equal(looksLikeTest({ description: "testing 2" }), true);
assert.equal(looksLikeTest({ description: "Spelling test practice" }), false, "only when it starts with test");
assert.equal(looksLikeTest({ description: "Testament reading" }), false, "whole word");
assert.equal(looksLikeReset({ type: "adjustment", description: "Back to normal" }), true);
assert.equal(looksLikeReset({ type: "chore", description: "Back to normal" }), false, "a chore title isn't a reset");

// Newest first, as the server sends it.
const rows = [
  r(6, 10, "chore", "Feed the dog"),
  r(5, -25, "adjustment", "Back to normal"),
  r(4, 15, "adjustment", "Test"),
  r(3, 10, "chore", "Test"),
  r(2, 10, "chore", "Empty dishwasher"),
];
const view = splitPointHistory(rows);
assert.deepEqual(view.shown.map(x => x.id), ["6", "2"]);
assert.deepEqual(view.testing.map(x => x.id), ["5", "4", "3"]);
assert.equal(view.testingNet, 0, "they cancel out");

// A reset that exactly undoes the adjustment before it, with no "test" words.
const undo = splitPointHistory([r(3, -20, "adjustment", "Undo"), r(2, 20, "adjustment", "Oops wrong kid"), r(1, 5, "chore", "Make bed")]);
assert.deepEqual(undo.shown.map(x => x.id), ["1"]);
assert.equal(undo.testingNet, 0);

// A lone "reset" that undoes nothing stays visible.
const lone = splitPointHistory([r(2, -5, "adjustment", "Reset"), r(1, 5, "chore", "Make bed")]);
assert.deepEqual(lone.shown.map(x => x.id), ["2", "1"]);
assert.equal(lone.testing.length, 0);

// What's folded but doesn't cancel is reported.
const net = splitPointHistory([r(1, 10, "chore", "Test")]);
assert.equal(net.testingNet, 10);
console.log("point history view: ok");
