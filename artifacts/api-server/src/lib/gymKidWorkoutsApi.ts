/**
 * Kids' gym workouts for the owner's assistant (owner, 2026-12-24: Harper loads
 * the kids' workouts at 6 AM alongside the parents'), and
 * for any parent: routes/gymKidWorkouts.ts. A kid's gym workout is one of their
 * routines with `shows_on = 'gym'` (lib/kidRoutines.ts, migration 0151); these
 * reads and writes only ever touch gym ones, never the kitchen's.
 *
 * - One workout for several kids is one routine per kid (as the app makes
 *   them), all carrying the same `external_id` (migration 0154, unique per
 *   household and kid). A PUT by that id is the whole workout: kids listed get
 *   theirs made or brought in line, kids not listed lose theirs.
 * - A PUT changes only what differs, so the same body twice changes nothing.
 *   Today's set taps (kid_routine_sets) and a finished day (kid_routine_days)
 *   belong to the routine row, which a change keeps. Exercises are matched by
 *   their words: one that stays keeps its row (and any per-exercise setting the
 *   request doesn't mention); one that's gone is deleted; a new one is added.
 * - Stars are paid by the gym screen when the last set is done, once a day per
 *   routine (the ledger's index) and, for these, once a day per kid and
 *   external id (kid_routine_external_days): a kid dropped and added back the
 *   same day starts finished and can't be paid again. Changing the stars never
 *   takes back what was paid.
 * - `date`: for that one day only (`on_date`). Its `days` holds the date's
 *   weekday. Past ones don't count toward the 40 routines or show in Kids →
 *   Routines (lib/kidRoutines.ts isPastDate), and writes here delete them two
 *   weeks on.
 *
 * Until 0154 is applied every function here answers "needsMigration" (503).
 * Never logs names, titles or exercises.
 */
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { kidRoutineDaysTable, kidRoutineStepsTable, kidRoutinesTable } from "@workspace/db";
import { cleanExternalId, EXTERNAL_ID_RULE } from "./agentSync";
import {
  GYM_ALL_DAY, GYM_POINTS_DEFAULT, ROUTINE_ICONS, ROUTINE_KIDS_MAX, ROUTINE_NAME_MAX, ROUTINE_POINTS_MAX, ROUTINE_SETS_DEFAULT,
  ROUTINE_SETS_MAX, ROUTINES_MAX, STEP_TEXT_MAX, STEPS_MAX, childOf, countRoutines, dayBit, lockHouseholdRoutines, realDate, type Executor, type RoutineIcon,
} from "./kidRoutines";
import { DATE_AHEAD_DAYS } from "./kidRoutines";
import { canWriteOnceAtEnd, ONCE_AT_END, ONLY_END_GAMES, setOnceAtEnd } from "./kidRoutines";
import { cleanRoutineText, isScoreKind, SCORE_KINDS, type ScoreKind } from "./kidRoutines";
import { rememberKeepScore, settleKeepScore } from "./kidExerciseScores";
import { guessRoutineIcon } from "./routineIconGuess";
import { addMaintenanceDays } from "./maintenanceDates";

export const DAY_NAMES = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"] as const;
const LONG_DAY_NAMES = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
export { DATE_AHEAD_DAYS };
/** One-day workouts are deleted this long after their day. */
const DATED_KEEP_DAYS = 14;
/** Payout records (kid_routine_external_days) are kept this long. */
const PAID_KEEP_DAYS = 30;

export interface GymWorkoutInput {
  memberIds: number[];
  title: string;
  sets: number;
  stars: number;
  /** Weekday bit mask, Sunday = 1. A one-day workout's is its date's weekday. */
  days: number;
  date: string | null;
  /** keepScore undefined: not said, so the kid's setting for those words stays (settleKeepScore); null: off. */
  exercises: Array<{ text: string; icon: RoutineIcon; keepScore?: ScoreKind | null; onceAtEnd?: boolean }>;
  /** undefined = not given (keep), null = none. */
  externalId: string | null | undefined;
}

