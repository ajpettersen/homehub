// The gym screen's rules (src/lib/gymScreen.ts): how an exercise reads, how workout cards are laid out,
// when the screen rests and where a tap wakes it, and how often a touch tells the server.
import assert from "node:assert/strict";
import {
  CARD_GAP, GYM_REST_AFTER_MS, STILL_HERE_EVERY_MS, cardGrid, durationText, exerciseParts, gymRoomsLabel, gymWorkoutOf, localDate, peopleText, restDue,
  stillHereWhen, todaysWorkouts, wakeTab, workoutClock, workoutScreenOrder, workoutTimeText,
} from "../src/lib/gymScreen.ts";

// ── an exercise's line: only what's set, in a fixed order ──
const none = { sets: null, reps: null, weightLbs: null, durationSeconds: null };
assert.deepEqual(exerciseParts(none), [], "nothing set: no line");
assert.deepEqual(exerciseParts({ ...none, sets: 3, reps: 10, weightLbs: 135 }), ["3 × 10", "135 lb"]);
assert.deepEqual(exerciseParts({ ...none, sets: 1 }), ["1 set"]);
assert.deepEqual(exerciseParts({ ...none, sets: 4 }), ["4 sets"]);
assert.deepEqual(exerciseParts({ ...none, reps: 12 }), ["12 reps"]);
assert.deepEqual(exerciseParts({ ...none, weightLbs: 22.5 }), ["22.5 lb"]);
assert.deepEqual(exerciseParts({ ...none, sets: 3, durationSeconds: 45 }), ["3 sets", "45 sec"]);
assert.deepEqual(exerciseParts({ sets: 0, reps: -1, weightLbs: Number.NaN, durationSeconds: 0 }), [], "zero, negative and NaN are unset");
assert.equal(durationText(45), "45 sec");
assert.equal(durationText(60), "1 min");
assert.equal(durationText(90), "1:30");
assert.equal(durationText(600), "10 min");
assert.equal(durationText(3600), "1 h");
assert.equal(durationText(3900), "1 h 5 min");

// ── Harper's time of day, in the screen's words ──
assert.match(workoutTimeText("06:30", "en-US"), /^6:30\s?AM$/);
assert.match(workoutTimeText("18:05:00", "en-US"), /^6:05\s?PM$/);
assert.equal(workoutTimeText(null), null);
assert.equal(workoutTimeText("24:00"), null);
assert.equal(workoutTimeText("soon"), null);

// ── whose workouts, for the rest-day line ──
assert.equal(peopleText([]), "");
assert.equal(peopleText([{ name: "AJ Pettersen" }]), "AJ");
assert.equal(peopleText([{ name: "AJ" }, { name: "Emily" }]), "AJ or Emily");
assert.equal(peopleText([{ name: "AJ" }, { name: "Emily" }, { name: "Sam" }], "&"), "AJ, Emily & Sam");

// The music rooms' name, as the kitchen names rooms played together (and the server's placeLabel).
assert.equal(gymRoomsLabel([]), null);
assert.equal(gymRoomsLabel(["Sport Court"]), "Sport Court");
assert.equal(gymRoomsLabel(["Sport Court", "Sport Court 2"]), "Sport Court and Sport Court 2");
assert.equal(gymRoomsLabel(["Sport Court", "Sport Court 2", "Gym"]), "Sport Court + 2 more");

// ── cards: side by side while each keeps 340 px, stacked on a tall screen, the rest paged ──
assert.deepEqual(cardGrid(0, 1200, 600), { cols: 1, rows: 1 });
assert.deepEqual(cardGrid(2, 1280 - 32, 560), { cols: 2, rows: 1 }, "the Tab M8 in landscape: AJ's and Emily's side by side");
assert.deepEqual(cardGrid(2, 853 - 32, 330), { cols: 2, rows: 1 }, "an 8 inch screen at 1.5x still fits two");
assert.deepEqual(cardGrid(4, 1440, 600), { cols: 3, rows: 1 }, "at most three across; the fourth pages");
assert.deepEqual(cardGrid(1, 1440, 600), { cols: 1, rows: 1 }, "one workout gets the whole width");
assert.deepEqual(cardGrid(2, 600, 900), { cols: 1, rows: 2 }, "portrait: stacked");
assert.deepEqual(cardGrid(3, 600, 900), { cols: 1, rows: 2 }, "portrait: two stacked, the third pages");
assert.deepEqual(cardGrid(3, 600, 500), { cols: 1, rows: 1 }, "too short to stack");
assert.equal(CARD_GAP, 16);

