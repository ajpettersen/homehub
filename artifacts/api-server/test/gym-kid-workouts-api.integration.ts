// Kids' gym workouts through the assistant's API (lib/gymKidWorkoutsApi.ts,
// migration 0154) against a real Postgres, in a throwaway schema inside one
// transaction that is rolled back, so the database is left untouched. Made-up
// family only.
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { sql } from "drizzle-orm";
import { db, pool } from "@workspace/db";
import {
  countRoutines, gymKidWorkouts, kioskRoutines, listRoutines, markGymSet, parseRoutineInput, saveRoutine, copyRoutine, ROUTINES_MAX,
} from "../src/lib/kidRoutines";
import {
  createGymWorkout, deleteGymWorkout, deleteGymWorkoutsByExternalId, getGymWorkout, GymApiNeedsMigration, listGymWorkouts,
  parseGymWorkout, putGymWorkoutByExternalId, replaceGymWorkout, type GymWorkoutInput,
} from "../src/lib/gymKidWorkoutsApi";
import { balanceOf } from "../src/lib/chorePoints";
import { saveScore } from "../src/lib/kidExerciseScores";

class Rollback extends Error {}

// Thursday 24 December 2026, mid-morning in the US.
const NOW = new Date("2026-12-24T15:00:00Z");
// The app's own calls (listRoutines, saveRoutine…) read the clock themselves: hold "now" at the test's day, or
// this fails once that day has passed. Only `new Date()` and Date.now(); timers and dates with a value are real.
const RealDate = Date;
globalThis.Date = class extends RealDate {
  constructor(...args: [] | [string | number | Date]) { super(...(args.length ? args : [NOW.getTime()]) as [number]); }
  static now() { return NOW.getTime(); }
} as DateConstructor;
const TODAY = "2026-12-24";
const NEXT_THURSDAY = "2026-12-31";

// ── The app's "Just today" (parseRoutineInput with the household's day) ──────────
{
  const gym = { memberIds: [6], name: "Quick", days: 127, showsOn: "gym", steps: [{ text: "Run", icon: "run" }] };
  const err = (body: unknown, today?: string) => { const parsed = parseRoutineInput(body, { today }); return parsed.ok ? null : parsed.error; };
  assert.equal(err({ ...gym, date: "2026-12-23" }, TODAY), "That day is over. Pick today or a day ahead.", "yesterday is past");
  assert.equal(err({ ...gym, date: "2026-02-30" }, TODAY), "That day isn't a real date");
  assert.equal(err({ ...gym, date: "2027-03-01" }, TODAY), "Pick a day in the next 60 days");
  assert.equal(err({ ...gym, showsOn: "kitchen", startsAt: "06:00", endsAt: "07:00", date: TODAY }, TODAY), "Just today is for gym workouts");
  assert.match(err({ ...gym, date: TODAY }) ?? "", /keeps its day/, "a change (no household day) can't set a date");
  assert.equal(err({ ...gym, date: null }, TODAY), null, "no date: weekly, as before");
  const weekly = parseRoutineInput({ ...gym, date: "" }, { today: TODAY });
  assert.ok(weekly.ok && weekly.value.date === null && weekly.value.days === 127);
}

