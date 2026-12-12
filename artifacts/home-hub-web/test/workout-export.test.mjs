import assert from "node:assert/strict";
import { workoutWeekText } from "../src/lib/workoutExport.ts";

const aj = { id: "1", name: "AJ" };
const emily = { id: "2", name: "Emily" };
const base = { notes: null, durationMinutes: null, exercises: [] };

const text = workoutWeekText({
  weekStart: "2026-12-07",
  today: "2026-12-10",
  people: ["AJ", "Emily"],
  workouts: [
    { ...base, id: "a", title: "Upper body", workoutDate: "2026-12-07", scheduledDate: "2026-12-07", sessionStatus: "completed", sessionKind: "weekly_plan", durationMinutes: 45, participants: [aj, emily],
      exercises: [{ name: "Bench press", sets: 3, reps: 10, weightLbs: 135 }, { name: "Plank", durationSeconds: 90, notes: "keep\nhips level" }] },
    { ...base, id: "b", title: "Run", workoutDate: "2026-12-08", scheduledDate: "2026-12-08", sessionStatus: "scheduled", sessionKind: "weekly_plan", participants: [aj] },
    { ...base, id: "c", title: "Yoga", workoutDate: "2026-12-12", scheduledDate: "2026-12-12", sessionStatus: "scheduled", sessionKind: "weekly_plan", participants: [emily] },
    { ...base, id: "d", title: "Pickup basketball", workoutDate: "2026-12-09", scheduledDate: null, sessionStatus: "completed", sessionKind: "ad_hoc", participants: [aj], notes: "  great   game " },
    { ...base, id: "e", title: "Swim", workoutDate: "2026-12-11", scheduledDate: "2026-12-11", sessionStatus: "skipped", sessionKind: "weekly_plan", participants: [emily] },
  ],
});

const lines = text.split("\n");
assert.equal(lines[0], "My workouts from HomeHub, Mon Dec 7 – Sun Dec 13, 2026");
assert.equal(lines[1], "People: AJ, Emily");
assert.ok(text.includes("  - [done] Upper body (AJ + Emily, together, 45 min)"));
assert.ok(text.includes("    - Bench press: 3 × 10 @ 135 lb"));
assert.ok(text.includes("    - Plank: 1 min 30 s (keep hips level)"));
assert.ok(text.includes("  - [planned, not checked off] Run (AJ)"));
assert.ok(text.includes("  - [planned] Yoga (Emily)"));
assert.ok(text.includes("  - [logged] Pickup basketball (AJ)"));
assert.ok(text.includes("    Notes: great game"));
assert.ok(text.includes("  - [skipped] Swim (Emily)"));
assert.ok(text.includes("Thu Dec 10 (today)\n  - Rest / nothing planned"));
assert.equal(lines.at(-1), "Done 1 of 4 planned workouts, plus 1 extra logged.");
// Every day of the week appears once, in order.
const days = lines.filter(line => /^(Mon|Tue|Wed|Thu|Fri|Sat|Sun) /.test(line)).map(line => line.slice(0, 3));
assert.deepEqual(days, ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"]);

const empty = workoutWeekText({ weekStart: "2026-12-28", today: null, people: [], workouts: [] });
assert.ok(empty.startsWith("My workouts from HomeHub, Mon Dec 28 – Sun Jan 3, 2027\n\n"));
assert.ok(empty.endsWith("No planned workouts."));

console.log("workout export tests passed");