type Parsed = { ok: true; value: GymWorkoutInput } | { ok: false; error: string };

const utcToday = (now: Date) => now.toISOString().slice(0, 10);

/** `days` as names ("mon"…), oldest first from Sunday. */
export function dayNames(days: number): string[] {
  return DAY_NAMES.filter((_, index) => days & (1 << index));
}

function parseDays(value: unknown): number | null {
  if (typeof value === "number") return Number.isInteger(value) && value >= 1 && value <= 127 ? value : null;
  if (!Array.isArray(value) || !value.length || value.length > 7) return null;
  let days = 0;
  for (const raw of value) {
    if (typeof raw !== "string") return null;
    const name = raw.trim().toLowerCase();
    const index = LONG_DAY_NAMES.findIndex(day => day === name || day.slice(0, 3) === name);
    if (index < 0) return null;
    days |= 1 << index;
  }
  return days;
}

/**
 * A workout from a request, checked as the app checks a routine (lib/kidRoutines.ts parseRoutineInput): 1–8 kids,
 * a title up to 40, 1–5 sets, 0–1000 stars, 1–12 exercises of up to 60 characters each, and `days` (weekday names or
 * the bit mask) or one `date` (YYYY-MM-DD, yesterday to 60 days ahead), not both. An exercise's icon is optional; one
 * left out is guessed from its words (lib/routineIconGuess.ts). `name`, `points` and `steps` are taken for `title`,
 * `stars` and `exercises`, as the app's own routes call them.
 */
