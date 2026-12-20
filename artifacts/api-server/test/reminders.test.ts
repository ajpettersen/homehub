import assert from "node:assert/strict";
import {
  ALL_ROTATION_DAYS,
  REMINDER_ROTATION_DAYS,
  nextRotationDate,
  parseReminderInput,
  reminderIsOn,
  rotationDaysOf,
  rotationMaskOf,
  type ReminderInput,
} from "../src/lib/reminders";
import { ROTATION_DAYS } from "../src/lib/schoolCalendar";

const ok = (body: unknown, current: ReminderInput | null = null) => {
  const result = parseReminderInput(body, current);
  assert.ok(result.ok, result.ok ? "" : result.error);
  return result.value;
};
const fails = (body: unknown, current: ReminderInput | null = null) => assert.equal(parseReminderInput(body, current).ok, false);

// School nights: Sunday (1) through Thursday (16).
const schoolNights = 1 | 2 | 4 | 8 | 16;
const repeating = ok({ title: "  Brush   teeth ", time: "19:30", days: schoolNights, familyMemberId: "3" });
assert.equal(repeating.title, "Brush teeth");
assert.equal(repeating.familyMemberId, 3);
assert.equal(repeating.onDate, null);
assert.equal(repeating.enabled, true);

const once = ok({ title: "Library books due", time: "08:00", onDate: "2026-12-10" });
assert.equal(once.days, 0);

fails(null);
fails({ title: "", time: "08:00", days: 1 });
fails({ title: "x".repeat(121), time: "08:00", days: 1 });
fails({ title: "No time", days: 1 });
fails({ title: "Bad time", time: "24:00", days: 1 });
fails({ title: "Bad time", time: "7:30", days: 1 });
fails({ title: "No schedule", time: "08:00" });
fails({ title: "Both", time: "08:00", days: 1, onDate: "2026-12-10" });
fails({ title: "Bad days", time: "08:00", days: 128 });
fails({ title: "Bad date", time: "08:00", onDate: "2026-02-30" });
fails({ title: "Bad member", time: "08:00", days: 1, familyMemberId: -2 });
fails({ title: "Bad enabled", time: "08:00", days: 1, enabled: "yes" });

// PATCH: unsent fields keep their stored values, and switching schedule kind clears the other.
assert.equal(ok({ enabled: false }, repeating).enabled, false);
assert.equal(ok({ time: "20:00" }, repeating).days, schoolNights);
const madeOnce = ok({ onDate: "2026-12-24" }, repeating);
assert.equal(madeOnce.days, 0);
assert.equal(madeOnce.onDate, "2026-12-24");
const madeRepeating = ok({ days: 127 }, once);
assert.equal(madeRepeating.onDate, null);
assert.equal(ok({ familyMemberId: null }, repeating).familyMemberId, null);

// 2026-12-09 is a Wednesday (bit 8); 2026-12-11 is a Friday (bit 32).
assert.equal(reminderIsOn(repeating, "2026-12-09"), true);
assert.equal(reminderIsOn(repeating, "2026-12-11"), false);
assert.equal(reminderIsOn({ ...repeating, enabled: false }, "2026-12-09"), false);
assert.equal(reminderIsOn(once, "2026-12-10"), true);
assert.equal(reminderIsOn(once, "2026-12-09"), false);

// Rotation days (migration 0141): Day 1–6 as a mask, the same six days the school rotation knows.
assert.equal(REMINDER_ROTATION_DAYS, ROTATION_DAYS);
assert.equal(ALL_ROTATION_DAYS, 63);
assert.equal(rotationMaskOf([3]), 4);
assert.equal(rotationMaskOf([1, 4, 4]), 1 | 8);
assert.equal(rotationMaskOf([]), 0);
assert.equal(rotationMaskOf([0]), null);
assert.equal(rotationMaskOf([7]), null);
assert.equal(rotationMaskOf([2.5]), null);
assert.equal(rotationMaskOf(["3"]), null);
assert.equal(rotationMaskOf(4), null);
assert.deepEqual(rotationDaysOf(1 | 8), [1, 4]);
assert.deepEqual(rotationDaysOf(0), []);

const wings = ok({ title: "Wings", time: "07:30", rotationDays: [3], familyMemberId: "4" });
assert.equal(wings.rotationDays, 4);
assert.equal(wings.days, 0);
assert.equal(wings.onDate, null);
assert.equal(repeating.rotationDays, 0, "weekday reminders have no rotation days");
assert.equal(once.rotationDays, 0);
assert.equal(ok({ title: "Days", time: "08:00", days: 1, rotationDays: null }).rotationDays, 0);
assert.equal(ok({ title: "Days", time: "08:00", days: 1, rotationDays: [] }).rotationDays, 0);

