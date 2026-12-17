// The app's Calendar week view (src/components/calendar/week.ts): it starts at
// today, so days already over fall off, and its pages stay inside the 14 days
// ahead the server reads. Home still lays out the Monday-based week.
import assert from "node:assert/strict";
const { ROLLING_WEEKS, addDays, layoutWeek, mondayOf, rangeLabel, rollingWeekStart } = await import("../src/components/calendar/week.ts");

// Thursday Dec 17, 2026.
const today = "2026-12-17";
assert.equal(rollingWeekStart(today, 0), today, "the week view starts at today");
assert.equal(rollingWeekStart(today, 1), "2026-12-24");
assert.equal(rollingWeekStart(today, 5), "2026-12-24", "never past the last page");
assert.equal(rollingWeekStart(today, -1), today);
assert.equal(ROLLING_WEEKS, 2);
// The last day shown is today + 13: inside the server's 14 days ahead.
assert.equal(addDays(rollingWeekStart(today, ROLLING_WEEKS - 1), 6), addDays(today, 13));
// Across a month and year end.
assert.equal(rollingWeekStart("2026-12-30", 1), "2027-01-06");

const event = (id, start, end, allDay) => ({ id, title: id, start, end, allDay, calendar: "Family" });
const events = [
  event("monday dentist", "2026-12-14T09:00:00", "2026-12-14T10:00:00", false),
  event("grandma", "2026-12-15", "2026-12-19", true), // Tue–Fri, already started
  event("hockey", "2026-12-17T07:00:00", "2026-12-17T08:00:00", false),
  event("concert", "2026-12-23T18:00:00", "2026-12-23T19:00:00", false),
  event("next thursday", "2026-12-24T16:00:00", "2026-12-24T17:00:00", false),
  event("trip", "2026-12-22", "2026-12-27", true), // Tue–Sat, runs past the end
];

const week = layoutWeek(events, rollingWeekStart(today, 0));
assert.deepEqual(week.days, ["2026-12-17", "2026-12-18", "2026-12-19", "2026-12-20", "2026-12-21", "2026-12-22", "2026-12-23"]);
assert.equal(rangeLabel(week.days).replace(/\s/g, " "), "Dec 17 – 23");
assert.ok(!week.timed.flat().some(e => e.id === "monday dentist"), "a day already over isn't shown");
assert.deepEqual(week.timed[0].map(e => e.id), ["hockey"]);
assert.deepEqual(week.timed[6].map(e => e.id), ["concert"]);
assert.ok(!week.timed.flat().some(e => e.id === "next thursday"), "next Thursday is on the second page");
const grandma = week.bars.find(bar => bar.event.id === "grandma");
assert.deepEqual([grandma.from, grandma.to, grandma.openStart, grandma.openEnd], [0, 1, true, false], "a bar that began earlier runs in from the left");
const trip = week.bars.find(bar => bar.event.id === "trip");
assert.deepEqual([trip.from, trip.to, trip.openStart, trip.openEnd], [5, 6, false, true]);

const after = layoutWeek(events, rollingWeekStart(today, 1));
assert.equal(after.days[0], "2026-12-24");
assert.equal(after.days[6], "2026-12-30");
assert.deepEqual(after.timed[0].map(e => e.id), ["next thursday"]);
assert.ok(after.bars.some(bar => bar.event.id === "trip" && bar.openStart && bar.from === 0 && bar.to === 2));

// Home keeps the Monday-based week.
const home = layoutWeek(events, mondayOf(today));
assert.equal(home.days[0], "2026-12-14");
assert.deepEqual(home.timed[0].map(e => e.id), ["monday dentist"]);

console.log("calendar-week: ok");