export function parseGymWorkout(body: unknown, now = new Date()): Parsed {
  if (!body || typeof body !== "object" || Array.isArray(body)) return { ok: false, error: "Send the workout as a JSON object" };
  const input = body as Record<string, unknown>;
  const rawKids = Array.isArray(input.memberIds) ? input.memberIds : input.memberId !== undefined ? [input.memberId] : [];
  const memberIds = [...new Set(rawKids.map(Number))];
  if (!memberIds.length || !memberIds.every(id => Number.isInteger(id) && id > 0 && id <= 2_147_483_647)) {
    return { ok: false, error: "memberIds: one or more kids' family member ids (GET /api/family-members, role \"child\")" };
  }
  if (memberIds.length > ROUTINE_KIDS_MAX) return { ok: false, error: `memberIds: up to ${ROUTINE_KIDS_MAX} kids` };
  const rawTitle = input.title ?? input.name;
  const title = typeof rawTitle === "string" ? cleanRoutineText(rawTitle) : "";
  if (!title || title.length > ROUTINE_NAME_MAX) return { ok: false, error: `title: 1 to ${ROUTINE_NAME_MAX} characters` };
  const absent = (value: unknown) => value === undefined || value === null;
  const sets = absent(input.sets) ? ROUTINE_SETS_DEFAULT : Number(input.sets);
  if (!Number.isInteger(sets) || sets < 1 || sets > ROUTINE_SETS_MAX) return { ok: false, error: `sets: a whole number from 1 to ${ROUTINE_SETS_MAX}` };
  const rawStars = input.stars ?? input.points;
  const stars = absent(rawStars) ? GYM_POINTS_DEFAULT : Number(rawStars);
  if (!Number.isInteger(stars) || stars < 0 || stars > ROUTINE_POINTS_MAX) return { ok: false, error: `stars: a whole number from 0 to ${ROUTINE_POINTS_MAX}` };
  const hasDays = !absent(input.days);
  const hasDate = !absent(input.date);
  if (hasDays === hasDate) return { ok: false, error: "Send either days (like [\"mon\",\"wed\",\"fri\"]) or one date (YYYY-MM-DD), not both" };
  let days = 0;
  let date: string | null = null;
  if (hasDate) {
    if (typeof input.date !== "string" || !realDate(input.date)) return { ok: false, error: "date: a real date as YYYY-MM-DD" };
    const today = utcToday(now);
    if (input.date < addMaintenanceDays(today, -1) || input.date > addMaintenanceDays(today, DATE_AHEAD_DAYS)) {
      return { ok: false, error: `date: from yesterday to ${DATE_AHEAD_DAYS} days ahead` };
    }
    date = input.date;
    days = dayBit(date);
  } else {
    const parsed = parseDays(input.days);
    if (parsed === null) return { ok: false, error: "days: weekday names like [\"mon\",\"wed\",\"fri\"] (or the bit mask 1–127, Sunday = 1)" };
    days = parsed;
  }
  const rawExercises = input.exercises ?? input.steps;
  if (!Array.isArray(rawExercises) || rawExercises.length < 1 || rawExercises.length > STEPS_MAX) {
    return { ok: false, error: `exercises: 1 to ${STEPS_MAX}` };
  }
  const exercises: GymWorkoutInput["exercises"] = [];
  for (const raw of rawExercises) {
    const item = typeof raw === "string" ? { text: raw } : raw && typeof raw === "object" ? raw as Record<string, unknown> : {};
    const text = typeof item.text === "string" ? cleanRoutineText(item.text) : "";
    if (!text || text.length > STEP_TEXT_MAX) return { ok: false, error: `exercises: each one's text is 1 to ${STEP_TEXT_MAX} characters` };
    let icon: RoutineIcon;
    if (absent(item.icon) || item.icon === "") icon = guessRoutineIcon(text) as RoutineIcon;
    else if (typeof item.icon === "string" && (ROUTINE_ICONS as readonly string[]).includes(item.icon)) icon = item.icon as RoutineIcon;
    else return { ok: false, error: `exercises: icon is one of ${ROUTINE_ICONS.join(", ")} (or leave it out to have one picked from the words)` };
    // A guess outside the set can't happen (test:kid-routines), but the stored icon must be one.
    if (!(ROUTINE_ICONS as readonly string[]).includes(icon)) icon = "star";
    let keepScore: ScoreKind | null | undefined;
    if (item.keepScore === undefined) keepScore = undefined;
    else if (item.keepScore === null || item.keepScore === "off") keepScore = null;
    else if (isScoreKind(item.keepScore)) keepScore = item.keepScore;
    else return { ok: false, error: `exercises: keepScore is one of off, ${SCORE_KINDS.join(", ")} (or leave it out to keep the kid's setting)` };
    if (!absent(item.onceAtEnd) && typeof item.onceAtEnd !== "boolean") return { ok: false, error: "exercises: onceAtEnd is true or false (or leave it out)" };
    exercises.push({ text, icon, ...(keepScore === undefined ? {} : { keepScore }), ...(typeof item.onceAtEnd === "boolean" ? { onceAtEnd: item.onceAtEnd } : {}) });
  }
  if (exercises.every(step => step.onceAtEnd)) return { ok: false, error: `exercises: ${ONLY_END_GAMES.toLowerCase()}` };
  const externalId = cleanExternalId(input.externalId);
  if (externalId === false) return { ok: false, error: EXTERNAL_ID_RULE };
  return { ok: true, value: { memberIds, title, sets, stars, days, date, exercises, externalId } };
}

// ---------------------------------------------------------------------------

export class GymApiNeedsMigration extends Error {
  constructor() { super("GYM_KID_WORKOUTS_NEED_MIGRATION"); }
}

/** Whether 0154 is there (asked on every call; these are rare). */
async function ready(ex: Executor): Promise<boolean> {
  const result = await ex.execute(sql`SELECT
    EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = 'kid_routines' AND column_name = 'external_id')
    AND to_regclass('kid_routine_external_days') IS NOT NULL AS ok`);
  return (result.rows[0] as { ok: boolean } | undefined)?.ok === true;
}
async function requireReady(ex: Executor) {
  if (!(await ready(ex))) throw new GymApiNeedsMigration();
}

interface Row { id: number; memberId: number; memberName: string; title: string; days: number; stars: number; sets: number; date: string | null; externalId: string | null }
interface Exercise { id: number; text: string; icon: string; position: number; keepScore: ScoreKind | null; onceAtEnd: boolean }
/** "off" or how a kid's score is kept for an exercise (migration 0155). */
export type KeepScoreJson = ScoreKind | "off";

