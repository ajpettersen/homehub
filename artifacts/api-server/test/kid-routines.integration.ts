// Kids' routines against a real Postgres, in a throwaway schema inside one
// transaction that is rolled back, so the database is left untouched.
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { readFileSync } from "node:fs";
import { readFile as readFileAsync } from "node:fs/promises";
import path from "node:path";
import { sql } from "drizzle-orm";
import { db, pool } from "@workspace/db";
import {
  ROUTINE_ICONS, allowGymSetTap, allowStepMark, GYM_SET_TAPS_PER_HOUR, copyRoutine, deleteRoutine, gymKidWorkouts, kioskRoutines, listRoutines, markGymSet, markRoutineStep,
  parseRoutineInput, routineSetStart, runsOn, saveRoutine, startRoutine, streakOf, STEP_MARKS_PER_HOUR,
  type RoutineMoment,
} from "../src/lib/kidRoutines";
import { balanceOf } from "../src/lib/chorePoints";
import { GUESSED_ICONS, guessRoutineIcon } from "../src/lib/routineIconGuess";

class Rollback extends Error {}

// ── parsing ───────────────────────────────────────────────────────────────
const good = { memberId: 1, name: "  Morning ", days: 62, startsAt: "06:45", endsAt: "07:45", points: 5, steps: [{ text: "Get dressed", icon: "shirt" }, { text: "Brush teeth", icon: "toothbrush" }] };
const parsed = parseRoutineInput(good);
assert.ok(parsed.ok && parsed.value.name === "Morning" && parsed.value.steps.length === 2);
assert.equal(parseRoutineInput({ ...good, startsAt: "07:45", endsAt: "06:45" }).ok, false, "ends before it starts");
assert.equal(parseRoutineInput({ ...good, days: 0 }).ok, false);
assert.equal(parseRoutineInput({ ...good, points: 1001 }).ok, false);
assert.equal(parseRoutineInput({ ...good, steps: [] }).ok, false);
assert.equal(parseRoutineInput({ ...good, steps: Array.from({ length: 13 }, () => ({ text: "x", icon: "star" })) }).ok, false);
assert.equal(parseRoutineInput({ ...good, steps: [{ text: "Photo", icon: "https://example.com/x.png" }] }).ok, false, "icons from the fixed set only");
assert.equal(parseRoutineInput({ ...good, startsAt: "6:45" }).ok, false);
// A step "only on snowy or cold days" (owner, 2026-12-16): one known option, nothing else.
{
  const snowy = parseRoutineInput({ ...good, steps: [{ text: "Pack snow bag", icon: "backpack", onlyWhen: "snow_or_cold" }, { text: "Teeth", icon: "toothbrush" }] });
  assert.ok(snowy.ok && snowy.value.steps[0].onlyWhen === "snow_or_cold" && snowy.value.steps[1].onlyWhen === null);
  assert.equal(parseRoutineInput({ ...good, steps: [{ text: "x", icon: "star", onlyWhen: "rainy" }] }).ok, false, "unknown option");
  assert.ok(parseRoutineInput({ ...good, steps: [{ text: "x", icon: "star", onlyWhen: null }] }).ok);
  // The gym screen has no cold-day exercises: a gym workout drops the option, even one moved from the kitchen.
  const gymSnowy = parseRoutineInput({ ...good, showsOn: "gym", steps: [{ text: "Run in place", icon: "jump", onlyWhen: "snow_or_cold" }] });
  assert.ok(gymSnowy.ok && gymSnowy.value.steps[0].onlyWhen === null, "a gym exercise never carries snowy-or-cold");
}

// Where it shows (migration 0151): the kitchen unless a parent picks the gym. A gym workout has
// sets (1–5, 3 unless picked), no time window, and 1 star unless a parent says (AJ, 2026-12-24).
{
  const kitchen = parseRoutineInput(good);
  assert.ok(kitchen.ok && kitchen.value.showsOn === "kitchen" && kitchen.value.sets === 3 && kitchen.value.points === 5);
  const noStars = parseRoutineInput({ ...good, points: undefined });
  assert.ok(noStars.ok && noStars.value.points === 0, "a kitchen routine's stars stay 0 unless set");
  const pushUps = [{ text: "10 push-ups", icon: "dumbbell" }];
  const gym = parseRoutineInput({ memberId: 1, name: "Strong", days: 127, showsOn: "gym", steps: pushUps });
  assert.ok(gym.ok && gym.value.showsOn === "gym" && gym.value.sets === 3 && gym.value.points === 1);
  assert.ok(gym.ok && gym.value.startsAt === "00:00" && gym.value.endsAt === "23:59", "on all day");
  const zero = parseRoutineInput({ memberId: 1, name: "Strong", days: 127, showsOn: "gym", points: 0, sets: 5, steps: pushUps });
  assert.ok(zero.ok && zero.value.points === 0 && zero.value.sets === 5, "a parent may set 0 stars");
  for (const sets of [0, 6, 2.5, "x"]) assert.equal(parseRoutineInput({ ...good, showsOn: "gym", sets }).ok, false, `sets ${sets}`);
  assert.equal(parseRoutineInput({ ...good, showsOn: "garage" }).ok, false);
  const many = parseRoutineInput({ ...good, memberIds: [4, 1, 4] });
  assert.ok(many.ok && many.value.memberIds.join() === "4,1" && many.value.memberId === 4, "several kids: each once, the first is memberId");
  assert.equal(parseRoutineInput({ ...good, memberIds: [] }).ok, false);
  assert.equal(parseRoutineInput({ ...good, memberIds: Array.from({ length: 9 }, (_, i) => i + 1) }).ok, false, "up to 8 kids");
  assert.equal(parseRoutineInput({ ...good, memberIds: ["x"] }).ok, false);
}

