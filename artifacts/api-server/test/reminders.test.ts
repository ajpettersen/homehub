import assert from "node:assert/strict";
import { parseReminderInput, reminderIsOn, type ReminderInput } from "../src/lib/reminders";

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

console.log("reminder tests passed");
