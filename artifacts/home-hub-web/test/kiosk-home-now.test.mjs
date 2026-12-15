// Home's "now" strip: which lines show (src/lib/kioskHomeNow.ts).
import assert from "node:assert/strict";
import { HOME_NOW_ROW, HOME_NOW_SOURCES, homeNowHeight, homeNowItems } from "../src/lib/kioskHomeNow.ts";

const context = { summary: { today: "2026-12-13" }, now: new Date(), openTab: () => {} };
const Icon = () => null;
const line = (key, priority) => ({ key, priority, Icon, text: key });

// With nothing in the summary, no source has a line: no lines, no height.
for (const source of HOME_NOW_SOURCES) assert.ok(Array.isArray(source(context)), "every source returns a list");
// What to wear was the only source; it left the wall screen (2026-12-15).
assert.equal(HOME_NOW_SOURCES.length, 0);
assert.deepEqual(homeNowItems(context, 2), []);
assert.equal(homeNowHeight(0, 12), 0);
assert.equal(homeNowHeight(2, 12), 2 * HOME_NOW_ROW + 8 + 12);

// Highest priority first, ties in the sources' order, cut to the rows that fit.
const sources = [
  () => [line("routine", 50), line("wear", 10)],
  () => [line("leave", 100), line("countdown", 50)],
];
assert.deepEqual(homeNowItems(context, 3, sources).map(item => item.key), ["leave", "routine", "countdown"]);
assert.deepEqual(homeNowItems(context, 1, sources).map(item => item.key), ["leave"]);
// A source that throws is skipped; the others still show.
const broken = [() => { throw new Error("oops"); }, () => [line("ok", 1)]];
assert.deepEqual(homeNowItems(context, 2, broken).map(item => item.key), ["ok"]);
console.log("home now checks passed");