// ── checking a body ───────────────────────────────────────────────────────────
const body = {
  memberIds: ["1", 5], title: "  Christmas   workout ", sets: 3, stars: 2, date: TODAY,
  exercises: [{ text: "10 bodyweight squats" }, { text: "15-sec plank", icon: "" }, "10-sec bear crawl", { text: "Dribble", icon: "ball" }],
  externalId: " harper-1 ",
};
{
  const parsed = parseGymWorkout(body, NOW);
  assert.ok(parsed.ok, JSON.stringify(parsed));
  assert.deepEqual(parsed.value.memberIds, [1, 5]);
  assert.equal(parsed.value.title, "Christmas workout");
  assert.equal(parsed.value.days, 1 << 4, "a date's weekday (Thursday)");
  assert.deepEqual(parsed.value.exercises.map(e => e.icon), ["squat", "plank", "crawl", "ball"], "left-out icons picked from the words; a given one kept");
  assert.equal(parsed.value.externalId, "harper-1");
  const bad = (over: Record<string, unknown>, why: string) => assert.equal(parseGymWorkout({ ...body, ...over }, NOW).ok, false, why);
  bad({ days: ["mon"] }, "days and a date");
  bad({ date: undefined }, "neither");
  bad({ date: "2026-12-22" }, "two days ago");
  bad({ date: "2027-03-01" }, "past 60 days ahead");
  bad({ date: "2026-02-30" }, "not a real date");
  bad({ stars: 1001 }, "stars past what a parent can set");
  bad({ stars: -1 }, "negative stars");
  bad({ sets: 6 }, "six sets");
  bad({ title: "x".repeat(41) }, "long title");
  bad({ memberIds: [] }, "no kids");
  bad({ memberIds: Array.from({ length: 9 }, (_, i) => i + 1) }, "nine kids");
  bad({ exercises: [] }, "no exercises");
  bad({ exercises: Array.from({ length: 13 }, () => "x") }, "13 exercises");
  bad({ exercises: [{ text: "x".repeat(61) }] }, "long exercise");
  bad({ exercises: [{ text: "Squats", icon: "https://example.com/a.png" }] }, "icons from the set only");
  bad({ externalId: "x".repeat(201) }, "long external id");
  bad({ exercises: [{ text: "Squats", keepScore: "most" }] }, "keepScore from the list only");
  const scored = parseGymWorkout({ ...body, exercises: [{ text: "A", keepScore: "highest" }, { text: "B", keepScore: "off" }, { text: "C", keepScore: null }, "D"] }, NOW);
  assert.ok(scored.ok);
  assert.deepEqual(scored.value.exercises.map(e => e.keepScore), ["highest", null, null, undefined], "off and null are off; left out is not said");
  // Control characters never reach Postgres (a NUL there is a 500).
  const nul = parseGymWorkout({ ...body, title: "Gym\u0000 day", exercises: ["10\u0000 squats\u200b", "\u0007"] }, NOW);
  assert.equal(nul.ok, false, "an exercise of only a control character is empty");
  const cleaned = parseGymWorkout({ ...body, title: "Gym\u0000day\n", exercises: ["10\u0000squats", "Jump\u200bs"] }, NOW);
  assert.ok(cleaned.ok && cleaned.value.title === "Gym day" && cleaned.value.exercises[0].text === "10 squats" && cleaned.value.exercises[1].text === "Jump s");
  const app = parseRoutineInput({ memberId: 1, name: "Morn\u0000ing", days: 127, startsAt: "06:00", endsAt: "07:00", steps: [{ text: "Brush\u0000teeth", icon: "toothbrush" }] });
  assert.ok(app.ok && app.value.name === "Morn ing" && app.value.steps[0].text === "Brush teeth", "the app's own save too");
  const weekly = parseGymWorkout({ ...body, date: undefined, days: ["Mon", "wednesday", "fri"] }, NOW);
  assert.ok(weekly.ok && weekly.value.days === (2 | 8 | 32) && weekly.value.date === null);
  const mask = parseGymWorkout({ ...body, date: undefined, days: 127, stars: undefined, sets: undefined, title: undefined, name: "Strong" }, NOW);
  assert.ok(mask.ok && mask.value.days === 127 && mask.value.stars === 1 && mask.value.sets === 3 && mask.value.title === "Strong", "defaults as the app's, name for title");
}
const inputOf = (over: Record<string, unknown> = {}): GymWorkoutInput => {
  const parsed = parseGymWorkout({ ...body, ...over }, NOW);
  assert.ok(parsed.ok, JSON.stringify(parsed));
  return parsed.value;
};

// ── the database ──────────────────────────────────────────────────────────────
const migrationsDir = path.resolve(process.cwd(), "../../lib/db/migrations");
const migrations = await Promise.all([
  "0058_chore_points.sql", "0064_kids_requests_and_points_cash.sql", "0093_kid_routines.sql", "0129_wall_morning_rotation_idle.sql",
  "0144_kid_routine_starts.sql", "0151_gym_kid_workouts.sql",
].map(name => readFile(path.join(migrationsDir, name), "utf8")));
const m0154 = await readFile(path.join(migrationsDir, "0154_gym_kid_workouts_api.sql"), "utf8");
const m0155 = await readFile(path.join(migrationsDir, "0155_kid_exercise_bests.sql"), "utf8");
const TOMORROW = "2026-12-25";
const schemaName = `gym_api_test_${crypto.randomUUID().replaceAll("-", "")}`;