// Exactly one kind: weekdays, rotation days or one date.
fails({ title: "Two kinds", time: "08:00", days: 1, rotationDays: [3] });
fails({ title: "Two kinds", time: "08:00", onDate: "2026-12-10", rotationDays: [3] });
fails({ title: "Three kinds", time: "08:00", days: 1, onDate: "2026-12-10", rotationDays: [3] });
fails({ title: "None", time: "08:00", rotationDays: [] });
fails({ title: "Bad day", time: "08:00", rotationDays: [7] });
fails({ title: "Bad day", time: "08:00", rotationDays: [0] });
fails({ title: "Bad day", time: "08:00", rotationDays: 4 });
fails({ title: "Bad day", time: "08:00", rotationDays: ["3"] });

// PATCH: switching to rotation days clears the weekdays or the date, and back again.
const toRotation = ok({ rotationDays: [2, 5] }, repeating);
assert.deepEqual([toRotation.days, toRotation.onDate, toRotation.rotationDays], [0, null, 2 | 16]);
const onceToRotation = ok({ rotationDays: [1] }, once);
assert.deepEqual([onceToRotation.days, onceToRotation.onDate, onceToRotation.rotationDays], [0, null, 1]);
const backToWeekdays = ok({ days: schoolNights }, wings);
assert.deepEqual([backToWeekdays.days, backToWeekdays.rotationDays], [schoolNights, 0]);
const backToOnce = ok({ onDate: "2026-12-24" }, wings);
assert.deepEqual([backToOnce.onDate, backToOnce.rotationDays], ["2026-12-24", 0]);
// The form sends every field: the kinds it isn't using come as 0 / null.
const formSwitch = ok({ days: 0, onDate: null, rotationDays: [6] }, repeating);
assert.deepEqual([formSwitch.days, formSwitch.onDate, formSwitch.rotationDays], [0, null, 32]);
assert.equal(ok({ time: "08:15" }, wings).rotationDays, 4, "unsent rotation days are kept");
fails({ rotationDays: null }, wings);
fails({ rotationDays: [] }, wings);

// On a date only when that date's rotation day (school days only, worked out by the caller) is in the mask.
assert.equal(reminderIsOn(wings, "2026-12-09", 3), true);
assert.equal(reminderIsOn(wings, "2026-12-09", 4), false);
assert.equal(reminderIsOn(wings, "2026-12-09", null), false, "no school or an unknown rotation day: not on");
assert.equal(reminderIsOn({ ...wings, enabled: false }, "2026-12-09", 3), false);
assert.equal(reminderIsOn(wings, "2026-12-13", 3), true, "the weekday doesn't matter, only the rotation day");
assert.equal(reminderIsOn({ ...wings, rotationDays: 1 | 8 }, "2026-12-09", 4), true);
assert.equal(reminderIsOn(wings, "2026-12-09", 9), false);
// A weekday reminder ignores the rotation day; one saved before 0141 reads as rotationDays 0.
assert.equal(reminderIsOn(repeating, "2026-12-09", 3), true);
assert.equal(reminderIsOn({ days: 0, onDate: null, enabled: true }, "2026-12-09", 3), false);

// Voice's "next Day 3": index 0 is today. A rotation day known only on school days.
const week = [2, 3, null, null, 4, 5, 6];
assert.deepEqual(nextRotationDate(3, week, "07:30", "06:00"), { kind: "found", daysAhead: 1 });
assert.deepEqual(nextRotationDate(2, week, "07:30", "06:00"), { kind: "found", daysAhead: 0 }, "today, while it's still ahead");
assert.deepEqual(nextRotationDate(2, week, "07:30", "08:00"), { kind: "not_this_week" }, "today's has passed");
assert.deepEqual(nextRotationDate(2, week, "07:30", "07:30"), { kind: "not_this_week" });
assert.deepEqual(nextRotationDate(2, week, "07:30", null), { kind: "found", daysAhead: 0 });
assert.deepEqual(nextRotationDate(6, week, "07:30", "06:00"), { kind: "found", daysAhead: 6 });
assert.deepEqual(nextRotationDate(1, week, "07:30", "06:00"), { kind: "not_this_week" });
assert.deepEqual(nextRotationDate(3, [null, null, null, null, null, null, null], "07:30", "06:00"), { kind: "unknown" });
assert.deepEqual(nextRotationDate(3, [], "07:30", "06:00"), { kind: "unknown" });

console.log("reminder tests passed");