// The web's icon list matches the server's.
const webIcons = readFileSync(path.resolve("../home-hub-web/src/components/kiosk/routineIcons.ts"), "utf8");
for (const icon of ROUTINE_ICONS) assert.ok(webIcons.includes(`"${icon}":`), `web has a picture for ${icon}`);

// ── a step's picture from its words (lib/routineIconGuess.ts; owner, 2026-12-24) ──
// One rule on both sides: the web's copy is the same file, byte for byte.
assert.equal(readFileSync(path.resolve("../home-hub-web/src/lib/routineIconGuess.ts"), "utf8"), readFileSync(path.resolve("src/lib/routineIconGuess.ts"), "utf8"),
  "home-hub-web/src/lib/routineIconGuess.ts must be a copy of api-server/src/lib/routineIconGuess.ts");
for (const icon of GUESSED_ICONS) assert.ok((ROUTINE_ICONS as readonly string[]).includes(icon), `the guess's ${icon} is in ROUTINE_ICONS`);
for (const [text, icon] of [
  // What the owner saw picked wrongly.
  ["10 bodyweight squats", "squat"], ["8 reverse lunges (each side)", "lunge"], ["10 mini squats", "squat"],
  ["10-sec bear crawl", "crawl"], ["15-sec plank", "plank"],
  // Movement words, written apart, together or hyphenated, plural or not.
  ["10 push-ups", "push-up"], ["10 push ups", "push-up"], ["10 pushups", "push-up"], ["1 push up", "push-up"],
  ["5 pull-ups", "pull-up"], ["5 pullups", "pull-up"], ["Hang from the bar for 20 seconds", "pull-up"], ["Dead hang", "pull-up"],
  ["20 jumping jacks", "jump"], ["10 squat jumps", "jump"], ["5 frog jumps", "jump"], ["Hop on one foot 10 times", "jump"],
  ["10 burpees", "jump"], ["Run to the fence and back", "run"], ["Sprint 3 laps", "run"], ["Side shuffle", "run"],
  ["20 crunches", "sit-up"], ["15 sit-ups", "sit-up"], ["Jump rope for 1 minute", "jump-rope"], ["Skipping rope 50", "jump-rope"],
  ["Dribble a basketball for 2 minutes", "ball"], ["Throw the ball against the wall 100 times", "ball"],
  ["10 free throws", "hoop"], ["Shoot 20 baskets", "hoop"], ["Balance on one leg", "balance"], ["Crab walk", "crawl"],
  ["30-second wall sit", "squat"], ["Mountain climbers", "plank"], ["Toe touches", "stretch"], ["Cool-down stretch", "stretch"],
  ["Hold for 30 seconds", "timer"], ["2 minutes", "timer"], ["Do your best", "star"],
  // Whole words only: "crunch" has "run" in it, "handstand" has no "hand" rule, "jacket" isn't "jack".
  ["10 crunches", "sit-up"], ["Zip your jacket", "shirt"],
  // A kitchen routine's steps don't get worse.
  ["Jump in the shower", "shower"], ["Brush teeth", "toothbrush"], ["Eat breakfast", "breakfast"], ["Get dressed", "shirt"],
  ["Hang up your coat", "shirt"], ["Hang up your backpack", "backpack"], ["Read a book", "book"], ["Read for 20 minutes", "book"],
  ["Shoes on", "shoes"], ["Feed the dog", "pet"], ["Homework", "homework"], ["Lights out", "bed"], ["Take your vitamins", "medicine"],
  ["Water the plants", "plant"], ["Drink water", "water"], ["Practice piano", "practice"], ["Brush hair", "hair"],
]) assert.equal(guessRoutineIcon(text), icon, `"${text}" → ${icon}`);

// ── days and streaks ──────────────────────────────────────────────────────
const WEEKDAYS = 62; // Mon–Fri
assert.equal(runsOn(WEEKDAYS, "2026-12-14"), true, "Monday");
assert.equal(runsOn(WEEKDAYS, "2026-12-13"), false, "Sunday");
assert.equal(runsOn(1, "2026-12-13"), true, "Sunday = 1");
{
  // Mon 14 … Fri 18 Dec; Sat/Sun don't count.
  const finished = new Set(["2026-12-10", "2026-12-11", "2026-12-14", "2026-12-15"]);
  assert.equal(streakOf(WEEKDAYS, finished, "2026-12-16"), 4, "today (Wed) not done yet: stands on yesterday, across the weekend");
  assert.equal(streakOf(WEEKDAYS, new Set([...finished, "2026-12-16"]), "2026-12-16"), 5, "done today: counts");
  assert.equal(streakOf(WEEKDAYS, finished, "2026-12-17"), 0, "Wednesday was missed: back to 0");
  assert.equal(streakOf(WEEKDAYS, new Set(), "2026-12-16"), 0);
}

