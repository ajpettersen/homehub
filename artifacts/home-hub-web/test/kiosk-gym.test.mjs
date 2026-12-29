// The gym screen's rules (src/lib/gymScreen.ts): how an exercise reads, which tab a workout is on (Workout or
// Run) and which tab opens, when the screen rests and where a tap wakes it, and how often a touch tells the server. And what the
// preview in the app makes of its reads (src/lib/gymPreview.ts).
import assert from "node:assert/strict";
import { PAD_SETTLE_MS, WEIGHT_PAD, padSaveReady, shownBest, weightRemovalLabel, weightInitials, weightOf, weightText } from "../src/lib/gymScreen.ts";
import { GymPreviewNotAdmin, loadGymPreview } from "../src/lib/gymPreview.ts";
import {
  GYM_KINDS, GYM_REST_AFTER_MS, MUSIC_ROOMS_UNREACHABLE, STILL_HERE_EVERY_MS,   defaultKind, durationText, exerciseLine, exerciseParts, gymActivePlace, gymBarPlaces, gymRoomsLabel, gymWorkoutOf, kindsToday, localDate,
  gymWeatherOf, musicRoomsFailure, peopleText, restDue, shownKind, stillHereWhen, todaysWorkouts, wakeTab, workoutClock, workoutKind,
  workoutScreenOrder, workoutTimeText, workoutsOfKind,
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
// Drawn, a number stays with its unit and a line never starts with the dot.
assert.equal(exerciseLine(["3 × 10", "22.5 lb", "1 h 5 min"]), "3\u00a0×\u00a010\u00a0· 22.5\u00a0lb\u00a0· 1\u00a0h 5\u00a0min");
assert.equal(exerciseLine(["4 sets", "0:45"]), "4\u00a0sets\u00a0· 0:45");
assert.equal(exerciseLine([]), "");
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
// Settings → Screens when the rooms to tick don't come back: one plain sentence, never the server's "Internal
// server error" (Sonos not connected or needing a reconnect come back as a `problem`, with their own lines).
assert.equal(MUSIC_ROOMS_UNREACHABLE, "Couldn't reach Sonos just now. Try again in a minute.");
assert.equal(musicRoomsFailure(500, "Internal server error"), MUSIC_ROOMS_UNREACHABLE);
assert.equal(musicRoomsFailure(503), MUSIC_ROOMS_UNREACHABLE);
assert.equal(musicRoomsFailure(null), MUSIC_ROOMS_UNREACHABLE, "no answer at all");
assert.equal(musicRoomsFailure(200), MUSIC_ROOMS_UNREACHABLE, "an answer with no rooms in it");
assert.equal(musicRoomsFailure(404, " "), MUSIC_ROOMS_UNREACHABLE);
assert.equal(musicRoomsFailure(403, "Only a household admin can change the screens."), "Only a household admin can change the screens.", "a refusal in the server's words");

// ── a tab per kind: Workout and Run, by a fixed word rule ──
const AJ = { id: "1", name: "AJ Pettersen", color: null };
const EMILY = { id: "2", name: "Emily", color: null };
const ex = (name, notes = null) => ({ id: name, name, sets: 3, reps: 10, weightLbs: null, durationSeconds: null, notes });
const strength = { id: "101", title: "Full body strength", done: false, participants: [AJ], exercises: ["Goblet squat", "Dumbbell bench press", "Romanian deadlift", "Plank"].map(name => ex(name)) };
const run = { id: "102", title: "Easy run", done: false, participants: [AJ], exercises: ["Warm-up walk", "Easy run, 3 miles", "Strides", "Cool-down walk"].map(name => ex(name)) };
const kind = (title, names = []) => workoutKind({ title, exercises: names.map(name => ex(name)) });
assert.equal(workoutKind(strength), "workout");
assert.equal(workoutKind(run), "run");
for (const title of ["Easy run", "Long Run", "Tempo 5K", "Treadmill intervals", "Morning jog", "3 miles easy", "Track sprints", "Running drills"]) {
  assert.equal(kind(title), "run", `${title}: a run by its title`);
}
for (const title of ["Full body strength", "Bike intervals + mobility", "Upper body push", "Core", "Yoga", "Leg day"]) {
  assert.equal(kind(title), "workout", `${title}: not a run`);
}
assert.equal(kind("Bike sprints"), "workout", "sprints on a bike aren't a run");
assert.equal(kind("Runner's stretch"), "workout", "whole words only");
assert.equal(kind("Run + strength", ["Easy run, 2 miles", "Squat", "Bench press", "Row"]), "workout", "both in the title: the exercises decide (mostly lifting)");
assert.equal(kind("Run + core", ["Warm-up walk", "Easy run, 3 miles", "Plank"]), "run", "both in the title: the exercises decide (mostly running)");
assert.equal(kind("Tuesday", ["Warm-up jog", "Tempo mile", "Cool-down jog"]), "run", "an untitled run by its exercises");
assert.equal(kind("Tuesday", ["Treadmill warm-up", "Squat", "Lunges", "Deadlift"]), "workout", "a treadmill warm-up doesn't make a lifting day a run");
assert.equal(kind("Morning walk"), "workout", "a walk isn't a run");
assert.equal(kind("Monday"), "workout", "nothing to go on: a workout");

// Today's kinds in tab order, and on each tab all of that kind's workouts, everyone's, in the server's order.
const emilyStrength = { ...strength, id: "103", title: "Upper body push", participants: [EMILY] };
const emilyRun = { ...run, id: "104", title: "Tempo 5K", participants: [EMILY] };
const ids = workouts => workouts.map(workout => workout.id);
assert.deepEqual(GYM_KINDS, ["workout", "run"]);
assert.deepEqual(kindsToday([]), []);
assert.deepEqual(kindsToday([strength, run]), ["workout", "run"], "today's real day: AJ's workout and his run");
assert.deepEqual(kindsToday([run, strength]), ["workout", "run"], "always Workout then Run, whichever is first");
assert.deepEqual(kindsToday([run, emilyRun]), ["run"], "a day with only runs: only Run");
assert.deepEqual(kindsToday([strength]), ["workout"]);
assert.deepEqual(ids(workoutsOfKind([strength, emilyStrength, run, emilyRun], "workout")), ["101", "103"], "both people's strength workouts on one tab, not a tab each");
assert.deepEqual(ids(workoutsOfKind([run, strength, emilyRun, emilyStrength], "run")), ["102", "104"], "in the server's order");
assert.deepEqual(workoutsOfKind([strength], "run"), []);

// Which tab opens: the kind of the first not done yet in the server's order, else the first's; the one picked
// while today still has a workout of its kind.
const done = workout => ({ ...workout, done: true });
assert.equal(defaultKind([]), null);
assert.equal(defaultKind([strength, run]), "workout");
assert.equal(defaultKind([done(strength), run]), "run", "the strength workout is checked off: Run");
assert.equal(defaultKind([done(strength), done(run)]), "workout", "everything done: the first's");
assert.equal(defaultKind([done(strength), emilyStrength, run]), "workout", "Emily's strength workout is still to do");
assert.equal(shownKind([strength, run], null), "workout", "nothing picked: the default");
assert.equal(shownKind([strength, run], "run"), "run", "Run, picked by its tab");
assert.equal(shownKind([done(strength), run], "workout"), "workout", "checked off while it's on screen: it stays");
assert.equal(shownKind([strength], "run"), "workout", "Harper took the run away: the default");
assert.equal(shownKind([], "run"), null);

// The bar, built in one place: Workout and Run (only those today has), else the one Workouts; then Music.
assert.deepEqual(gymBarPlaces(["workout", "run"]), [{ id: "workout", label: "Workout" }, { id: "run", label: "Run" }, { id: "music", label: "Music" }]);
assert.deepEqual(gymBarPlaces(["run"]).map(place => place.label), ["Run", "Music"], "only runs today: no Workout tab");
assert.deepEqual(gymBarPlaces(["workout"]).map(place => place.label), ["Workout", "Music"]);
assert.deepEqual(gymBarPlaces([]).map(place => place.label), ["Workouts", "Music"], "locked, loading or none today: one Workouts tab");
for (const kinds of [[], ["workout"], ["run"], ["workout", "run"]]) {
  for (const place of gymBarPlaces(kinds)) assert.match(place.label, /^\S+$/, `${place.label}: one word, like every tab`);
}
assert.equal(gymActivePlace("music", ["workout", "run"], "run"), "music");
assert.equal(gymActivePlace("workouts", ["workout", "run"], "run"), "run", "the kind on screen is lit");
assert.equal(gymActivePlace("workouts", [], null), "workouts", "locked: the one Workouts tab");

// ── resting and waking ──
assert.equal(GYM_REST_AFTER_MS, 10 * 60_000, "the same ten minutes as the server's unlock");
assert.equal(restDue(0, GYM_REST_AFTER_MS - 1), false);
assert.equal(restDue(0, GYM_REST_AFTER_MS), true);
// The Workout tab whenever anyone has a workout on it today, else Run, else Music. The screen passes the kinds that
// can open: none of the parents' while locked, and Workout whenever a kid has one (lib/gymKids.ts kindsWithKids).
assert.deepEqual(wakeTab(["workout", "run"]), { tab: "workouts", kind: "workout" }, "a workout and a run: Workout");
assert.deepEqual(wakeTab(["workout"]), { tab: "workouts", kind: "workout" }, "a workout (a parent's or a kid's): Workout");
assert.deepEqual(wakeTab(["run"]), { tab: "workouts", kind: "run" }, "only a run: Run");
assert.deepEqual(wakeTab([]), { tab: "music", kind: null }, "a rest day, or locked with no kid's workout: Music");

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

// ── the preview's reads: only Settings' list of screens refusing means "not a household admin" ──
{
  const day = localDate();
  const legs = { ...workout("21"), scheduledDate: day, title: "Legs" };
  const bodies = {
    "/api/household/kiosk-screens": { screens: [{ id: "gym-1", role: "workout", memberIds: [1], gym: { pinSet: true, musicRooms: [{ id: "R1", name: "Sport Court" }] } }] },
    "/api/family-members": [{ id: 1, name: "AJ", role: "parent", color: "blue" }, { id: 3, name: "Holden", role: "child", color: "green" }],
    "/api/household/kiosk-background": { background: "seasonal", photoVersion: null },
    "/api/household/theme": { theme: "ocean" },
    "/api/household/kiosk-clock-font": { font: "rounded" },
    "/api/workout-sessions": [legs],
    "/api/workouts/21": { ...legs, exercises: [{ id: 8, name: "Squat", sets: 3, reps: 5, weightLbs: 185, durationSeconds: null, notes: null }] },
  };
  const asked = [];
  // `answer`: a status for a path (anything else answers 200 with its body above).
  const app = (answer = {}) => async (url, init) => {
    asked.push([url, init.credentials, init.cache]);
    const status = answer[url.split("?")[0]] ?? 200;
    if (status !== 200) return Response.json({ error: status === 403 ? "Workouts are for parents' own accounts" : "Internal server error" }, { status });
    return Response.json(bodies[url.split("?")[0]] ?? null);
  };
  const exercises = data => data.today.workouts.map(w => [w.id, w.exercises.map(e => e.name)]);

  // A parent: today's workout with its exercises, the screen's look, PIN and rooms.
  let data = await loadGymPreview(null, false, app());
  assert.deepEqual(exercises(data), [["21", ["Squat"]]]);
  assert.deepEqual([data.pinSet, data.room, data.look.theme, data.look.clockFont, data.look.display.themeMode], [true, "Sport Court", "ocean", "rounded", "light"]);
  assert.deepEqual(data.today.people.map(p => p.name), ["AJ"], "the screen's people");
  assert.ok(asked.some(([url]) => url === `/api/workout-sessions?weekStart=${day}`));
  assert.ok(asked.every(([, credentials, cache]) => credentials === "include" && cache === "no-store"));

  // A household admin who isn't a parent (workouts are parents' own: 403 on both workout reads): the
  // preview still shows, with no workouts, its own PIN and rooms, and the look.
  data = await loadGymPreview(null, true, app({ "/api/workout-sessions": 403, "/api/workouts/21": 403 }));
  assert.deepEqual(data.today.workouts, [], "no workouts to show");
  assert.deepEqual([data.pinSet, data.room, data.look.theme, data.look.display.themeMode], [true, "Sport Court", "ocean", "dark"]);
  // The list loads but one workout's details are refused: as the list has it.
  data = await loadGymPreview(null, false, app({ "/api/workouts/21": 403 }));
  assert.deepEqual(exercises(data), [["21", []]]);
  // Settings' list of screens refused: the one "not a household admin".
  await assert.rejects(loadGymPreview(null, false, app({ "/api/household/kiosk-screens": 403 })), GymPreviewNotAdmin);
  // Any other refusal or failure never says that: the default look, and the workouts as they are.
  data = await loadGymPreview(null, false, app({ "/api/household/theme": 403, "/api/household/kiosk-background": 500, "/api/family-members": 403 }));
  assert.deepEqual([data.look.theme, data.look.background, data.today.people.length, data.pinSet], [null, null, 0, true]);
  data = await loadGymPreview(null, false, app({ "/api/household/kiosk-screens": 500 }));
  assert.deepEqual([data.pinSet, data.room, exercises(data)], [false, null, [["21", ["Squat"]]]], "no screen: every parent's workouts");
}

// The resting screen's weather (GET /api/kiosk/gym/weather): a reading of only what's shown, else nothing.
{
  assert.deepEqual(gymWeatherOf({ weather: { temperatureF: 28, code: 71, isDay: true, highF: 31, lowF: 18, place: "x" } }),
    { temperatureF: 28, code: 71, isDay: true, highF: 31, lowF: 18 }, "only the five shown things are kept");
  assert.equal(gymWeatherOf({ weather: null }), null, "no weather place set");
  assert.equal(gymWeatherOf(null), null, "no answer");
  assert.equal(gymWeatherOf({ weather: { temperatureF: "28", code: 71 } }), null, "a reading that isn't numbers");
  assert.deepEqual(gymWeatherOf({ weather: { temperatureF: 28, code: 3, isDay: false } }),
    { temperatureF: 28, code: 3, isDay: false, highF: null, lowF: null }, "no high or low: the rest still shows");
}

// Weights on the shared card: halves, 0–999.5, initials that tell two people apart, and the pad's keys.
assert.equal(weightText(50), "50");
assert.equal(weightText(22.5), "22.5");
assert.equal(weightOf("22", true), 22.5);
assert.equal(weightOf("999", true), 999.5);
assert.equal(weightOf("", false), null);
assert.equal(weightOf("", true), 0.5);
assert.equal(weightOf("1000", false), null);
assert.deepEqual([...weightInitials([{ id: "1", name: "AJ", color: null }, { id: "2", name: "Emily", color: null }])], [["1", "A"], ["2", "E"]]);
assert.deepEqual([...weightInitials([{ id: "1", name: "Ann", color: null }, { id: "2", name: "Abe", color: null }])], [["1", "AN"], ["2", "AB"]], "two A's");
assert.equal(WEIGHT_PAD.value("35.5"), 35.5);
assert.equal(WEIGHT_PAD.value(""), null);
assert.equal(WEIGHT_PAD.value("35.2"), null);
assert.equal(WEIGHT_PAD.display("35.5"), "35.5 lb");
assert.equal(WEIGHT_PAD.press("2", "5"), "25");
assert.equal(WEIGHT_PAD.press("22.5", "1"), "221.5", "a digit goes before the half");
assert.equal(WEIGHT_PAD.press("221", "1"), "221", "three digits at most");
assert.equal(WEIGHT_PAD.press("0", "7"), "7");
const [minus, half, plus] = WEIGHT_PAD.tools;
assert.equal(plus.apply("30"), "35");
assert.equal(plus.apply("997"), "999.5", "never past the top");
assert.equal(minus.apply("3"), "0", "never under 0");
assert.equal(minus.apply("22.5"), "17.5");
assert.equal(half.apply("22"), "22.5");
assert.equal(half.apply("22.5"), "22");
assert.equal(half.apply(""), "0.5");

// Moving on to the next person holds Save, so a double tap can't log last time's weight as today's.
assert.equal(PAD_SETTLE_MS, 700);
assert.equal(padSaveReady(1000, 1000 + 300), false, "a quick second tap is ignored");
assert.equal(padSaveReady(1000, 1000 + 699), false);
assert.equal(padSaveReady(1000, 1000 + 700), true, "then Save works");
assert.equal(padSaveReady(1000, 1000, 0), true, "a pad opened from the row isn't held");

// Personal bests: the pill follows a score deleted behind Undo, and comes back on Undo.
{
  const scores = [{ id: "1", value: 42 }, { id: "2", value: 30 }, { id: "3", value: 38 }];
  assert.equal(shownBest("highest", scores, new Set()), 42);
  assert.equal(shownBest("highest", scores, new Set(["1"])), 38, "the next best shows at once");
  assert.equal(shownBest("fastest", scores, new Set(["2"])), 38);
  assert.equal(shownBest("longest", scores, new Set(["1", "2", "3"])), null, "nothing left: the row goes");
}
// One Undo for the workout's removed weights.
assert.equal(weightRemovalLabel([{ name: "Emily", lbs: 22.5 }]), "Removed Emily's 22.5 lb");
assert.equal(weightRemovalLabel([{ name: "Emily", lbs: 25 }, { name: "AJ", lbs: 40 }]), "Removed 2 weights");

console.log("kiosk gym tests passed");