export interface GymWorkoutJson {
  id: string;
  memberId: string;
  /** The kid's first name. */
  memberName: string;
  title: string;
  sets: number;
  stars: number;
  /** Weekday names; a one-day workout's is its date's. */
  days: string[];
  /** YYYY-MM-DD for a one-day workout, else null. */
  date: string | null;
  exercises: Array<{ id: string; text: string; icon: string; keepScore: KeepScoreJson; onceAtEnd: boolean }>;
  externalId: string | null;
}

async function readRows(ex: Executor, householdId: number, where: ReturnType<typeof sql>): Promise<Row[]> {
  const result = await ex.execute(sql`
    SELECT r.id, r.member_id, fm.name AS member_name, r.name, r.days, r.points, r.sets, r.on_date::text AS on_date, r.external_id
    FROM kid_routines r JOIN family_members fm ON fm.id = r.member_id
    WHERE r.household_id = ${householdId} AND r.shows_on = 'gym' AND ${where}
    ORDER BY fm.birth_date ASC NULLS LAST, fm.name, r.id`);
  return (result.rows as Array<Record<string, unknown>>).map(row => ({
    id: Number(row.id), memberId: Number(row.member_id), memberName: String(row.member_name ?? "").trim().split(/\s+/)[0] ?? "",
    title: String(row.name), days: Number(row.days), stars: Number(row.points), sets: Number(row.sets),
    date: (row.on_date as string | null) ?? null, externalId: (row.external_id as string | null) ?? null,
  }));
}

async function exercisesOf(ex: Executor, ids: number[]): Promise<Map<number, Exercise[]>> {
  const by = new Map<number, Exercise[]>();
  if (!ids.length) return by;
  const rows = await ex.select({
    id: kidRoutineStepsTable.id, routineId: kidRoutineStepsTable.routineId, text: kidRoutineStepsTable.text, icon: kidRoutineStepsTable.icon,
    position: kidRoutineStepsTable.position, keepScore: sql<string | null>`to_jsonb(${kidRoutineStepsTable}) ->> 'keeps_score'`,
    onceAtEnd: ONCE_AT_END,
  })
    .from(kidRoutineStepsTable).where(inArray(kidRoutineStepsTable.routineId, ids))
    .orderBy(asc(kidRoutineStepsTable.routineId), asc(kidRoutineStepsTable.position), asc(kidRoutineStepsTable.id));
  for (const row of rows) {
    const list = by.get(row.routineId) ?? [];
    list.push({ ...row, keepScore: isScoreKind(row.keepScore) ? row.keepScore : null });
    by.set(row.routineId, list);
  }
  return by;
}

async function toJson(ex: Executor, rows: Row[]): Promise<GymWorkoutJson[]> {
  const exercises = await exercisesOf(ex, rows.map(row => row.id));
  return rows.map(row => ({
    id: String(row.id), memberId: String(row.memberId), memberName: row.memberName, title: row.title, sets: row.sets, stars: row.stars,
    days: dayNames(row.days), date: row.date,
    exercises: (exercises.get(row.id) ?? []).map(step => ({ id: String(step.id), text: step.text, icon: step.icon, keepScore: step.keepScore ?? "off", onceAtEnd: step.onceAtEnd })),
    externalId: row.externalId,
  }));
}

const notPast = (now: Date) => sql`(r.on_date IS NULL OR r.on_date >= ${addMaintenanceDays(utcToday(now), -1)}::date)`;

/** The household's kids' gym workouts, one per kid; one-day ones that are over only with `includePast`. */
export async function listGymWorkouts(ex: Executor, householdId: number, opts: { externalId?: string; includePast?: boolean } = {}, now = new Date()): Promise<GymWorkoutJson[]> {
  await requireReady(ex);
  const filters = [opts.includePast ? sql`true` : notPast(now), opts.externalId !== undefined ? sql`r.external_id = ${opts.externalId}` : sql`true`];
  return toJson(ex, await readRows(ex, householdId, sql.join(filters, sql` AND `)));
}

