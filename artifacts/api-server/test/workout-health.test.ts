// Workouts → Health numbers and the "mark your workout" reminder's rules
// (lib/workoutHealthMath.ts, lib/workoutReminderRules.ts). No database.
import assert from "node:assert/strict";
import { healthRangeStart, mondayOf, workoutHealth, workoutMinutes, workoutType, type HealthWorkout } from "../src/lib/workoutHealthMath";
import { pushedDate, reminderBody, reminderDue, REMIND_AT_PATTERN, isWorkoutAnswer } from "../src/lib/workoutReminderRules";

const today = "2026-12-16"; // a Wednesday
assert.equal(mondayOf(today), "2026-12-14");
assert.equal(mondayOf("2026-12-14"), "2026-12-14");
assert.equal(mondayOf("2026-12-20"), "2026-12-14");
assert.equal(healthRangeStart(today), "2026-09-28"); // 11 weeks before this Monday comes before Dec 1

let next = 1;
function w(date: string, status: string, extra: Partial<HealthWorkout> = {}): HealthWorkout {
  return { id: next++, date, status, planned: true, together: false, title: "Upper body", durationMinutes: 30, exercises: [], ...extra };
}
const bench = { muscleGroups: ["chest"], sets: 3, reps: 10, weightLbs: 100, durationSeconds: null };
const run = { muscleGroups: ["cardio"], sets: 1, reps: null, weightLbs: null, durationSeconds: 1200 };
const stretch = { muscleGroups: ["mobility"], sets: 2, reps: null, weightLbs: null, durationSeconds: 60 };

// Type: by exercises (majority, ties to strength), else by title.
assert.equal(workoutType({ title: "x", exercises: [bench, run] }), "strength");
assert.equal(workoutType({ title: "x", exercises: [run, run, bench] }), "cardio");
assert.equal(workoutType({ title: "x", exercises: [stretch, stretch, bench] }), "mobility");
assert.equal(workoutType({ title: "Morning run", exercises: [] }), "cardio");
assert.equal(workoutType({ title: "Yoga flow", exercises: [] }), "mobility");
assert.equal(workoutType({ title: "Pickleball", exercises: [] }), "other");
assert.equal(workoutType({ title: "Rowing machine", exercises: [] }), "cardio");
// Minutes: its own length, else timed exercises × sets.
assert.equal(workoutMinutes({ durationMinutes: 45, exercises: [run] }), 45);
assert.equal(workoutMinutes({ durationMinutes: null, exercises: [run, stretch] }), 22);

const workouts: HealthWorkout[] = [
  // This week
  w("2026-12-14", "completed", { exercises: [bench], together: true }),
  w("2026-12-15", "skipped"),
  w("2026-12-15", "scheduled"), // missed (yesterday, never marked)
  w("2026-12-16", "scheduled"), // today, still to do
  w("2026-12-18", "scheduled", { title: "Run", durationMinutes: null, exercises: [run] }),
  // Earlier this month, last week
  w("2026-12-08", "completed", { title: "Run", durationMinutes: 25, exercises: [] }),
  w("2026-12-10", "completed", { planned: false, title: "Yoga", durationMinutes: 20 }),
  // Two weeks before, a gap, then older
  w("2026-12-01", "completed"),
  w("2026-11-17", "completed"),
];
const health = workoutHealth({
  today,
  workouts,
  moves: [{ workoutId: 99, fromDate: "2026-12-14" }, { workoutId: 98, fromDate: "2026-12-03" }, { workoutId: 97, fromDate: "2026-11-20" }],
});
assert.equal(health.weekStart, "2026-12-14");
assert.equal(health.monthStart, "2026-12-01");
assert.deepEqual(
  { done: health.week.done, skipped: health.week.skipped, moved: health.week.moved, missed: health.week.missed, toDo: health.week.toDo, together: health.week.together, minutes: health.week.minutes },
  { done: 1, skipped: 1, moved: 1, missed: 1, toDo: 2, together: 1, minutes: 30 },
);
assert.deepEqual(health.week.byType, [{ type: "strength", sessions: 1, minutes: 30, sets: 3, volumeLbs: 3000 }]);
assert.equal(health.month.done, 4);
assert.equal(health.month.moved, 2);
assert.equal(health.month.minutes, 30 + 25 + 20 + 30);
// Dec 1 "Upper body" has no exercises and no telling title: other.
assert.deepEqual(health.month.byType.map(row => row.type), ["strength", "cardio", "mobility", "other"]);
// Streaks: weeks of Dec 14, Dec 7, Nov 30 in a row; Nov 23 empty breaks it.
assert.equal(health.streaks.weeks, 3);
assert.equal(health.streaks.bestWeeks, 3);
// Done in a row: the newest planned one (Dec 15) was missed → 0. Today's open one doesn't count.
assert.equal(health.streaks.doneInARow, 0);
assert.equal(health.trend.length, 12);
assert.equal(health.trend.at(-1)!.weekStart, "2026-12-14");
assert.equal(health.trend.at(-1)!.done, 1);
assert.equal(health.trend.at(-1)!.skipped, 1);
assert.equal(health.trend.at(-2)!.done, 2);
assert.equal(health.hasData, true);