// ── rate limit ────────────────────────────────────────────────────────────
for (let i = 0; i < STEP_MARKS_PER_HOUR; i++) assert.ok(allowStepMark(99, 1_000_000 + i));
assert.equal(allowStepMark(99, 1_000_000 + STEP_MARKS_PER_HOUR), false);
assert.ok(allowStepMark(98, 1_000_000), "per household");
// The gym's set taps have their own allowance: using it up leaves the kitchen's alone.
for (let i = 0; i < GYM_SET_TAPS_PER_HOUR; i++) assert.ok(allowGymSetTap(97, 1_000_000 + i));
assert.equal(allowGymSetTap(97, 1_000_000 + GYM_SET_TAPS_PER_HOUR), false, "the gym's 300 used up");
assert.ok(allowStepMark(97, 1_000_000 + GYM_SET_TAPS_PER_HOUR), "the kitchen's step marks still allowed");
assert.ok(allowStepMark(99, 1_000_000 + 60 * 60 * 1000 + 1), "an hour later");

// ── the database ──────────────────────────────────────────────────────────
const migrationsDir = path.resolve(process.cwd(), "../../lib/db/migrations");
const [m0058, m0064, m0093, m0129, m0144] = await Promise.all(["0058_chore_points.sql", "0064_kids_requests_and_points_cash.sql", "0093_kid_routines.sql", "0129_wall_morning_rotation_idle.sql", "0144_kid_routine_starts.sql"]
  .map(name => readFileAsync(path.join(migrationsDir, name), "utf8")));