export async function getGymWorkout(ex: Executor, householdId: number, id: number): Promise<GymWorkoutJson | null> {
  await requireReady(ex);
  const [row] = await toJson(ex, await readRows(ex, householdId, sql`r.id = ${id}`));
  return row ?? null;
}

export type WriteResult =
  | { kind: "ok"; created: boolean; changed: boolean; workouts: GymWorkoutJson[] }
  | { kind: "noKid" } | { kind: "tooMany" } | { kind: "missing" } | { kind: "taken" } | { kind: "oneKid" }
  /** Keep score was asked for before migration 0155. */
  | { kind: "needsScores" }
  /** Once at the end was asked for before migration 0162. */
  | { kind: "needsEndGames" }
  /** With the settings kept from before, every exercise would be once at the end. */
  | { kind: "onlyEndGames" };

class OnlyEndGames extends Error {}

/** Keep score turned on needs 0155; off or left out works without it. */
async function scoresAllowed(tx: Executor, input: GymWorkoutInput): Promise<boolean> {
  return !input.exercises.some(step => step.keepScore) || scoresReady(tx);
}

/** Whether kid_routine_steps has keeps_score (migration 0155). */
async function scoresReady(tx: Executor): Promise<boolean> {
  const result = await tx.execute(sql`SELECT 1 FROM information_schema.columns
    WHERE table_schema = current_schema() AND table_name = 'kid_routine_steps' AND column_name = 'keeps_score' LIMIT 1`);
  return result.rows.length > 0;
}

/**
 * Each exercise's Keep score for this kid, read before anything changes: what the request said, else the kid's
 * setting for those words (a parent's Off included). What was said is remembered as the parent's choice, as in the app.
 */
async function keepScoresFor(tx: Executor, householdId: number, memberId: number, input: GymWorkoutInput): Promise<Array<ScoreKind | null>> {
  const kinds = await settleKeepScore(tx, householdId, memberId, input.exercises);
  await rememberKeepScore(tx, householdId, memberId, input.exercises);
  return kinds;
}
const setKeepScore = (tx: Executor, stepId: number, kind: ScoreKind | null) => tx.execute(sql`UPDATE kid_routine_steps SET keeps_score = ${kind} WHERE id = ${stepId}`);

/** Deletes one-day workouts two weeks past and payout records a month old. Inside the caller's transaction. */
async function prune(tx: Executor, householdId: number, now: Date) {
  const today = utcToday(now);
  await tx.execute(sql`DELETE FROM kid_routines WHERE household_id = ${householdId} AND shows_on = 'gym'
    AND on_date IS NOT NULL AND on_date < ${addMaintenanceDays(today, -DATED_KEEP_DAYS)}::date`);
  await tx.execute(sql`DELETE FROM kid_routine_external_days WHERE household_id = ${householdId}
    AND day < ${addMaintenanceDays(today, -PAID_KEEP_DAYS)}::date`);
}

/** Makes one kid's routine. A kid already paid today for this external id starts finished (no second payout). */
async function insertOne(tx: Executor, householdId: number, memberId: number, input: GymWorkoutInput, kinds: Array<ScoreKind | null>, externalId: string | null, by: string, now: Date): Promise<number> {
  const [routine] = await tx.insert(kidRoutinesTable).values({
    householdId, memberId, name: input.title, days: input.days, startsAt: GYM_ALL_DAY.startsAt, endsAt: GYM_ALL_DAY.endsAt,
    points: input.stars, showsOn: "gym", sets: input.sets, createdBy: by,
  }).returning({ id: kidRoutinesTable.id });
  await tx.execute(sql`UPDATE kid_routines SET on_date = ${input.date}::date, external_id = ${externalId} WHERE id = ${routine.id}`);
  const steps = await tx.insert(kidRoutineStepsTable).values(input.exercises.map((step, position) => ({ routineId: routine.id, position, text: step.text, icon: step.icon })))
    .returning({ id: kidRoutineStepsTable.id });
  for (const [i, step] of steps.entries()) {
    if (kinds[i]) await setKeepScore(tx, step.id, kinds[i]);
    if (input.exercises[i].onceAtEnd) await setOnceAtEnd(tx, step.id, true);
  }
  if (externalId !== null) {
    const paid = await tx.execute(sql`SELECT day::text AS day FROM kid_routine_external_days
      WHERE household_id = ${householdId} AND external_id = ${externalId} AND member_id = ${memberId}
        AND day >= ${addMaintenanceDays(utcToday(now), -1)}::date`);
    const days = (paid.rows as Array<{ day: string }>).map(row => row.day);
    if (days.length) await tx.insert(kidRoutineDaysTable).values(days.map(day => ({ routineId: routine.id, day }))).onConflictDoNothing();
  }
  return routine.id;
}

