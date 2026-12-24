// Home's header when its bar is too narrow (src/components/kiosk/homeHeaderFit.ts): the clock's column keeps the
// room its words need, and the weather gives way instead, one thing at a time (2026-12-23: with rain coming, the
// Radar button squeezed the clock column until the clock covered the weather and "Holden's birthday" broke mid-word).
import assert from "node:assert/strict";
import { clockColumnNeed, clockColumnSqueezed, nextGive } from "../src/components/kiosk/homeHeaderFit.ts";

// Beside the clock (landscape): the clock, the gap, then the date's least width; never less than the greeting's.
assert.equal(clockColumnNeed({ clock: 290, date: 150, greeting: 120, gap: 14, stacked: false }), 454);
assert.equal(clockColumnNeed({ clock: 100, date: 50, greeting: 300, gap: 14, stacked: false }), 300);
// Under the clock (portrait): the widest of the three.
assert.equal(clockColumnNeed({ clock: 275, date: 190, greeting: 150, gap: 14, stacked: true }), 275);
assert.equal(clockColumnNeed({ clock: 275, date: 290.2, greeting: 150, gap: 14, stacked: true }), 291);

// Squeezed: narrower than it needs (a pixel of rounding allowed), or its words taller than the bar.
assert.equal(clockColumnSqueezed(454, 454, 100, 156), false);
assert.equal(clockColumnSqueezed(454, 453.5, 100, 156), false);
assert.equal(clockColumnSqueezed(454, 452, 100, 156), true);
assert.equal(clockColumnSqueezed(300, 400, 157.5, 156), true);
assert.equal(clockColumnSqueezed(300, 400, 157, 156), false);

// Radar goes first (the rain pop-up has its own), then the weather's words, then the weather now.
assert.equal(nextGive(0, { radar: true, weather: true }), 1);
assert.equal(nextGive(1, { radar: true, weather: true }), 2);
assert.equal(nextGive(2, { radar: true, weather: true }), 3);
// What isn't there is skipped: no rain means the words go first.
assert.equal(nextGive(0, { radar: false, weather: true }), 2);
// Nothing left to give stays put (the header stops asking).
assert.equal(nextGive(3, { radar: true, weather: true }), 3);
assert.equal(nextGive(0, { radar: false, weather: false }), 0);

console.log("kiosk home header fit tests passed");