const schemaName = `routines_test_${crypto.randomUUID().replaceAll("-", "")}`;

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
      INSERT INTO family_members (id, household_id, name, role) VALUES
        (1, 1, 'Ava', 'child'), (2, 1, 'Mom', 'parent'), (3, 2, 'Other kid', 'child');
    `));
    await tx.execute(sql.raw(m0058));
    await tx.execute(sql.raw(m0064));
    await tx.execute(sql.raw(m0093));
    await tx.execute(sql.raw(m0093)); // safe to run twice
    await tx.execute(sql.raw(m0129));
    await tx.execute(sql.raw(m0129)); // safe to run twice

    const H = 1;
    const input = (over: Partial<typeof good> = {}) => {
      const result = parseRoutineInput({ ...good, ...over });
      assert.ok(result.ok);
      return result.value;
    };

    // Only this household's kids.
    assert.equal((await saveRoutine(tx, { householdId: H, input: input({ memberId: 2 }), by: "p" })).kind, "noKid", "a parent isn't a kid");
    assert.equal((await saveRoutine(tx, { householdId: H, input: input({ memberId: 3 }), by: "p" })).kind, "noKid", "another household's kid");
    const saved = await saveRoutine(tx, { householdId: H, input: input({ steps: [{ text: "Dress", icon: "shirt" }, { text: "Teeth", icon: "toothbrush" }, { text: "Bag", icon: "backpack" }] }), by: "p" });
    assert.ok(saved.kind === "ok");
    const routineId = Number(saved.routine.id);
    const stepIds = saved.routine.steps.map(step => Number(step.id));
    assert.equal((await listRoutines(tx, 2)).length, 0, "other household sees none");

    const MON = "2026-12-14";
    const SUN = "2026-12-13";
    assert.deepEqual(await kioskRoutines(tx, H, SUN), [], "not on Sunday");
    let [today] = await kioskRoutines(tx, H, MON);
    assert.equal(today.name, "Morning");
    assert.equal(today.kidName, "Ava");
    assert.deepEqual(today.steps.map(step => step.done), [false, false, false]);

    // Another household can't tick it.
    assert.equal((await markRoutineStep(tx, { householdId: 2, routineId, stepId: stepIds[0], day: MON, done: true })).kind, "missing");
    // A step from another routine doesn't count.
    assert.equal((await markRoutineStep(tx, { householdId: H, routineId, stepId: 999999, day: MON, done: true })).kind, "missing");
    assert.equal((await markRoutineStep(tx, { householdId: H, routineId, stepId: stepIds[0], day: SUN, done: true })).kind, "notToday");

    // Tick, untick, tick again; a double tap is harmless.
    assert.deepEqual(await markRoutineStep(tx, { householdId: H, routineId, stepId: stepIds[0], day: MON, done: true }), { kind: "ok", finished: false, justFinished: false, pointsEarned: 0 });
    await markRoutineStep(tx, { householdId: H, routineId, stepId: stepIds[0], day: MON, done: true });
    await markRoutineStep(tx, { householdId: H, routineId, stepId: stepIds[1], day: MON, done: true });
    await markRoutineStep(tx, { householdId: H, routineId, stepId: stepIds[1], day: MON, done: false });
    [today] = await kioskRoutines(tx, H, MON);
    assert.deepEqual(today.steps.map(step => step.done), [true, false, false]);
    await markRoutineStep(tx, { householdId: H, routineId, stepId: stepIds[1], day: MON, done: true });

    // The last step finishes it: points once, streak 1.
    assert.deepEqual(await markRoutineStep(tx, { householdId: H, routineId, stepId: stepIds[2], day: MON, done: true }), { kind: "ok", finished: true, justFinished: true, pointsEarned: 5 });
    assert.equal(await balanceOf(tx, H, 1), 5);
    // Tapped again: nothing more.
    assert.deepEqual(await markRoutineStep(tx, { householdId: H, routineId, stepId: stepIds[2], day: MON, done: true }), { kind: "ok", finished: true, justFinished: false, pointsEarned: 0 });
    assert.equal((await markRoutineStep(tx, { householdId: H, routineId, stepId: stepIds[0], day: MON, done: false })).kind, "finished", "finished stays finished");
    assert.equal(await balanceOf(tx, H, 1), 5, "points once per routine per day");
    [today] = await kioskRoutines(tx, H, MON);
    assert.equal(today.finished, true);
    assert.equal(today.streak, 1);

    // The ledger itself refuses a second credit for the same routine and day.
    await tx.execute(sql.raw("SAVEPOINT dup"));
    await assert.rejects(tx.execute(sql`INSERT INTO point_transactions (household_id, member_id, points, type, description, routine_id, occurrence_key, created_by) VALUES (1, 1, 5, 'routine', 'dup', ${routineId}, ${MON}, 'x')`));
    await tx.execute(sql.raw("ROLLBACK TO SAVEPOINT dup"));

    // Next day starts over; streak carries until it's missed.
    const TUE = "2026-12-15";
    [today] = await kioskRoutines(tx, H, TUE);
    assert.deepEqual(today.steps.map(step => step.done), [false, false, false], "a new local day starts over");
    assert.equal(today.streak, 1, "Tuesday not done yet: still 1");
    for (const stepId of stepIds) await markRoutineStep(tx, { householdId: H, routineId, stepId, day: TUE, done: true });
    assert.equal(await balanceOf(tx, H, 1), 10);
    [today] = await kioskRoutines(tx, H, "2026-12-17");
    assert.equal(today.streak, 0, "Wednesday missed");

    // Renaming keeps today's ticks; changing the steps starts them over.
    const WED = "2026-12-16";
    await markRoutineStep(tx, { householdId: H, routineId, stepId: stepIds[0], day: WED, done: true });
    const renamed = await saveRoutine(tx, { householdId: H, id: routineId, input: input({ name: "Mornings", steps: [{ text: "Dress", icon: "shirt" }, { text: "Teeth", icon: "toothbrush" }, { text: "Bag", icon: "backpack" }] }), by: "p" });
    assert.ok(renamed.kind === "ok" && renamed.routine.steps[0].id === String(stepIds[0]));
    [today] = await kioskRoutines(tx, H, WED);
    assert.equal(today.steps[0].done, true);
    await saveRoutine(tx, { householdId: H, id: routineId, input: input({ steps: [{ text: "Shoes", icon: "shoes" }] }), by: "p" });
    [today] = await kioskRoutines(tx, H, WED);
    assert.deepEqual(today.steps.map(step => [step.text, step.done]), [["Shoes", false]]);
    assert.equal((await saveRoutine(tx, { householdId: 2, id: routineId, input: input({ memberId: 3 }), by: "p" })).kind, "missing", "another household can't edit it");

    // No points when the parent set none.
    const free = await saveRoutine(tx, { householdId: H, input: input({ name: "Bedtime", points: 0, steps: [{ text: "Pajamas", icon: "moon" }] }), by: "p" });
    assert.ok(free.kind === "ok");
    assert.equal((await markRoutineStep(tx, { householdId: H, routineId: Number(free.routine.id), stepId: Number(free.routine.steps[0].id), day: MON, done: true }) as { pointsEarned: number }).pointsEarned, 0);

    // Snowy-or-cold-days steps: left out on a day that isn't one (and don't hold up finishing); shown when it is,
    // or when there's no forecast. Changing only the option keeps today's ticks.
    {
      const THU = "2026-12-17";
      const snowRoutine = await saveRoutine(tx, { householdId: H, input: input({ name: "School", points: 0, steps: [{ text: "Breakfast", icon: "breakfast" }, { text: "Snow bag", icon: "backpack" }] }), by: "p" });
      assert.ok(snowRoutine.kind === "ok");
      const snowId = Number(snowRoutine.routine.id);
      const [breakfastId, bagId] = snowRoutine.routine.steps.map(step => Number(step.id));
      await markRoutineStep(tx, { householdId: H, routineId: snowId, stepId: breakfastId, day: THU, done: true });
      const optioned = await saveRoutine(tx, { householdId: H, id: snowId, input: input({ name: "School", points: 0, steps: [{ text: "Breakfast", icon: "breakfast" }, { text: "Snow bag", icon: "backpack", onlyWhen: "snow_or_cold" } as never] }), by: "p" });
      assert.ok(optioned.kind === "ok" && optioned.routine.steps[1].onlyWhen === "snow_or_cold" && optioned.routine.steps[1].id === String(bagId), "same step, option set in place");
      const find = (list: Awaited<ReturnType<typeof kioskRoutines>>) => list.find(routine => routine.id === String(snowId))!;
      assert.deepEqual(find(await kioskRoutines(tx, H, THU, false)).steps.map(step => [step.text, step.done]), [["Breakfast", true]], "a mild day: no snow bag, ticks kept");
      assert.deepEqual(find(await kioskRoutines(tx, H, THU, true)).steps.map(step => [step.text, step.onlyWhen ?? null]), [["Breakfast", null], ["Snow bag", "snow_or_cold"]]);
      assert.equal(find(await kioskRoutines(tx, H, THU, null)).steps.length, 2, "no forecast: shown");
      // A cold day: breakfast alone doesn't finish it; on a mild day, it already counts as every step.
      const FRI = "2026-12-18";
      assert.deepEqual(await markRoutineStep(tx, { householdId: H, routineId: snowId, stepId: breakfastId, day: FRI, done: true, snowOrCold: true }), { kind: "ok", finished: false, justFinished: false, pointsEarned: 0 });
      await markRoutineStep(tx, { householdId: H, routineId: snowId, stepId: breakfastId, day: FRI, done: false, snowOrCold: true });
      assert.deepEqual(await markRoutineStep(tx, { householdId: H, routineId: snowId, stepId: breakfastId, day: FRI, done: true, snowOrCold: false }), { kind: "ok", finished: true, justFinished: true, pointsEarned: 0 });
      assert.equal((await markRoutineStep(tx, { householdId: H, routineId: snowId, stepId: bagId, day: "2026-12-21", done: true, snowOrCold: false })).kind, "missing", "a hidden step can't be ticked");
    }

    // ── When it's open (lib/routineWindowRules.ts; migration 0144 for Start) ──
    {
      await tx.execute(sql.raw(`INSERT INTO family_members (id, household_id, name, role) VALUES (4, 1, 'Ben', 'child')`));
      const steps = [{ text: "Dress", icon: "shirt" }, { text: "Teeth", icon: "toothbrush" }];
      const wake = (memberId: number) => saveRoutine(tx, { householdId: H, input: input({ memberId, name: "Wake up", points: 3, startsAt: "06:45", endsAt: "07:45", steps }), by: "p" });
      const avaWake = await wake(1);
      const benWake = await wake(4);
      const night = await saveRoutine(tx, { householdId: H, input: input({ name: "Lights out", points: 0, startsAt: "19:30", endsAt: "20:30", steps }), by: "p" });
      assert.ok(avaWake.kind === "ok" && benWake.kind === "ok" && night.kind === "ok");
      const ava = { id: Number(avaWake.routine.id), steps: avaWake.routine.steps.map(step => Number(step.id)) };
      const ben = { id: Number(benWake.routine.id), steps: benWake.routine.steps.map(step => Number(step.id)) };
      const lightsOut = { id: Number(night.routine.id), steps: night.routine.steps.map(step => Number(step.id)) };
      assert.equal(await routineSetStart(tx, H, ava.id), "06:45");
      assert.equal(await routineSetStart(tx, 2, ava.id), null, "another household's");
      const BREAK = "2026-12-22"; // a Tuesday of winter break
      const clock = (hhmm: string) => { const [h, m] = hhmm.split(":").map(Number); return h * 60 + m; };
      const off = (hhmm: string, hatchWake: string | null = null): RoutineMoment => ({ minute: clock(hhmm), schoolDay: false, hatchWake });
      const school = (hhmm: string): RoutineMoment => ({ minute: clock(hhmm), schoolDay: true, hatchWake: null });
      const tick = (routine: { id: number; steps: number[] }, at: RoutineMoment, done = true, step = 0, day = BREAK) =>
        markRoutineStep(tx, { householdId: H, routineId: routine.id, stepId: routine.steps[step], day, done, at });

      // Before 0144: Start says so, reads carry no start, and a day off stays closed.
      assert.equal((await startRoutine(tx, { householdId: H, routineId: ava.id, day: BREAK, at: off("08:00") })).kind, "needsMigration");
      assert.equal((await kioskRoutines(tx, H, BREAK)).find(routine => routine.id === String(ava.id))?.startedAt, null);
      assert.equal((await tick(ava, off("06:50"))).kind, "closed", "a day off at 6:50: nothing at the set time");
      await tx.execute(sql.raw(m0144));
      await tx.execute(sql.raw(m0144)); // safe to run twice

      // A school day: the set window (and the School morning view's morning), never the afternoon.
      assert.equal((await tick(ava, school("06:50"))).kind, "ok");
      assert.equal((await tick(ava, school("06:51"), false)).kind, "ok", "untick too");
      assert.equal((await tick(ava, school("13:00"))).kind, "closed");
      // A day off, nobody up: ticks refused, untick too.
      assert.equal((await tick(ava, off("06:50"))).kind, "closed");
      assert.equal((await tick(ava, off("06:50"), false)).kind, "closed");
      // The first Hatch wake-up opens it for as long as its set window.
      assert.equal((await tick(ava, off("07:15", "07:10"))).kind, "ok");
      assert.equal((await tick(ava, off("08:20", "07:10"))).kind, "closed", "an hour after the Hatch");
      assert.equal((await startRoutine(tx, { householdId: H, routineId: ava.id, day: BREAK, at: off("07:20", "07:10") })).kind, "open", "open already: Start isn't needed");
      // Start: refused on a school day, too early or from noon, for an evening routine, another household's, or a day it isn't on.
      assert.equal((await startRoutine(tx, { householdId: H, routineId: ava.id, day: BREAK, at: school("08:30") })).kind, "schoolDay");
      assert.equal((await startRoutine(tx, { householdId: H, routineId: ava.id, day: BREAK, at: off("03:00") })).kind, "tooEarly");
      assert.equal((await startRoutine(tx, { householdId: H, routineId: ava.id, day: BREAK, at: off("12:00") })).kind, "tooLate");
      assert.equal((await startRoutine(tx, { householdId: H, routineId: lightsOut.id, day: BREAK, at: off("08:30") })).kind, "notMorning");
      assert.equal((await startRoutine(tx, { householdId: 2, routineId: ava.id, day: BREAK, at: off("08:30") })).kind, "missing");
      assert.equal((await startRoutine(tx, { householdId: H, routineId: ava.id, day: "2026-12-20", at: off("08:30") })).kind, "notToday", "a Sunday");
      // Slept past the Hatch's hour: Start opens it for every kid in it.
      assert.deepEqual(await startRoutine(tx, { householdId: H, routineId: ava.id, day: BREAK, at: off("08:30", "07:10") }), { kind: "ok", startedAt: "08:30", started: 2 });
      assert.deepEqual(await startRoutine(tx, { householdId: H, routineId: ben.id, day: BREAK, at: off("08:40", "07:10") }), { kind: "ok", startedAt: "08:30", started: 0 }, "a second tap (another kid's) while it's open changes nothing");
      const started = await kioskRoutines(tx, H, BREAK);
      assert.deepEqual(started.filter(routine => routine.name === "Wake up").map(routine => routine.startedAt), ["08:30", "08:30"], "both kids'");
      assert.equal(started.find(routine => routine.id === String(lightsOut.id))?.startedAt, null);
      assert.equal((await tick(ben, off("08:35"))).kind, "ok");
      assert.deepEqual(await tick(ben, off("08:36"), true, 1), { kind: "ok", finished: true, justFinished: true, pointsEarned: 3 }, "a finished routine pays as before");
      assert.equal((await tick(ava, off("09:40"))).kind, "closed", "an hour after Start (plus a few minutes' grace)");
      // Once that window closed, Start opens it again (the latest time kept for both); stars are still paid once a day.
      assert.deepEqual(await startRoutine(tx, { householdId: H, routineId: ben.id, day: BREAK, at: off("10:00") }), { kind: "ok", startedAt: "10:00", started: 2 });
      assert.deepEqual((await kioskRoutines(tx, H, BREAK)).filter(routine => routine.name === "Wake up").map(routine => routine.startedAt), ["10:00", "10:00"]);
      assert.equal((await tick(ben, off("10:01"), false, 1)).kind, "finished", "a finished routine stays finished for the day");
      const again = await tick(ben, off("10:02"), true, 1);
      assert.ok(again.kind === "ok" && again.finished && again.pointsEarned === 0, "no second payment");
      assert.equal((await tick(ava, off("10:05"))).kind, "ok");
      // The next day starts closed again.
      assert.equal((await tick(ava, off("08:35"), true, 0, "2026-12-23")).kind, "closed");
      // Evening routines take ticks at any time, as before (finishing bedtime late still counts).
      assert.equal((await tick(lightsOut, off("20:00"))).kind, "ok");
      assert.equal((await tick(lightsOut, school("08:00"), false)).kind, "ok");
      assert.equal((await tick(lightsOut, off("21:00"))).kind, "ok");

      // An early tap (5:30, closed at 6:30) doesn't lock anyone out: the Hatch still opens it.
      const EARLY = "2026-12-29"; // the next Tuesday of the break
      assert.deepEqual(await startRoutine(tx, { householdId: H, routineId: ava.id, day: EARLY, at: off("05:30") }), { kind: "ok", startedAt: "05:30", started: 2 });
      assert.equal((await tick(ben, off("06:40"), true, 0, EARLY)).kind, "closed");
      assert.equal((await tick(ben, off("07:05", "07:00"), true, 0, EARLY)).kind, "ok", "opened by the Hatch at 7");
      assert.equal((await startRoutine(tx, { householdId: H, routineId: ben.id, day: EARLY, at: off("07:10", "07:00") })).kind, "open");
      // No Hatch: a brother up at 6:40 starts it again.
      const LATER = "2026-12-30";
      assert.equal((await startRoutine(tx, { householdId: H, routineId: ava.id, day: LATER, at: off("05:30") })).kind, "ok");
      assert.deepEqual(await startRoutine(tx, { householdId: H, routineId: ben.id, day: LATER, at: off("06:40") }), { kind: "ok", startedAt: "06:40", started: 2 });
      assert.deepEqual(await startRoutine(tx, { householdId: H, routineId: ava.id, day: LATER, at: off("06:41") }), { kind: "ok", startedAt: "06:40", started: 0 });
      assert.equal((await tick(ava, off("06:45"), true, 0, LATER)).kind, "ok");
      const rows = await tx.execute(sql`SELECT count(*)::int AS n FROM kid_routine_starts WHERE day = ${LATER}`);
      assert.equal((rows.rows[0] as { n: number }).n, 2, "one row per routine a day");
      // Deleting a routine deletes its starts.
      assert.equal(await deleteRoutine(tx, H, ava.id), true);
      const left = await tx.execute(sql`SELECT count(*)::int AS n FROM kid_routine_starts WHERE routine_id = ${ava.id}`);
      assert.equal((left.rows[0] as { n: number }).n, 0);
    }

    // ── Kids' workouts on the gym screen (migration 0151) ──
    {
      const m0151 = await readFileAsync(path.join(migrationsDir, "0151_gym_kid_workouts.sql"), "utf8");
      const exercises = [{ text: "10 push-ups", icon: "dumbbell" }, { text: "20 jumping jacks", icon: "jump" }];
      const gymInput = (over: Record<string, unknown> = {}) => {
        const result = parseRoutineInput({ memberIds: [1, 4], name: "Strong", days: 127, showsOn: "gym", sets: 2, steps: exercises, ...over });
        assert.ok(result.ok);
        return result.value;
      };

      // Before 0151: every routine reads as the kitchen's, a gym workout can't be saved, and the gym screen has none.
      assert.ok((await listRoutines(tx, H)).every(routine => routine.showsOn === "kitchen" && routine.sets === 3));
      assert.equal((await saveRoutine(tx, { householdId: H, input: gymInput(), by: "p" })).kind, "needsMigration");
      assert.deepEqual(await gymKidWorkouts(tx, H, MON), []);
      const before = await saveRoutine(tx, { householdId: H, input: input({ name: "Hat", points: 0, steps: [{ text: "Hat on", icon: "shirt" }] }), by: "p" });
      assert.ok(before.kind === "ok" && before.routine.showsOn === "kitchen", "a kitchen routine still saves");
      assert.equal((await markGymSet(tx, { householdId: H, routineId: Number(before.routine.id), set: 1, day: MON, done: true })).kind, "missing", "a kitchen routine has no sets");
      await tx.execute(sql.raw(m0151));
      await tx.execute(sql.raw(m0151)); // safe to run twice
      await tx.execute(sql.raw(`
        UPDATE family_members SET birth_date = '2014-03-01' WHERE id = 4;
        UPDATE family_members SET birth_date = '2016-05-01' WHERE id = 1;
        INSERT INTO family_members (id, household_id, name, role, birth_date) VALUES (5, 1, 'Cleo Rose', 'child', '2019-01-01'), (6, 1, 'Dot', 'child', NULL);
      `));
      assert.ok((await listRoutines(tx, H)).every(routine => routine.showsOn === "kitchen"), "routines from before stay the kitchen's");

      // One workout for two kids at once: one routine each, alike, all or none.
      assert.equal((await saveRoutine(tx, { householdId: H, input: gymInput({ memberIds: [1, 2] }), by: "p" })).kind, "noKid", "a parent isn't a kid");
      const made = await saveRoutine(tx, { householdId: H, input: gymInput(), by: "p" });
      assert.ok(made.kind === "ok" && made.copies.length === 1);
      assert.deepEqual([made.routine, ...made.copies].map(r => [r.memberId, r.name, r.showsOn, r.sets, r.points, r.startsAt, r.endsAt, r.steps.length]),
        [["1", "Strong", "gym", 2, 1, "00:00", "23:59", 2], ["4", "Strong", "gym", 2, 1, "00:00", "23:59", 2]]);
      const avaGym = Number(made.routine.id);
      const benGym = Number(made.copies[0].id);
      assert.ok((await listRoutines(tx, H)).some(routine => routine.id === String(avaGym) && routine.showsOn === "gym"), "the app lists it, marked");

      // The kitchen never sees one: not listed, ticked, started or timed.
      for (const day of [MON, TUE]) assert.ok(!(await kioskRoutines(tx, H, day, true)).some(routine => routine.name === "Strong"), "not in the kitchen's routines");
      assert.equal((await markRoutineStep(tx, { householdId: H, routineId: avaGym, stepId: Number(made.routine.steps[0].id), day: MON, done: true })).kind, "missing");
      assert.equal((await startRoutine(tx, { householdId: H, routineId: avaGym, day: "2026-12-22", at: { minute: 480, schoolDay: false, hatchWake: null } })).kind, "missing");
      assert.equal(await routineSetStart(tx, H, avaGym), null);

      // The gym screen: today's, oldest kid first, first names only.
      let gym = await gymKidWorkouts(tx, H, MON);
      assert.deepEqual(gym.map(w => [w.kidName, w.name, w.sets, w.setsDone, w.finished, w.points]), [["Ben", "Strong", 2, 0, false, 1], ["Ava", "Strong", 2, 0, false, 1]]);
      assert.deepEqual(gym[0].exercises.map(e => [e.text, e.icon]), [["10 push-ups", "dumbbell"], ["20 jumping jacks", "jump"]]);
      assert.deepEqual(await gymKidWorkouts(tx, 2, MON), [], "another household's screen sees none");
      assert.ok(!(await gymKidWorkouts(tx, H, MON)).some(w => w.name === "Hat" || w.name === "Morning"), "never a kitchen routine");

      // Sets go in order; the last one done can be taken back; a double tap changes nothing.
      const set = (routineId: number, n: number, done = true, day = MON, householdId = H) => markGymSet(tx, { householdId, routineId, set: n, day, done });
      assert.equal((await set(avaGym, 2)).kind, "order", "set 2 before set 1");
      assert.equal((await set(avaGym, 3)).kind, "order", "past the last set");
      assert.equal((await set(avaGym, 1, true, MON, 2)).kind, "missing", "another household's");
      assert.equal((await set(avaGym, 1, true, SUN.replace("13", "20"))).kind, "ok", "on every day it's set for");
      const one = await set(avaGym, 1);
      assert.ok(one.kind === "ok" && one.setsDone === 1 && !one.finished);
      const twice = await set(avaGym, 1);
      assert.ok(twice.kind === "ok" && twice.setsDone === 1, "a double tap");
      const notDone = await set(avaGym, 2, false);
      assert.ok(notDone.kind === "ok" && notDone.setsDone === 1, "taking back a set not done: nothing");
      const back = await set(avaGym, 1, false);
      assert.ok(back.kind === "ok" && back.setsDone === 0, "the last set done, taken back");
      await set(avaGym, 1);
      const owed = await balanceOf(tx, H, 1);
      const last = await set(avaGym, 2);
      assert.ok(last.kind === "ok" && last.finished && last.justFinished && last.pointsEarned === 1 && last.setsDone === 2 && last.memberId === 1);
      assert.equal(await balanceOf(tx, H, 1), owed + 1, "paid at once, no approval");
      const again = await set(avaGym, 2);
      assert.ok(again.kind === "ok" && again.finished && !again.justFinished && again.pointsEarned === 0, "once a day");
      assert.equal((await set(avaGym, 2, false)).kind, "finished", "finished stays finished");
      assert.equal((await set(avaGym, 1, false)).kind, "finished");
      assert.equal(await balanceOf(tx, H, 1), owed + 1);
      const ledger = await tx.execute(sql`SELECT description, created_by FROM point_transactions WHERE routine_id = ${avaGym}`);
      assert.deepEqual(ledger.rows, [{ description: "Gym workout: Strong", created_by: "wall-screen" }]);
      gym = await gymKidWorkouts(tx, H, MON);
      assert.deepEqual(gym.map(w => [w.kidName, w.setsDone, w.finished]), [["Ben", 0, false], ["Ava", 2, true]]);
      assert.deepEqual((await gymKidWorkouts(tx, H, TUE)).map(w => w.setsDone), [0, 0], "a new day starts over");

      // Fewer sets after some were done: one short until the last tap, which pays.
      const benSets = (sets: number) => saveRoutine(tx, { householdId: H, id: benGym, input: gymInput({ memberIds: [4], sets }), by: "p" });
      assert.equal((await benSets(3)).kind, "ok");
      await set(benGym, 1, true, TUE);
      await set(benGym, 2, true, TUE);
      assert.equal((await benSets(2)).kind, "ok");
      assert.deepEqual((await gymKidWorkouts(tx, H, TUE)).filter(w => w.kidName === "Ben").map(w => [w.sets, w.setsDone, w.finished]), [[2, 1, false]]);
      const benLast = await set(benGym, 2, true, TUE);
      assert.ok(benLast.kind === "ok" && benLast.justFinished && benLast.pointsEarned === 1);

      // Copy to…: the same workout for other kids, skipping its own kid and a kid who has one by that name there.
      const copied = await copyRoutine(tx, { householdId: H, id: avaGym, memberIds: [1, 4, 5], by: "p" });
      assert.ok(copied.kind === "ok");
      assert.deepEqual(copied.made.map(r => [r.memberId, r.name, r.showsOn, r.sets, r.points, r.steps.map(step => step.text).join("|")]),
        [["5", "Strong", "gym", 2, 1, "10 push-ups|20 jumping jacks"]]);
      assert.deepEqual(copied.skipped, [{ memberId: "1", why: "own" }, { memberId: "4", why: "has" }]);
      const cleoGym = Number(copied.made[0].id);
      assert.deepEqual((await gymKidWorkouts(tx, H, MON)).map(w => w.kidName), ["Ben", "Ava", "Cleo"], "a first name only");
      // A kitchen routine with that name doesn't count; any case does.
      assert.equal((await saveRoutine(tx, { householdId: H, input: input({ memberId: 6, name: "strong", points: 0, steps: [{ text: "Run", icon: "run" }] }), by: "p" })).kind, "ok");
      const toDot = await copyRoutine(tx, { householdId: H, id: avaGym, memberIds: [6], by: "p" });
      assert.ok(toDot.kind === "ok" && toDot.made.length === 1 && toDot.made[0].showsOn === "gym");
      const dotAgain = await copyRoutine(tx, { householdId: H, id: cleoGym, memberIds: [6], by: "p" });
      assert.ok(dotAgain.kind === "ok" && dotAgain.made.length === 0 && dotAgain.skipped[0]?.why === "has");
      assert.equal((await copyRoutine(tx, { householdId: H, id: avaGym, memberIds: [5, 2], by: "p" })).kind, "noKid", "all or none");
      assert.equal((await copyRoutine(tx, { householdId: 2, id: avaGym, memberIds: [3], by: "p" })).kind, "missing", "another household's");
      // Moved to the kitchen, it's the kitchen's (and off the gym screen).
      assert.equal((await saveRoutine(tx, { householdId: H, id: cleoGym, input: input({ memberId: 5, name: "Strong", points: 0, steps: exercises }), by: "p" })).kind, "ok");
      assert.ok((await kioskRoutines(tx, H, MON)).some(routine => routine.id === String(cleoGym)));
      assert.ok(!(await gymKidWorkouts(tx, H, MON)).some(w => w.id === String(cleoGym)));
      // Deleting one deletes its sets.
      assert.equal(await deleteRoutine(tx, H, benGym), true);
      const sets = await tx.execute(sql`SELECT count(*)::int AS n FROM kid_routine_sets WHERE routine_id = ${benGym}`);
      assert.equal((sets.rows[0] as { n: number }).n, 0);
    }

    // Deleting: only within the household; the ledger row keeps its history.
    assert.equal(await deleteRoutine(tx, 2, routineId), false);
    assert.equal(await deleteRoutine(tx, H, routineId), true);
    assert.equal(await balanceOf(tx, H, 1), 11, "points already earned stay (10, plus the gym's 1)");

    throw new Rollback();
  });
} catch (err) {
  if (!(err instanceof Rollback)) throw err;
} finally {
  await pool.end();
}

console.log("kid routines tests passed");