// ── resting and waking ──
assert.equal(GYM_REST_AFTER_MS, 10 * 60_000, "the same ten minutes as the server's unlock");
assert.equal(restDue(0, GYM_REST_AFTER_MS - 1), false);
assert.equal(restDue(0, GYM_REST_AFTER_MS), true);
assert.equal(wakeTab({ locked: false, workoutsToday: 2 }), "workouts", "open, with a workout today: the workouts");
assert.equal(wakeTab({ locked: false, workoutsToday: 0 }), "music", "a rest day: music");
assert.equal(wakeTab({ locked: true, workoutsToday: 2 }), "music", "locked: music (open to anyone)");

// ── "still here": at most every 20 seconds, the last touch never lost ──
assert.equal(STILL_HERE_EVERY_MS, 20_000);
assert.equal(stillHereWhen(0, 20_000), "now");
assert.equal(stillHereWhen(10_000, 15_000), 15_000, "five seconds after the last send: once more in fifteen");
assert.equal(stillHereWhen(0, 1_000_000), "now");

// ── the preview picks today's workouts the way the server does (api-server test/gym-screen.test.ts has the same order) ──
const at = minutes => new Date(Date.UTC(2026, 11, 23, 0, minutes)).toISOString();
const ordered = workoutScreenOrder([
  { id: "3", createdAt: at(1), scheduledTime: null },
  { id: "5", createdAt: at(2), scheduledTime: null },
  { id: "7", createdAt: at(3), scheduledTime: "06:30:00" },
  { id: "9", createdAt: at(4), scheduledTime: "05:45" },
  { id: "4", createdAt: at(2), scheduledTime: null },
]).map(row => row.id);
assert.deepEqual(ordered, ["9", "7", "3", "4", "5"], "by time of day, then as added (then by id)");
// The server test's own case (api-server test/gym-screen.test.ts), so the two orders can't drift apart.
const serverAt = minutes => new Date(Date.UTC(2026, 11, 23, 6, minutes)).toISOString();
assert.deepEqual(workoutScreenOrder([
  { id: 5, createdAt: serverAt(1), scheduledTime: null },
  { id: 3, createdAt: serverAt(2), scheduledTime: "17:30" },
  { id: 9, createdAt: serverAt(0), scheduledTime: "06:15:00" },
  { id: 4, createdAt: serverAt(3), scheduledTime: "not a time" },
  { id: 7, createdAt: serverAt(4), scheduledTime: "06:15" },
]).map(row => row.id), [9, 7, 3, 5, 4]);
assert.equal(workoutClock("06:15:00"), "06:15");
assert.equal(workoutClock("24:00"), null);
assert.equal(workoutClock(null), null);

const aj = { id: "1", name: "AJ", color: "blue" }, emily = { id: "2", name: "Emily", color: "rose" }, kid = { id: "3", name: "Holden", color: "green" };
const workout = (id, extra) => ({
  id, title: `Workout ${id}`, participants: [aj], workoutDate: null, scheduledDate: "2026-12-23", scheduledTime: null,
  sessionStatus: "scheduled", durationMinutes: 45, createdAt: at(Number(id)), ...extra,
});
const all = [
  workout("1"),
  workout("2", { participants: [emily], scheduledTime: "06:00" }),
  workout("3", { scheduledDate: "2026-12-24" }),
  workout("4", { sessionStatus: "cancelled" }),
  workout("5", { participants: [kid] }),
  workout("6", { scheduledDate: null, workoutDate: "2026-12-23", sessionStatus: "completed" }),
  workout("7", { participants: [kid, emily] }),
];
assert.deepEqual(todaysWorkouts(all, ["1", "2"], "2026-12-23").map(w => w.id), ["2", "1", "6", "7"],
  "today's, not cancelled, with one of the screen's people (a logged one too), in the screen's order");
assert.equal(todaysWorkouts(Array.from({ length: 20 }, (_, i) => workout(String(i + 10))), ["1"], "2026-12-23").length, 12, "at most 12");
const shaped = gymWorkoutOf({ ...workout("6", { scheduledDate: null, workoutDate: "2026-12-23", sessionStatus: "completed", scheduledTime: "07:05:00" }),
  exercises: [{ id: 8, name: "Squat", sets: 3, reps: 5, weightLbs: 185, durationSeconds: null, notes: "Slow down" }] });
assert.equal(shaped.planned, false, "a logged workout isn't checked off here");
assert.equal(shaped.done, true);
assert.equal(shaped.scheduledTime, "07:05");
assert.deepEqual(shaped.exercises, [{ id: "8", name: "Squat", sets: 3, reps: 5, weightLbs: 185, durationSeconds: null, notes: "Slow down" }]);
assert.equal(gymWorkoutOf(workout("1")).planned, true);
assert.equal(localDate(new Date(2026, 0, 5, 23, 30)), "2026-01-05");

console.log("kiosk gym tests passed");