try {
  await db.transaction(async tx => {
    await tx.execute(sql.raw(`CREATE SCHEMA "${schemaName}"; SET LOCAL search_path TO "${schemaName}";`));
    await tx.execute(sql.raw(`
      CREATE TABLE households (id serial PRIMARY KEY);
      CREATE TABLE properties (id serial PRIMARY KEY, household_id integer);
      CREATE TABLE family_members (
        id serial PRIMARY KEY, household_id integer NOT NULL REFERENCES households(id),
        name text NOT NULL, role text NOT NULL, color text NOT NULL DEFAULT '#000', birth_date date,
        CONSTRAINT family_members_id_household_key UNIQUE (id, household_id)
      );
      CREATE TABLE chores (id serial PRIMARY KEY, title text NOT NULL, points integer NOT NULL DEFAULT 0);
      CREATE TABLE wallet_transactions (id serial PRIMARY KEY, household_id integer NOT NULL, member_id integer NOT NULL,
        amount_cents integer NOT NULL, type text NOT NULL, description text NOT NULL, chore_id integer, occurrence_key text,
        created_by text NOT NULL, created_at timestamptz NOT NULL DEFAULT now());
      CREATE TABLE kiosk_reminders (id serial PRIMARY KEY, household_id integer NOT NULL);
      CREATE TABLE grocery_lists (id serial PRIMARY KEY);
      INSERT INTO households (id) VALUES (1), (2);
      INSERT INTO family_members (id, household_id, name, role, birth_date) VALUES
        (1, 1, 'Ava Test', 'child', '2014-01-01'), (2, 1, 'Mom', 'parent', NULL), (3, 2, 'Other kid', 'child', NULL),
        (5, 1, 'Ben', 'child', '2016-01-01'), (6, 1, 'Cleo', 'child', '2019-01-01');
    `));
    for (const migration of migrations) await tx.execute(sql.raw(migration));
    const H = 1;
    const tap = (routineId: string, set: number, done = true) => markGymSet(tx, { householdId: H, routineId: Number(routineId), set, day: TODAY, done });

    // A kitchen routine and an app-made gym workout from before.
    const kitchen = parseRoutineInput({ memberId: 1, name: "Morning", days: 127, startsAt: "06:45", endsAt: "07:45", steps: [{ text: "Jump in the shower", icon: "shower" }] });
    assert.ok(kitchen.ok);
    const kitchenSaved = await saveRoutine(tx, { householdId: H, input: kitchen.value, by: "p" });
    assert.ok(kitchenSaved.kind === "ok");
    const kitchenId = Number(kitchenSaved.routine.id);

    // ── Before 0154: everything that was there works; only the API says it isn't on yet. ──
    await assert.rejects(listGymWorkouts(tx, H, {}, NOW), GymApiNeedsMigration);
    await assert.rejects(putGymWorkoutByExternalId(tx, { householdId: H, externalId: "x", input: inputOf(), by: "p" }, NOW), GymApiNeedsMigration);
    await assert.rejects(deleteGymWorkout(tx, H, kitchenId), GymApiNeedsMigration);
    const appGym = parseRoutineInput({ memberId: 6, name: "Strong", days: 127, showsOn: "gym", sets: 1, points: 3, steps: [{ text: "10 push-ups", icon: "push-up" }] });
    assert.ok(appGym.ok);
    const appGymSaved = await saveRoutine(tx, { householdId: H, input: appGym.value, by: "p" });
    assert.ok(appGymSaved.kind === "ok" && appGymSaved.routine.date === null);
    assert.equal((await listRoutines(tx, H)).length, 2);
    assert.equal((await kioskRoutines(tx, H, TODAY)).length, 1, "the kitchen's summary reads routines");
    assert.equal((await gymKidWorkouts(tx, H, TODAY)).length, 1);
    const paidBefore = await markGymSet(tx, { householdId: H, routineId: Number(appGymSaved.routine.id), set: 1, day: TODAY, done: true });
    assert.ok(paidBefore.kind === "ok" && paidBefore.pointsEarned === 3, "a finish pays before 0154 too");
    assert.equal(await countRoutines(tx, H, NOW), 2);

    // The app's "Just today" needs 0154's on_date: refused, nothing made.
    const justTodayBefore = parseRoutineInput({ memberIds: [6], name: "Quick", days: 127, showsOn: "gym", date: TODAY, steps: [{ text: "Run", icon: "run" }] }, { today: TODAY });
    assert.ok(justTodayBefore.ok);
    assert.equal((await saveRoutine(tx, { householdId: H, input: justTodayBefore.value, by: "p" })).kind, "needsMigration");
    assert.equal((await listRoutines(tx, H)).length, 2);

    await tx.execute(sql.raw(m0154));
    await tx.execute(sql.raw(m0154)); // safe to run twice

    // ── The app's "Just today": a gym workout for that one day, for each kid picked ──
    {
      const parsed = parseRoutineInput({ memberIds: [6, 1], name: "Quick", days: 127, showsOn: "gym", date: TODAY, steps: [{ text: "Run", icon: "run" }] }, { today: TODAY });
      assert.ok(parsed.ok && parsed.value.days === 1 << 4 && parsed.value.date === TODAY, "its days are the date's weekday (Thursday)");
      const saved = await saveRoutine(tx, { householdId: H, input: parsed.value, by: "p" });
      assert.ok(saved.kind === "ok" && saved.routine.date === TODAY && saved.copies.length === 1 && saved.copies[0].date === TODAY, "both kids' are dated");
      const ids = [saved.routine.id, ...saved.copies.map(copy => copy.id)];
      assert.equal((await gymKidWorkouts(tx, H, TODAY)).filter(w => ids.includes(String(w.id))).length, 2, "on the gym screen today");
      assert.equal((await gymKidWorkouts(tx, H, NEXT_THURSDAY)).filter(w => ids.includes(String(w.id))).length, 0, "not next Thursday");
      assert.ok((await listRoutines(tx, H)).filter(r => ids.includes(r.id)).every(r => r.date === TODAY), "the app's list shows its day");
      for (const id of ids) await tx.execute(sql`DELETE FROM kid_routines WHERE id = ${Number(id)}`);
    }

    // ── One workout for two kids, for today only, by the assistant's id ──
    const first = await putGymWorkoutByExternalId(tx, { householdId: H, externalId: "harper-1", input: inputOf(), by: "agent" }, NOW);
    assert.ok(first.kind === "ok" && first.created && first.changed && first.workouts.length === 2);
    assert.deepEqual(first.workouts.map(w => [w.memberName, w.title, w.sets, w.stars, w.date, w.days.join(), w.externalId]),
      [["Ava", "Christmas workout", 3, 2, TODAY, "thu", "harper-1"], ["Ben", "Christmas workout", 3, 2, TODAY, "thu", "harper-1"]], "oldest kid first, first names");
    assert.deepEqual(first.workouts[0].exercises.map(e => e.icon), ["squat", "plank", "crawl", "ball"]);
    const [ava, ben] = first.workouts;
    // The same body again changes nothing.
    const again = await putGymWorkoutByExternalId(tx, { householdId: H, externalId: "harper-1", input: inputOf(), by: "agent" }, NOW);
    assert.ok(again.kind === "ok" && !again.created && !again.changed);
    assert.deepEqual(again.workouts, first.workouts, "same rows, same exercises");
    // Today only: on the gym screen today, not next Thursday.
    assert.deepEqual((await gymKidWorkouts(tx, H, TODAY)).map(w => w.id).sort(), [ava.id, ben.id, appGymSaved.routine.id].sort());
    assert.deepEqual((await gymKidWorkouts(tx, H, NEXT_THURSDAY)).map(w => w.id), [appGymSaved.routine.id]);
    assert.equal((await tap(ava.id, 1)).kind, "ok");
    assert.equal((await markGymSet(tx, { householdId: H, routineId: Number(ava.id), set: 1, day: NEXT_THURSDAY, done: true })).kind, "missing", "not on another Thursday");
    // The app's list shows them with their date; the kitchen never sees them.
    const listed = await listRoutines(tx, H);
    assert.equal(listed.find(r => r.id === ava.id)?.date, TODAY);
    assert.deepEqual((await kioskRoutines(tx, H, TODAY)).map(r => r.id), [String(kitchenId)]);

    // Ava finishes: paid once. Ben does a set.
    await tap(ava.id, 2);
    const avaDone = await tap(ava.id, 3);
    assert.ok(avaDone.kind === "ok" && avaDone.justFinished && avaDone.pointsEarned === 2);
    await tap(ben.id, 1);
    assert.equal(await balanceOf(tx, H, 1), 2);

    // Keep score before 0155: asking for it says so (503), leaving it out works.
    assert.equal((await putGymWorkoutByExternalId(tx, { householdId: H, externalId: "harper-1", by: "agent", input: inputOf({ exercises: [{ text: "10 bodyweight squats", keepScore: "highest" }] }) }, NOW)).kind, "needsScores");
    assert.deepEqual(again.workouts[0].exercises.map(e => e.keepScore), ["off", "off", "off", "off"]);
    await tx.execute(sql.raw(m0155));
    // A parent's Keep score on Ben's squats (set in the app) stays when the assistant leaves it out.
    await tx.execute(sql`UPDATE kid_routine_steps SET keeps_score = 'highest' WHERE id = ${Number(ben.exercises[0].id)}`);

    // ── A changed workout keeps today's progress ──
    const changed = await putGymWorkoutByExternalId(tx, {
      householdId: H, externalId: "harper-1", by: "agent",
      input: inputOf({ stars: 5, exercises: ["15-sec plank", "10 BODYWEIGHT squats", "5 push ups", "Dribble"] }),
    }, NOW);
    assert.ok(changed.kind === "ok" && changed.changed && !changed.created);
    const benNow = changed.workouts.find(w => w.memberId === "5")!;
    assert.equal(benNow.id, ben.id, "the same routine row");
    assert.deepEqual(benNow.exercises.map(e => [e.text, e.icon]), [["15-sec plank", "plank"], ["10 BODYWEIGHT squats", "squat"], ["5 push ups", "push-up"], ["Dribble", "ball"]]);
    assert.equal(benNow.exercises[1].id, ben.exercises[0].id, "an exercise matched by its words keeps its row");
    assert.equal(benNow.exercises[0].id, ben.exercises[1].id);
    assert.equal(benNow.exercises[1].keepScore, "highest", "and its Keep score");
    const gymNow = await gymKidWorkouts(tx, H, TODAY);
    assert.equal(gymNow.find(w => w.id === ben.id)?.setsDone, 1, "Ben's set kept");
    assert.equal(gymNow.find(w => w.id === ava.id)?.finished, true, "Ava stays finished");
    assert.equal(await balanceOf(tx, H, 1), 2, "new stars never re-pay or un-pay");
    // Fewer sets than Ben has done shows one short; his next tap finishes it at the new stars.
    const fewer = await putGymWorkoutByExternalId(tx, { householdId: H, externalId: "harper-1", by: "agent", input: inputOf({ sets: 1, stars: 5, exercises: ["15-sec plank", "10 BODYWEIGHT squats", "5 push ups", "Dribble"] }) }, NOW);
    assert.ok(fewer.kind === "ok" && fewer.changed);
    assert.equal((await gymKidWorkouts(tx, H, TODAY)).find(w => w.id === ben.id)?.setsDone, 0);

    // ── Dropping a kid and adding them back the same day never pays twice ──
    const dropped = await putGymWorkoutByExternalId(tx, { householdId: H, externalId: "harper-1", by: "agent", input: inputOf({ memberIds: [5] }) }, NOW);
    assert.ok(dropped.kind === "ok" && dropped.workouts.length === 1 && dropped.workouts[0].memberId === "5");
    assert.ok(!(await gymKidWorkouts(tx, H, TODAY)).some(w => w.id === ava.id), "Ava's is gone");
    assert.equal(await balanceOf(tx, H, 1), 2, "her stars stay");
    const back = await putGymWorkoutByExternalId(tx, { householdId: H, externalId: "harper-1", by: "agent", input: inputOf({ memberIds: [1, 5] }) }, NOW);
    assert.ok(back.kind === "ok" && back.changed && !back.created);
    const avaBack = back.workouts.find(w => w.memberId === "1")!;
    assert.notEqual(avaBack.id, ava.id);
    assert.equal((await gymKidWorkouts(tx, H, TODAY)).find(w => w.id === avaBack.id)?.finished, true, "back already finished today");
    const avaAgain = await tap(avaBack.id, 3);
    assert.ok(avaAgain.kind === "ok" && avaAgain.pointsEarned === 0);
    assert.equal(await balanceOf(tx, H, 1), 2, "paid once a day per kid and assistant id");
    // Even a routine made fresh by the app with the same id can't pay that kid twice that day.
    await tx.execute(sql`DELETE FROM kid_routine_days WHERE routine_id = ${Number(avaBack.id)}`);
    await tx.execute(sql`DELETE FROM kid_routine_sets WHERE routine_id = ${Number(avaBack.id)}`);
    for (const set of [1, 2, 3]) await tap(avaBack.id, set);
    assert.equal(await balanceOf(tx, H, 1), 2);

    // ── Only this household's kids, only gym workouts ──
    assert.equal((await putGymWorkoutByExternalId(tx, { householdId: H, externalId: "x", by: "agent", input: inputOf({ memberIds: [2] }) }, NOW)).kind, "noKid", "a parent isn't a kid");
    assert.equal((await putGymWorkoutByExternalId(tx, { householdId: H, externalId: "x", by: "agent", input: inputOf({ memberIds: [1, 3] }) }, NOW)).kind, "noKid", "another household's kid");
    assert.equal((await replaceGymWorkout(tx, { householdId: H, id: kitchenId, input: inputOf({ memberIds: [1] }) }, NOW)).kind, "missing", "a kitchen routine isn't reachable");
    assert.equal(await deleteGymWorkout(tx, H, kitchenId), false);
    assert.equal(await getGymWorkout(tx, H, kitchenId), null);
    assert.equal(await getGymWorkout(tx, 2, Number(avaBack.id)), null, "another household's");
    assert.deepEqual(await listGymWorkouts(tx, 2, {}, NOW), []);

    // ── POST, replace by id, and the id per household ──
    assert.equal((await createGymWorkout(tx, { householdId: H, input: inputOf(), by: "agent" }, NOW)).kind, "taken", "the id is in use");
    const weekly = await createGymWorkout(tx, { householdId: H, input: inputOf({ date: undefined, days: ["mon", "wed"], externalId: "harper-week", memberIds: [6] }), by: "agent" }, NOW);
    assert.ok(weekly.kind === "ok" && weekly.workouts[0].date === null && weekly.workouts[0].days.join() === "mon,wed");
    const elsewhere = await createGymWorkout(tx, { householdId: 2, input: inputOf({ memberIds: [3] }), by: "agent" }, NOW);
    assert.ok(elsewhere.kind === "ok", "the same id in another household is its own");
    assert.equal((await replaceGymWorkout(tx, { householdId: H, id: Number(weekly.workouts[0].id), input: inputOf({ memberIds: [1, 5] }) }, NOW)).kind, "oneKid");
    const moved = await replaceGymWorkout(tx, { householdId: H, id: Number(weekly.workouts[0].id), input: inputOf({ memberIds: [5], date: undefined, days: 127, externalId: undefined }) }, NOW);
    assert.ok(moved.kind === "ok" && moved.workouts[0].memberId === "5" && moved.workouts[0].externalId === "harper-week" && moved.workouts[0].days.length === 7, "moved to Ben, id kept");
    const unchanged = await replaceGymWorkout(tx, { householdId: H, id: Number(weekly.workouts[0].id), input: inputOf({ memberIds: [5], date: undefined, days: 127, externalId: undefined }) }, NOW);
    assert.ok(unchanged.kind === "ok" && !unchanged.changed);
    assert.equal((await replaceGymWorkout(tx, { householdId: H, id: Number(weekly.workouts[0].id), input: inputOf({ memberIds: [5], externalId: "harper-1" }) }, NOW)).kind, "taken", "Ben already has harper-1");
    // The app's Copy to… makes a one-day workout's copies for that day, without the assistant's id.
    const copied = await copyRoutine(tx, { householdId: H, id: Number(avaBack.id), memberIds: [6], by: "p" });
    assert.ok(copied.kind === "ok" && copied.made[0].date === TODAY);
    assert.equal((await getGymWorkout(tx, H, Number(copied.made[0].id)))?.externalId, null);

    // ── Keep score day after day: a new id and date each morning keeps the parent's choice and the kid's bests ──
    {
      const day1 = await putGymWorkoutByExternalId(tx, { householdId: H, externalId: "harper-cleo-1224", by: "agent",
        input: inputOf({ memberIds: [6], exercises: [{ text: "10 free throws", keepScore: "highest" }, { text: "Dribble for 1 minute", keepScore: "highest" }, "Crab walk"] }) }, NOW);
      assert.ok(day1.kind === "ok");
      const [cleo] = day1.workouts;
      assert.deepEqual(cleo.exercises.map(e => e.keepScore), ["highest", "highest", "off"], "the assistant turns it on");
      const best = await saveScore(tx, { householdId: H, routineId: Number(cleo.id), stepId: Number(cleo.exercises[1].id), day: TODAY, value: 42 });
      assert.ok(best.kind === "ok" && best.newBest, JSON.stringify(best));
      // The parent turns free throws Off in the app.
      const appInput = parseRoutineInput({ memberId: 6, name: cleo.title, days: 16, showsOn: "gym", sets: 3, points: 2,
        steps: [{ text: "10 free throws", icon: "hoop", keepScore: null }, { text: "Dribble for 1 minute", icon: "ball", keepScore: "highest" }, { text: "Crab walk", icon: "crawl", keepScore: null }] });
      assert.ok(appInput.ok);
      assert.equal((await saveRoutine(tx, { householdId: H, id: Number(cleo.id), input: appInput.value, by: "p" })).kind, "ok");
      assert.equal((await getGymWorkout(tx, H, Number(cleo.id)))?.date, TODAY, "an app save keeps the day");
      // Next morning: a new id and date, the same words, no keepScore.
      const day2 = await putGymWorkoutByExternalId(tx, { householdId: H, externalId: "harper-cleo-1225", by: "agent",
        input: inputOf({ memberIds: [6], date: TOMORROW, exercises: ["10 free throws", "Dribble for 1 minute", "Crab walk"] }) }, NOW);
      assert.ok(day2.kind === "ok");
      assert.deepEqual(day2.workouts[0].exercises.map(e => e.keepScore), ["off", "highest", "off"], "the parent's Off and the kept score carry over");
      const tomorrow = (await gymKidWorkouts(tx, H, TOMORROW)).find(w => w.id === day2.workouts[0].id)!;
      const dribble = (tomorrow as unknown as { exercises: Array<{ text: string; score?: { kind: string; best: number | null } }> }).exercises.find(e => e.text === "Dribble for 1 minute");
      assert.deepEqual(dribble?.score, { kind: "highest", best: 42 }, "with yesterday's best");
      // A later morning that says it changes it.
      const day3 = await putGymWorkoutByExternalId(tx, { householdId: H, externalId: "harper-cleo-1225", by: "agent",
        input: inputOf({ memberIds: [6], date: TOMORROW, exercises: [{ text: "10 free throws", keepScore: "highest" }, "Dribble for 1 minute", "Crab walk"] }) }, NOW);
      assert.ok(day3.kind === "ok" && day3.workouts[0].exercises[0].keepScore === "highest");
      await deleteGymWorkoutsByExternalId(tx, H, "harper-cleo-1224");
      await deleteGymWorkoutsByExternalId(tx, H, "harper-cleo-1225");
    }

    // ── A new id carries the days already paid: rename, drop and re-add never pays twice (security review) ──
    {
      const made = await putGymWorkoutByExternalId(tx, { householdId: H, externalId: "harper-a", by: "agent", input: inputOf({ memberIds: [6], sets: 1, stars: 9 }) }, NOW);
      assert.ok(made.kind === "ok");
      const balance = await balanceOf(tx, H, 6);
      const done = await tap(made.workouts[0].id, 1);
      assert.ok(done.kind === "ok" && done.pointsEarned === 9);
      const renamed = await replaceGymWorkout(tx, { householdId: H, id: Number(made.workouts[0].id), input: inputOf({ memberIds: [6], sets: 1, stars: 9, externalId: "harper-b" }) }, NOW);
      assert.ok(renamed.kind === "ok" && renamed.workouts[0].externalId === "harper-b");
      await deleteGymWorkoutsByExternalId(tx, H, "harper-b");
      const back = await putGymWorkoutByExternalId(tx, { householdId: H, externalId: "harper-b", by: "agent", input: inputOf({ memberIds: [6], sets: 1, stars: 9 }) }, NOW);
      assert.ok(back.kind === "ok");
      const again = await tap(back.workouts[0].id, 1);
      assert.ok(again.kind === "ok" && again.pointsEarned === 0, "already paid under the new id");
      assert.equal(await balanceOf(tx, H, 6), balance + 9);
      // Moved to the kitchen in the app: no longer the assistant's or one day's, so its PUT makes a new one.
      const kitchenInput = parseRoutineInput({ memberId: 6, name: "Evening", days: 127, startsAt: "18:00", endsAt: "19:00", showsOn: "kitchen", steps: [{ text: "Brush teeth", icon: "toothbrush" }] });
      assert.ok(kitchenInput.ok);
      assert.equal((await saveRoutine(tx, { householdId: H, id: Number(back.workouts[0].id), input: kitchenInput.value, by: "p" })).kind, "ok");
      const moved = await tx.execute(sql`SELECT external_id, on_date FROM kid_routines WHERE id = ${Number(back.workouts[0].id)}`);
      assert.deepEqual(moved.rows[0], { external_id: null, on_date: null });
      const remade = await putGymWorkoutByExternalId(tx, { householdId: H, externalId: "harper-b", by: "agent", input: inputOf({ memberIds: [6], sets: 1, stars: 9 }) }, NOW);
      assert.ok(remade.kind === "ok" && remade.created, "not taken forever");
      await deleteGymWorkoutsByExternalId(tx, H, "harper-b");
      await deleteGymWorkout(tx, H, Number(back.workouts[0].id)); // a kitchen routine now: not reachable here
      assert.ok((await listRoutines(tx, H)).some(r => r.id === back.workouts[0].id), "the kitchen routine stays");
      await tx.execute(sql`DELETE FROM kid_routines WHERE id = ${Number(back.workouts[0].id)}`);
    }

    // ── Past one-day workouts: not counted, not listed, and pruned two weeks on ──
    const before = await countRoutines(tx, H, NOW);
    await tx.execute(sql`UPDATE kid_routines SET on_date = '2026-12-20' WHERE id = ${Number(copied.made[0].id)}`);
    assert.equal(await countRoutines(tx, H, NOW), before - 1);
    assert.ok(!(await listRoutines(tx, H)).some(r => r.id === copied.made[0].id), "not in the app's list");
    assert.ok(!(await listGymWorkouts(tx, H, {}, NOW)).some(w => w.id === copied.made[0].id));
    assert.ok((await listGymWorkouts(tx, H, { includePast: true }, NOW)).some(w => w.id === copied.made[0].id));
    await tx.execute(sql`UPDATE kid_routines SET on_date = '2026-12-01' WHERE id = ${Number(copied.made[0].id)}`);
    await putGymWorkoutByExternalId(tx, { householdId: H, externalId: "harper-1", by: "agent", input: inputOf({ memberIds: [1, 5] }) }, NOW);
    assert.equal(await getGymWorkout(tx, H, Number(copied.made[0].id)), null, "deleted two weeks after its day");

    // ── The household's 40 routines ──
    const count = await countRoutines(tx, H, NOW);
    await tx.execute(sql`INSERT INTO kid_routines (household_id, member_id, name, days, starts_at, ends_at, points, created_by)
      SELECT 1, 6, 'Filler ' || n, 127, '06:00', '07:00', 0, 'p' FROM generate_series(1, ${ROUTINES_MAX - count - 1}) AS n`);
    assert.equal((await putGymWorkoutByExternalId(tx, { householdId: H, externalId: "harper-2", by: "agent", input: inputOf({ memberIds: [1, 5] }) }, NOW)).kind, "tooMany");
    const fits = await putGymWorkoutByExternalId(tx, { householdId: H, externalId: "harper-2", by: "agent", input: inputOf({ memberIds: [6] }) }, NOW);
    assert.ok(fits.kind === "ok", "one more fits");
    const sameKids = await putGymWorkoutByExternalId(tx, { householdId: H, externalId: "harper-1", by: "agent", input: inputOf({ memberIds: [1, 5], stars: 7 }) }, NOW);
    assert.ok(sameKids.kind === "ok" && sameKids.changed, "changing one at the cap is fine");

    // ── Deleting ──
    assert.equal(await deleteGymWorkoutsByExternalId(tx, H, "harper-1"), 2);
    assert.equal(await deleteGymWorkoutsByExternalId(tx, H, "harper-1"), 0);
    assert.equal(await balanceOf(tx, H, 1), 2, "paid stars stay");
    assert.equal(await deleteGymWorkout(tx, H, Number(fits.workouts[0].id)), true);
    assert.ok((await listRoutines(tx, H)).some(r => r.id === String(kitchenId)), "the kitchen's routine untouched");

    throw new Rollback();
  });
} catch (err) {
  if (!(err instanceof Rollback)) throw err;
} finally {
  await pool.end();
}

console.log("gym kid workouts API tests passed");