/** Records a routine's finished days from yesterday (UTC) on as paid under `externalId`. */
async function notePaidDays(tx: Executor, row: Row, externalId: string) {
  await tx.execute(sql`INSERT INTO kid_routine_external_days (household_id, external_id, member_id, day)
    SELECT r.household_id, ${externalId}, ${row.memberId}::int, d.day FROM kid_routine_days d JOIN kid_routines r ON r.id = d.routine_id
    WHERE d.routine_id = ${row.id} AND d.day >= ${addMaintenanceDays(utcToday(new Date()), -1)}::date
    ON CONFLICT DO NOTHING`);
}

const sameWords = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/**
 * Brings one kid's routine in line with `input`, changing only what differs. Exercises are matched by their words,
 * so one that stays keeps its row; today's sets and a finished day aren't touched. Answers whether anything changed.
 */
async function updateOne(tx: Executor, row: Row, input: GymWorkoutInput, kinds: Array<ScoreKind | null>, externalId: string | null | undefined): Promise<boolean> {
  let changed = false;
  const nextExternal = externalId === undefined ? row.externalId : externalId;
  if (row.title !== input.title || row.days !== input.days || row.stars !== input.stars || row.sets !== input.sets
    || row.date !== input.date || row.externalId !== nextExternal) {
    await tx.execute(sql`UPDATE kid_routines SET name = ${input.title}, days = ${input.days}, points = ${input.stars}, sets = ${input.sets},
      on_date = ${input.date}::date, external_id = ${nextExternal}, updated_at = now() WHERE id = ${row.id}`);
    changed = true;
  }
  // A new id: the days this routine already finished count as paid under it too, so a drop and re-add under the
  // new id can't pay that kid again (security review, 2026-12-24).
  if (nextExternal !== null && nextExternal !== row.externalId) await notePaidDays(tx, row, nextExternal);
  const old = (await exercisesOf(tx, [row.id])).get(row.id) ?? [];
  const unused = [...old];
  const keep: Array<{ step: Exercise; position: number; icon: string }> = [];
  const add: Array<{ position: number; text: string; icon: string }> = [];
  input.exercises.forEach((exercise, position) => {
    const index = unused.findIndex(step => sameWords(step.text, exercise.text));
    if (index < 0) add.push({ position, text: exercise.text, icon: exercise.icon });
    else keep.push({ step: unused.splice(index, 1)[0], position, icon: exercise.icon });
  });
  // Left out keeps what the same words had, which could leave nothing in the sets: refused, and nothing is changed.
  if (keep.every(({ step, position }) => input.exercises[position].onceAtEnd ?? step.onceAtEnd) && add.every(({ position }) => input.exercises[position].onceAtEnd)) throw new OnlyEndGames();
  if (unused.length) {
    await tx.delete(kidRoutineStepsTable).where(inArray(kidRoutineStepsTable.id, unused.map(step => step.id)));
    changed = true;
  }
  for (const { step, position, icon } of keep) {
    const text = input.exercises[position].text;
    if (step.position !== position || step.icon !== icon || step.text !== text) {
      await tx.update(kidRoutineStepsTable).set({ position, icon, text }).where(eq(kidRoutineStepsTable.id, step.id));
      changed = true;
    }
    // Keep score left out leaves a kept exercise as it is; only what was said changes it.
    if (input.exercises[position].keepScore !== undefined && step.keepScore !== (kinds[position] ?? null)) {
      await setKeepScore(tx, step.id, kinds[position] ?? null);
      changed = true;
    }
    const onceAtEnd = input.exercises[position].onceAtEnd;
    if (onceAtEnd !== undefined && step.onceAtEnd !== onceAtEnd) {
      await setOnceAtEnd(tx, step.id, onceAtEnd);
      changed = true;
    }
  }
  if (add.length) {
    const made = await tx.insert(kidRoutineStepsTable).values(add.map(step => ({ routineId: row.id, ...step }))).returning({ id: kidRoutineStepsTable.id });
    for (const [i, step] of made.entries()) {
      if (kinds[add[i].position]) await setKeepScore(tx, step.id, kinds[add[i].position]);
      if (input.exercises[add[i].position].onceAtEnd) await setOnceAtEnd(tx, step.id, true);
    }
    changed = true;
  }
  return changed;
}

