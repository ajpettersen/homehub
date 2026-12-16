// The app's event details sheet (src/lib/calendarEventDetails.ts). Run in Chicago time.
process.env.TZ = "America/Chicago";
import assert from "node:assert/strict";
const { eventCalendars, eventWhen, leaveBy } = await import("../src/lib/calendarEventDetails.ts");

const base = { calendar: "School", calendars: ["School"], travelMinutes: null };
assert.equal(eventWhen({ ...base, allDay: true, start: "2026-12-18", end: "2026-12-19" }), "Fri, Dec 18 · All day");
assert.equal(eventWhen({ ...base, allDay: true, start: "2026-12-18", end: null }), "Fri, Dec 18 · All day");
assert.equal(eventWhen({ ...base, allDay: true, start: "2026-12-18", end: "2026-12-21" }), "Fri, Dec 18 – Sun, Dec 20", "all-day ends are exclusive");
assert.equal(eventWhen({ ...base, allDay: false, start: "2026-12-18T13:30:00.000Z", end: "2026-12-18T14:30:00.000Z" }), "Fri, Dec 18 · 7:30 AM – 8:30 AM");
assert.equal(eventWhen({ ...base, allDay: false, start: "2026-12-18T13:30:00.000Z", end: null }), "Fri, Dec 18 · 7:30 AM");
assert.equal(eventWhen({ ...base, allDay: false, start: "2026-12-19T00:00:00.000Z", end: "2026-12-19T16:00:00.000Z" }), "Fri, Dec 18, 6:00 PM – Sat, Dec 19, 10:00 AM");
assert.deepEqual(eventCalendars({ ...base, calendar: "School", calendars: ["School", "Emily"] }), ["School", "Emily"]);
assert.deepEqual(eventCalendars({ allDay: true, start: "2026-12-18", end: null, calendar: "Emily" }), ["Emily"], "older servers send no list");
assert.equal(leaveBy({ ...base, allDay: false, start: "2026-12-18T21:30:00.000Z", end: null, travelMinutes: 20 }), "Leave by 3:10 PM");
assert.equal(leaveBy({ ...base, allDay: false, start: "2026-12-18T21:30:00.000Z", end: null }), null);
console.log("calendar event details: ok");
