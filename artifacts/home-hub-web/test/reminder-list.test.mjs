// Calendar → Reminders leaves out one-time reminders whose day is over (src/lib/reminderSchedule.ts,
// remindersToList), by the browser's local day. Run in Chicago time, where the UTC date is already
// tomorrow from 6 PM.
process.env.TZ = "America/Chicago";
import assert from "node:assert/strict";
const { isPastOneOff, remindersToList } = await import("../src/lib/reminderSchedule.ts");
const { getLocalDateOnly } = await import("../src/lib/dateOnly.ts");

const today = "2026-12-21";
const once = (id, onDate, extra = {}) => ({ id, days: 0, onDate, rotationDays: null, enabled: true, ...extra });
const weekly = { id: "weekly", days: 127, onDate: null, rotationDays: null, enabled: true };
const rotation = { id: "rotation", days: 0, onDate: null, rotationDays: [3], enabled: true };
const olderServer = { id: "older", days: 0b0111110, onDate: null }; // before 0141: no rotationDays at all

// One reminder at a time.
assert.equal(isPastOneOff(once("past", "2026-12-20"), today), true, "yesterday's one-off is over");
assert.equal(isPastOneOff(once("long-ago", "2025-06-01"), today), true);
assert.equal(isPastOneOff(once("today", "2026-12-21"), today), false, "today's stays until the day is over");
assert.equal(isPastOneOff(once("future", "2026-12-24"), today), false);
assert.equal(isPastOneOff(weekly, today), false, "weekday reminders always show");
assert.equal(isPastOneOff(rotation, today), false, "rotation-day reminders always show");
assert.equal(isPastOneOff(olderServer, today), false);
assert.equal(isPastOneOff(once("off", "2026-12-19", { enabled: false }), today), true, "switched off or not, it's over");
assert.equal(isPastOneOff({ ...rotation, onDate: "2026-12-01" }, today), false, "a rotation day wins over a stray date");
assert.equal(isPastOneOff({ ...weekly, onDate: "2026-12-01" }, today), false, "any weekday counts as repeating, as the server's count has it");
assert.equal(isPastOneOff(once("odd", "12/01/2026"), today), false, "a date that isn't YYYY-MM-DD is never hidden");
assert.equal(isPastOneOff(once("past", "2026-12-20"), ""), false, "no day known: nothing hidden");

// The list: order kept, extra fields kept, nothing else dropped.
const all = [once("past", "2026-12-20"), weekly, once("today", "2026-12-21", { title: "Library book" }), rotation, once("future", "2026-12-24"), once("older-past", "2026-11-30")];
const listed = remindersToList(all, today);
assert.deepEqual(listed.map(reminder => reminder.id), ["weekly", "today", "rotation", "future"]);
assert.equal(listed[1].title, "Library book");
assert.equal(all.length, 6, "the list it was given isn't changed");

// Everything left is in the past: an empty list, so the section shows its empty line.
assert.deepEqual(remindersToList([once("a", "2026-12-01"), once("b", "2026-12-20")], today), []);
assert.deepEqual(remindersToList([], today), []);

// The local day, not UTC. 11:55 PM in Chicago on the 21st is already the 22nd in UTC: today's one-off still shows.
const lateEvening = new Date("2026-12-22T05:55:00Z");
assert.equal(lateEvening.toISOString().slice(0, 10), "2026-12-22", "the UTC date has moved on");
assert.equal(getLocalDateOnly(lateEvening), "2026-12-21");
assert.deepEqual(remindersToList([once("tonight", "2026-12-21")], getLocalDateOnly(lateEvening)).map(r => r.id), ["tonight"]);

// Just after midnight (12:05 AM on the 22nd in Chicago): yesterday's falls off, the new day's stays.
const justAfterMidnight = new Date("2026-12-22T06:05:00Z");
assert.equal(getLocalDateOnly(justAfterMidnight), "2026-12-22");
assert.deepEqual(
  remindersToList([once("yesterday", "2026-12-21"), once("new-day", "2026-12-22"), weekly], getLocalDateOnly(justAfterMidnight)).map(r => r.id),
  ["new-day", "weekly"],
);

console.log("reminder list tests passed");