// Done in a row counts back until a skip; moves don't break it; logged-only ones don't count.
{
  const run3 = [
    w("2026-12-16", "scheduled"),
    w("2026-12-15", "completed"),
    w("2026-12-14", "completed"),
    w("2026-12-12", "completed", { planned: false }),
    w("2026-12-11", "completed"),
    w("2026-12-09", "skipped"),
    w("2026-12-08", "completed"),
  ];
  assert.equal(workoutHealth({ today, workouts: run3, moves: [] }).streaks.doneInARow, 3);
}
// This week with nothing done yet still keeps last week's streak.
{
  const lastWeekOnly = [w("2026-12-09", "completed"), w("2026-12-02", "completed"), w("2026-12-16", "scheduled")];
  const result = workoutHealth({ today, workouts: lastWeekOnly, moves: [] });
  assert.equal(result.streaks.weeks, 2);
}
// Nothing at all.
{
  const empty = workoutHealth({ today, workouts: [], moves: [] });
  assert.equal(empty.hasData, false);
  assert.equal(empty.week.done, 0);
  assert.equal(empty.streaks.weeks, 0);
  assert.deepEqual(empty.week.byType, []);
}

// Reminder rules
assert.equal(reminderDue("18:59", "19:00"), false);
assert.equal(reminderDue("19:00", "19:00"), true);
assert.equal(reminderDue("23:29", "19:00"), true);
assert.equal(reminderDue("23:30", "19:00"), false);
assert.ok(REMIND_AT_PATTERN.test("05:00") && REMIND_AT_PATTERN.test("22:59") && REMIND_AT_PATTERN.test("19:30"));
assert.ok(!REMIND_AT_PATTERN.test("04:59") && !REMIND_AT_PATTERN.test("23:00") && !REMIND_AT_PATTERN.test("7:00") && !REMIND_AT_PATTERN.test("19:60"));
assert.ok(isWorkoutAnswer("done") && isWorkoutAnswer("skipped") && isWorkoutAnswer("pushed"));
assert.ok(!isWorkoutAnswer("dismissed") && !isWorkoutAnswer(undefined));
assert.equal(reminderBody("Upper body"), "Upper body: done, skipped or pushed to another day?");
assert.equal(reminderBody("   "), "Did you do today's workout?");
assert.ok(reminderBody("x".repeat(200)).length < 110);
// Pushed: tomorrow by default; a picked day from today to 14 days out, not the day it's on.
assert.equal(pushedDate(today, today), "2026-12-17");
assert.equal(pushedDate(today, "2026-12-14"), "2026-12-17");
assert.equal(pushedDate(today, "2026-12-17"), null); // already tomorrow and no day picked
assert.equal(pushedDate(today, today, "2026-12-20"), "2026-12-20");
assert.equal(pushedDate(today, "2026-12-14", today), today);
assert.equal(pushedDate(today, today, today), null);
assert.equal(pushedDate(today, today, "2026-12-30"), "2026-12-30");
assert.equal(pushedDate(today, today, "2026-12-31"), null);
assert.equal(pushedDate(today, today, "2026-12-15"), null);
assert.equal(pushedDate(today, today, "2026-02-30"), null);
assert.equal(pushedDate(today, today, 5), null);
// Year end
assert.equal(pushedDate("2026-12-31", "2026-12-31"), "2027-01-01");

console.log("workout health: ok");
