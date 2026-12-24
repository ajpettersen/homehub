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

class Rollback extends Error {}

// Thursday 24 December 2026, mid-morning in the US.
const NOW = new Date("2026-12-24T15:00:00Z");
const TODAY = "2026-12-24";
const NEXT_THURSDAY = "2026-12-31";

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

    await tx.execute(sql.raw(m0154));
    await tx.execute(sql.raw(m0154)); // safe to run twice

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

    // A parent's per-exercise setting the request doesn't know about (another branch's "Keep score") stays put.
    await tx.execute(sql`ALTER TABLE kid_routine_steps ADD COLUMN keep_score boolean NOT NULL DEFAULT false`);
    await tx.execute(sql`UPDATE kid_routine_steps SET keep_score = true WHERE id = ${Number(ben.exercises[0].id)}`);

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
    const keep = await tx.execute(sql`SELECT keep_score FROM kid_routine_steps WHERE id = ${Number(ben.exercises[0].id)}`);
    assert.equal((keep.rows[0] as { keep_score: boolean }).keep_score, true, "and whatever else it carries");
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