async function allChildren(tx: Executor, householdId: number, memberIds: number[]): Promise<boolean> {
  for (const memberId of memberIds) if (!(await childOf(tx, householdId, memberId))) return false;
  return true;
}

function isUniqueViolation(err: unknown): boolean {
  const e = err as { code?: unknown; cause?: { code?: unknown } } | null;
  return (e?.code ?? e?.cause?.code) === "23505";
}

async function inTransaction(ex: Executor, householdId: number, now: Date, work: (tx: Executor) => Promise<WriteResult>): Promise<WriteResult> {
  await requireReady(ex);
  try {
    return await ex.transaction(async tx => {
      await lockHouseholdRoutines(tx, householdId);
      await prune(tx, householdId, now);
      return work(tx);
    });
  } catch (err) {
    if (err instanceof OnlyEndGames) return { kind: "onlyEndGames" };
    if (isUniqueViolation(err)) return { kind: "taken" };
    throw err;
  }
}

/** A new workout, one routine per kid (with `externalId`, all sharing it; "taken" if the household already has it). */
export async function createGymWorkout(ex: Executor, args: { householdId: number; input: GymWorkoutInput; by: string }, now = new Date()): Promise<WriteResult> {
  return inTransaction(ex, args.householdId, now, async tx => {
    const { input } = args;
    if (!(await allChildren(tx, args.householdId, input.memberIds))) return { kind: "noKid" };
    const externalId = input.externalId ?? null;
    if (externalId !== null && (await readRows(tx, args.householdId, sql`r.external_id = ${externalId}`)).length) return { kind: "taken" };
    if ((await countRoutines(tx, args.householdId, now)) + input.memberIds.length > ROUTINES_MAX) return { kind: "tooMany" };
    if (!(await scoresAllowed(tx, input))) return { kind: "needsScores" };
    if (input.exercises.some(step => step.onceAtEnd) && !(await canWriteOnceAtEnd(tx))) return { kind: "needsEndGames" };
    const ids: number[] = [];
    for (const memberId of input.memberIds) {
      const kinds = await keepScoresFor(tx, args.householdId, memberId, input);
      ids.push(await insertOne(tx, args.householdId, memberId, input, kinds, externalId, args.by, now));
    }
    return { kind: "ok", created: true, changed: true, workouts: await toJson(tx, await readRows(tx, args.householdId, sql`r.id IN (${sql.join(ids.map(id => sql`${id}`), sql`, `)})`)) };
  });
}

