// The wall screen's Calendar tab fit (src/components/kiosk/kioskCalendarFit.ts):
// short start times, and which of a day's events show when they don't all fit
// at the smallest type (owner, 2026-12-15: times back, nothing cut off).
import assert from "node:assert/strict";
import { CALENDAR_TYPE, SMALLEST_TYPE, WEEK_START_STEP, fitDayRows, pickRange, shortTime } from "../src/components/kiosk/kioskCalendarFit.ts";

const at = (h, m = 0) => new Date(2026, 11, 15, h, m);
assert.equal(shortTime(at(9)), "9am");
assert.equal(shortTime(at(18, 30)), "6:30pm");
assert.equal(shortTime(at(0, 5)), "12:05am");
assert.equal(shortTime(at(12)), "12pm");
assert.equal(shortTime(at(23, 59)), "11:59pm");

// Type steps get smaller, never bigger, and the week has room to step down.
const px = CALENDAR_TYPE.map(step => {
  const named = { "text-2xl": 24, "text-xl": 20, "text-lg": 18, "text-base": 16 };
  const match = /text-\[(\d+)px\]/.exec(step.title);
  return match ? Number(match[1]) : named[step.title.split(" ")[0]];
});
for (let i = 1; i < px.length; i++) assert.ok(px[i] < px[i - 1], `step ${i} is smaller`);
assert.ok(px[SMALLEST_TYPE] >= 15, "never below 15px: it's read across a kitchen");
assert.ok(SMALLEST_TYPE - WEEK_START_STEP >= 3, "a busy week has steps to go down");

// pickRange: forward from the start, then back if there's room.
assert.deepEqual(pickRange([40, 40, 40, 40], 100, 0), [0, 2]);
assert.deepEqual(pickRange([40, 40, 40, 40], 100, 2), [2, 4]);
assert.deepEqual(pickRange([40, 40, 40, 40], 125, 3), [1, 4]);
assert.deepEqual(pickRange([40, 70, 40], 100, 1), [1, 2]);
assert.deepEqual(pickRange([], 100, 0), [0, 0]);
assert.deepEqual(pickRange([40, 40], 100, 5), [0, 2]);

// fitDayRows: all of it when it fits.
assert.deepEqual(fitDayRows({ barHeights: [38], eventHeights: [30, 50], room: 200, moreHeight: 30, start: 0 }), { bars: 1, from: 0, to: 2, hidden: 0 });
// Too much: the "+N more" line's room comes off, bars first but one event always kept.
assert.deepEqual(fitDayRows({ barHeights: [38, 38, 38], eventHeights: [50, 50, 50], room: 150, moreHeight: 30, start: 0 }), { bars: 1, from: 0, to: 1, hidden: 4 });
// Two-line events (taller) count as what they measure.
assert.deepEqual(fitDayRows({ barHeights: [], eventHeights: [30, 54, 30, 54, 30], room: 150, moreHeight: 30, start: 0 }), { bars: 0, from: 0, to: 3, hidden: 2 });
// Today: what's still to come first (start = first not over).
assert.deepEqual(fitDayRows({ barHeights: [], eventHeights: [30, 30, 30, 30, 30], room: 120, moreHeight: 30, start: 3 }), { bars: 0, from: 2, to: 5, hidden: 2 });
// A day with no room for even one event still counts everything.
assert.deepEqual(fitDayRows({ barHeights: [38], eventHeights: [50], room: 40, moreHeight: 30, start: 0 }), { bars: 0, from: 0, to: 0, hidden: 2 });

console.log("kiosk calendar fit: ok");
