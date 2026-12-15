// The app's month view (src/components/calendar/month.ts).
import assert from "node:assert/strict";
const { addMonths, eventsByDay, monthOf, monthWeeks } = await import("../src/components/calendar/month.ts");

assert.equal(monthOf("2026-12-15"), "2026-12");
assert.equal(addMonths("2026-12", 1), "2027-01");
assert.equal(addMonths("2027-01", -1), "2026-12");
assert.equal(addMonths("2026-11", 2), "2027-01");

// December 2026 starts on a Tuesday: the grid starts Monday Nov 30 and ends Sunday Jan 3.
const december = monthWeeks("2026-12");
assert.equal(december.length, 5);
assert.equal(december[0][0], "2026-11-30");
assert.equal(december[4][6], "2027-01-03");
assert.ok(december.every(week => week.length === 7));
// February 2027 starts on a Monday and has exactly four weeks.
assert.equal(monthWeeks("2027-02").length, 4);
assert.equal(monthWeeks("2027-02")[0][0], "2027-02-01");

const days = december.flat();
const event = (id, start, end, allDay) => ({ id, title: id, start, end, allDay, calendar: "Family" });
const byDay = eventsByDay([
  event("trip", "2026-12-23", "2026-12-26", true), // all-day, end exclusive: 23, 24, 25
  event("dentist", "2026-12-15T15:00:00", "2026-12-15T16:00:00", false),
  event("school", "2026-12-15", "2026-12-16", true),
  event("before", "2026-11-01", "2026-11-02", true),
  event("spill", "2026-11-29", "2026-12-02", true), // starts before the grid
], days);
assert.deepEqual(byDay.get("2026-12-23").map(e => e.id), ["trip"]);
assert.deepEqual(byDay.get("2026-12-25").map(e => e.id), ["trip"]);
assert.deepEqual(byDay.get("2026-12-26"), []);
assert.deepEqual(byDay.get("2026-12-15").map(e => e.id), ["school", "dentist"], "all-day first");
assert.deepEqual(byDay.get("2026-11-30").map(e => e.id), ["spill"]);
assert.deepEqual(byDay.get("2026-12-01").map(e => e.id), ["spill"]);
assert.ok(![...byDay.values()].flat().some(e => e.id === "before"));

console.log("calendar-month: ok");