/** Replaces one kid's workout by its id (one kid: `memberIds` may move it to another kid). `externalId` left out keeps it. */
export async function replaceGymWorkout(ex: Executor, args: { householdId: number; id: number; input: GymWorkoutInput }, now = new Date()): Promise<WriteResult> {
  return inTransaction(ex, args.householdId, now, async tx => {
    const { input } = args;
    if (input.memberIds.length !== 1) return { kind: "oneKid" };
    const [row] = await readRows(tx, args.householdId, sql`r.id = ${args.id}`);
    if (!row) return { kind: "missing" };
    if (!(await allChildren(tx, args.householdId, input.memberIds))) return { kind: "noKid" };
    if (!(await scoresAllowed(tx, input))) return { kind: "needsScores" };
    if (input.exercises.some(step => step.onceAtEnd) && !(await canWriteOnceAtEnd(tx))) return { kind: "needsEndGames" };
    const kinds = await keepScoresFor(tx, args.householdId, input.memberIds[0], input);
    let changed = false;
    if (row.memberId !== input.memberIds[0]) {
      await tx.execute(sql`UPDATE kid_routines SET member_id = ${input.memberIds[0]}, updated_at = now() WHERE id = ${row.id}`);
      changed = true;
    }
    changed = (await updateOne(tx, row, input, kinds, input.externalId)) || changed;
    return { kind: "ok", created: false, changed, workouts: await toJson(tx, await readRows(tx, args.householdId, sql`r.id = ${row.id}`)) };
  });
}

/**
 * The whole workout with this external id, made or brought in line: each kid in `memberIds` gets theirs made or
 * updated (only what differs), and any other kid's routine with this id is deleted. The same body twice changes
 * nothing. `created`: there was none before.
 */
export async function putGymWorkoutByExternalId(ex: Executor, args: { householdId: number; externalId: string; input: GymWorkoutInput; by: string }, now = new Date()): Promise<WriteResult> {
  return inTransaction(ex, args.householdId, now, async tx => {
    const { input, externalId } = args;
    if (!(await allChildren(tx, args.householdId, input.memberIds))) return { kind: "noKid" };
    const existing = await readRows(tx, args.householdId, sql`r.external_id = ${externalId}`);
    const byKid = new Map(existing.map(row => [row.memberId, row]));
    const adding = input.memberIds.filter(memberId => !byKid.has(memberId));
    if (adding.length && (await countRoutines(tx, args.householdId, now)) + adding.length > ROUTINES_MAX) return { kind: "tooMany" };
    if (!(await scoresAllowed(tx, input))) return { kind: "needsScores" };
    if (input.exercises.some(step => step.onceAtEnd) && !(await canWriteOnceAtEnd(tx))) return { kind: "needsEndGames" };
    const kindsByKid = new Map<number, Array<ScoreKind | null>>();
    for (const memberId of input.memberIds) kindsByKid.set(memberId, await keepScoresFor(tx, args.householdId, memberId, input));
    let changed = false;
    const dropped = existing.filter(row => !input.memberIds.includes(row.memberId));
    if (dropped.length) {
      await tx.delete(kidRoutinesTable).where(and(eq(kidRoutinesTable.householdId, args.householdId), inArray(kidRoutinesTable.id, dropped.map(row => row.id))));
      changed = true;
    }
    for (const memberId of input.memberIds) {
      const row = byKid.get(memberId);
      const kinds = kindsByKid.get(memberId)!;
      if (row) changed = (await updateOne(tx, row, input, kinds, externalId)) || changed;
      else {
        await insertOne(tx, args.householdId, memberId, input, kinds, externalId, args.by, now);
        changed = true;
      }
    }
    return {
      kind: "ok", created: existing.length === 0, changed,
      workouts: await toJson(tx, await readRows(tx, args.householdId, sql`r.external_id = ${externalId}`)),
    };
  });
}

/** Deletes one kid's gym workout (never a kitchen routine). Stars already paid stay paid. */
export async function deleteGymWorkout(ex: Executor, householdId: number, id: number): Promise<boolean> {
  await requireReady(ex);
  const result = await ex.execute(sql`DELETE FROM kid_routines WHERE id = ${id} AND household_id = ${householdId} AND shows_on = 'gym' RETURNING id`);
  return result.rows.length > 0;
}

/** Deletes every kid's routine with this external id; answers how many. */
export async function deleteGymWorkoutsByExternalId(ex: Executor, householdId: number, externalId: string): Promise<number> {
  await requireReady(ex);
  const result = await ex.execute(sql`DELETE FROM kid_routines WHERE household_id = ${householdId} AND external_id = ${externalId} AND shows_on = 'gym' RETURNING id`);
  return result.rows.length;
}
