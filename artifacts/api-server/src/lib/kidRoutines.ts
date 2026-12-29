/**
 * Kids' routines: a parent sets them up per kid in the app (name, weekdays, a
 * time window, ordered steps with an icon from ROUTINE_ICONS). The wall
 * screen reads today's and marks steps done one at a time. Progress belongs
 * to the household-local day the screen is in, so it starts over at local
 * midnight. Finishing every step records the day (streaks count those) and,
 * if the parent set points, credits them through the points ledger at most
 * once per routine per day (row lock plus a unique index).
 *
 * A routine a parent marks for the gym (migration 0151) is a kid's workout on
 * the gym screen instead (AJ, 2026-12-24): its steps are the exercises, done
 * in sets (Set 1, Set 2…), and finishing the last set pays the same way, once
 * a day. The kitchen never sees one: every kitchen read and tick here names
 * `shows_on = 'kitchen'`, and the gym's names 'gym'.
 *
 * A gym exercise may keep score (migration 0155, `keeps_score`): its highest
 * number, fastest time or longest time, for the kid's personal best (lib/kidExerciseScores.ts).
 * Kitchen steps never do. One may also be "once at the end" (migration 0162,
 * `once_at_end`): left out of the sets, done once after the last one, and the
 * stars are paid when it's done instead of with the last set.
 *
 * Kept free of the logger so tests can bundle it.
 */
import { and, asc, eq, gte, inArray, sql } from "drizzle-orm";
import { integer, pgTable, serial, text } from "drizzle-orm/pg-core";
import {
  db,
  familyMembersTable,
  kidRoutineDaysTable,
  kidRoutineSetsTable,
  kidRoutineStartsTable,
  kidRoutineStepMarksTable,
  kidRoutineStepsTable,
  kidRoutinesTable,
  pointTransactionsTable,
} from "@workspace/db";
import { isMissingTable } from "./dbErrors";
import { bestKey, bestsFor, exerciseKey, rememberKeepScore, settleKeepScore } from "./kidExerciseScores";
import { addMaintenanceDays } from "./maintenanceDates";
import { canStartAt, isMorningRoutine, openSpanAt, routineClock, routineWindow, tickAllowedAt, type RoutineDay } from "./routineWindowRules";

type Db = typeof db;
type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];
export type Executor = Db | Tx;

import { ROUTINE_ICONS, type RoutineIcon } from "./routineIconList";
export { ROUTINE_ICONS, type RoutineIcon };

export const ROUTINE_NAME_MAX = 40;
export const STEP_TEXT_MAX = 60;
export const STEPS_MAX = 12;
export const ROUTINE_POINTS_MAX = 1000;
/** Routines one household may have. */
export const ROUTINES_MAX = 40;
/** How far back a streak is counted. */
const STREAK_LOOKBACK_DAYS = 400;

/** Where a routine shows (migration 0151): the kitchen's wall screen, or the gym screen as a kid's workout. */
export const ROUTINE_PLACES = ["kitchen", "gym"] as const;
export type RoutinePlace = typeof ROUTINE_PLACES[number];
/** A gym workout's sets: 1 to 5, 3 unless a parent picks (AJ, 2026-12-24). Kitchen routines ignore it. */
export const ROUTINE_SETS_MAX = 5;
export const ROUTINE_SETS_DEFAULT = 3;
/** A gym workout's stars unless a parent says (AJ, 2026-12-24); a kitchen routine's stay 0. */
export const GYM_POINTS_DEFAULT = 1;
/** A gym workout has no time window (it's on all day): its stored times when none are sent. */
export const GYM_ALL_DAY = { startsAt: "00:00", endsAt: "23:59" } as const;
/** Kids one new routine, or one copy, may be made for at once: one routine each. */
export const ROUTINE_KIDS_MAX = 8;

export interface RoutineInput {
  /** The kid it's for: `memberIds[0]`. */
  memberId: number;
  /** A new routine may be for several kids (one routine each, alike); a change is for one. */
  memberIds: number[];
  name: string;
  days: number;
  startsAt: string;
  endsAt: string;
  points: number;
  showsOn: RoutinePlace;
  sets: number;
  /**
   * A new gym workout for this one day only ("Just today" in the app; `on_date`, migration 0154), else null. Never on a
   * change: an existing one-day workout keeps its date.
   */
  date?: string | null;
  /** keepScore undefined: not said (a replace that leaves it out keeps the kid's setting for those words). */
  /** onceAtEnd undefined: not said (a change that leaves it out keeps what the same words had). */
  steps: { text: string; icon: RoutineIcon; onlyWhen: StepCondition | null; keepScore?: ScoreKind | null; onceAtEnd?: boolean }[];
}

/** What a gym exercise keeps score of (migration 0155): the highest number, the fastest time or the longest time. */
/**
 * A routine's name or a step's words as stored: control and format characters (NUL breaks Postgres text; zero-width
 * ones hide words) become spaces, then runs of space are one.
 */
export function cleanRoutineText(value: string): string {
  return value.replace(/[\p{Cc}\p{Cf}]/gu, " ").replace(/\s+/g, " ").trim();
}

/** A gym workout needs something in its sets. */
export const ONLY_END_GAMES = "Leave at least one exercise that isn't once at the end";

export const SCORE_KINDS = ["highest", "fastest", "longest"] as const;
export type ScoreKind = typeof SCORE_KINDS[number];
export const isScoreKind = (value: unknown): value is ScoreKind => (SCORE_KINDS as readonly unknown[]).includes(value);

/** A step shown only on some days: "snow_or_cold" = only when lib/weatherWear.ts snowOrColdDay says so. */
export const STEP_CONDITIONS = ["snow_or_cold"] as const;
export type StepCondition = typeof STEP_CONDITIONS[number];

/** Whether a step shows today: always, unless it's a snowy-or-cold-only step on a day known not to be one. */
export function stepShowsToday(onlyWhen: string | null | undefined, snowOrCold: boolean | null): boolean {
  return onlyWhen !== "snow_or_cold" || snowOrCold !== false;
}

const TIME = /^([01][0-9]|2[0-3]):[0-5][0-9]$/;

/** How far ahead a one-day gym workout may be set (the app's "Just today" and the assistant's `date`). */
export const DATE_AHEAD_DAYS = 60;

/** A real calendar date written YYYY-MM-DD. */
export function realDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T12:00:00Z`);
  return !Number.isNaN(date.valueOf()) && date.toISOString().slice(0, 10) === value;
}

/** The weekday bit (Sunday = 1) of a "YYYY-MM-DD". */
export function dayBit(date: string): number {
  return 1 << new Date(`${date}T12:00:00Z`).getUTCDay();
}

/**
 * A parent's routine from the app, checked.
 * `today`: the household's day, given only for a new routine; without it a `date` is refused. A dated routine is a
 * gym workout for that one day, today to DATE_AHEAD_DAYS ahead, and its days are that date's weekday.
 */
export function parseRoutineInput(body: unknown, opts: { today?: string } = {}): { ok: true; value: RoutineInput } | { ok: false; error: string } {
  if (!body || typeof body !== "object") return { ok: false, error: "Missing routine" };
  const input = body as Record<string, unknown>;
  const wanted = Array.isArray(input.memberIds) ? input.memberIds : [input.memberId];
  const memberIds = [...new Set(wanted.map(Number))];
  if (!memberIds.length || !memberIds.every(id => Number.isInteger(id) && id > 0 && id <= 2_147_483_647)) return { ok: false, error: "Pick a kid" };
  if (memberIds.length > ROUTINE_KIDS_MAX) return { ok: false, error: `Pick up to ${ROUTINE_KIDS_MAX} kids` };
  const memberId = memberIds[0];
  const name = typeof input.name === "string" ? cleanRoutineText(input.name) : "";
  if (!name || name.length > ROUTINE_NAME_MAX) return { ok: false, error: `Name it (up to ${ROUTINE_NAME_MAX} characters)` };
  const absent = (value: unknown) => value === undefined || value === null || value === "";
  let days = Number(input.days);
  let date: string | null = null;
  if (!absent(input.date)) {
    if (!opts.today) return { ok: false, error: "A one-day workout keeps its day. Make a new one for another day." };
    if (input.showsOn !== "gym") return { ok: false, error: "Just today is for gym workouts" };
    if (typeof input.date !== "string" || !realDate(input.date)) return { ok: false, error: "That day isn't a real date" };
    if (input.date < opts.today) return { ok: false, error: "That day is over. Pick today or a day ahead." };
    if (input.date > addMaintenanceDays(opts.today, DATE_AHEAD_DAYS)) return { ok: false, error: `Pick a day in the next ${DATE_AHEAD_DAYS} days` };
    date = input.date;
    days = dayBit(date);
  }
  if (!Number.isInteger(days) || days < 1 || days > 127) return { ok: false, error: "Pick at least one day" };
  const showsOn = absent(input.showsOn) ? "kitchen"
    : (ROUTINE_PLACES as readonly string[]).includes(input.showsOn as string) ? input.showsOn as RoutinePlace : null;
  if (!showsOn) return { ok: false, error: "Pick where it shows: the kitchen's wall screen or the gym screen" };
  const gym = showsOn === "gym";
  // A gym workout is on all day, so it needs no times; ones sent are still checked (they're kept for the kitchen).
  const startsAt = gym && absent(input.startsAt) ? GYM_ALL_DAY.startsAt : typeof input.startsAt === "string" ? input.startsAt : "";
  const endsAt = gym && absent(input.endsAt) ? GYM_ALL_DAY.endsAt : typeof input.endsAt === "string" ? input.endsAt : "";
  if (!TIME.test(startsAt) || !TIME.test(endsAt)) return { ok: false, error: "Times look like 06:45" };
  if (startsAt >= endsAt) return { ok: false, error: "It has to end after it starts (on the same day)" };
  const points = absent(input.points) ? (gym ? GYM_POINTS_DEFAULT : 0) : Number(input.points);
  if (!Number.isInteger(points) || points < 0 || points > ROUTINE_POINTS_MAX) return { ok: false, error: `Stars are a whole number from 0 to ${ROUTINE_POINTS_MAX}` };
  const sets = absent(input.sets) ? ROUTINE_SETS_DEFAULT : Number(input.sets);
  if (!Number.isInteger(sets) || sets < 1 || sets > ROUTINE_SETS_MAX) return { ok: false, error: `Sets are 1 to ${ROUTINE_SETS_MAX}` };
  if (!Array.isArray(input.steps) || input.steps.length < 1 || input.steps.length > STEPS_MAX) return { ok: false, error: `Give it 1 to ${STEPS_MAX} steps` };
  const steps: RoutineInput["steps"] = [];
  for (const raw of input.steps) {
    const step = raw && typeof raw === "object" ? raw as Record<string, unknown> : {};
    const text = typeof step.text === "string" ? cleanRoutineText(step.text) : "";
    if (!text || text.length > STEP_TEXT_MAX) return { ok: false, error: `Each step needs words (up to ${STEP_TEXT_MAX} characters)` };
    const icon = typeof step.icon === "string" && (ROUTINE_ICONS as readonly string[]).includes(step.icon) ? step.icon as RoutineIcon : null;
    if (!icon) return { ok: false, error: "Pick a picture for each step" };
    const onlyWhen = step.onlyWhen === undefined || step.onlyWhen === null || step.onlyWhen === "" ? null
      : (STEP_CONDITIONS as readonly string[]).includes(step.onlyWhen as string) ? step.onlyWhen as StepCondition : undefined;
    if (onlyWhen === undefined) return { ok: false, error: "That step option isn't one HomeHub knows" };
    const keepScore = !("keepScore" in step) || step.keepScore === undefined ? undefined
      : absent(step.keepScore) ? null : isScoreKind(step.keepScore) ? step.keepScore : "bad";
    if (keepScore === "bad") return { ok: false, error: "Keep score is off, highest score, fastest time or longest time" };
    // The gym screen has no snowy-or-cold-day exercises: a gym workout's steps never keep it. Only gym exercises keep score.
    if (step.onceAtEnd !== undefined && step.onceAtEnd !== null && typeof step.onceAtEnd !== "boolean") return { ok: false, error: "Once at the end is on or off" };
    const onceAtEnd = !gym ? false : typeof step.onceAtEnd === "boolean" ? step.onceAtEnd : undefined;
    steps.push({ text, icon, onlyWhen: gym ? null : onlyWhen, keepScore: gym ? keepScore : null, ...(onceAtEnd === undefined ? {} : { onceAtEnd }) });
  }
  if (gym && steps.every(step => step.onceAtEnd)) return { ok: false, error: ONLY_END_GAMES };
  return { ok: true, value: { memberId, memberIds, name, days, startsAt, endsAt, points, showsOn, sets, steps, date } };
}

/** Whether a routine with this day mask (Sunday = 1) runs on a "YYYY-MM-DD". */
export function runsOn(days: number, day: string): boolean {
  return (days & (1 << new Date(`${day}T12:00:00Z`).getUTCDay())) !== 0;
}

/**
 * Days in a row it was finished, counting only the days it runs. Today counts
 * once finished; until then the streak stands on yesterday (today isn't
 * missed until it's over). A day it ran and wasn't finished ends the streak.
 */
export function streakOf(days: number, finished: ReadonlySet<string>, today: string): number {
  let day = finished.has(today) ? today : addMaintenanceDays(today, -1);
  let streak = 0;
  for (let i = 0; i < STREAK_LOOKBACK_DAYS; i++, day = addMaintenanceDays(day, -1)) {
    if (!runsOn(days, day)) continue;
    if (!finished.has(day)) break;
    streak++;
  }
  return streak;
}

export async function childOf(ex: Executor, householdId: number, memberId: number) {
  const [child] = await ex.select({ id: familyMembersTable.id }).from(familyMembersTable).where(and(
    eq(familyMembersTable.id, memberId),
    eq(familyMembersTable.householdId, householdId),
    eq(familyMembersTable.role, "child"),
  )).limit(1);
  return child ?? null;
}

interface StepRow { id: number; text: string; icon: string; onlyWhen: string | null; keepScore: ScoreKind | null; onceAtEnd: boolean }

/**
 * A step's keeps_score (migration 0155), read out of the row as JSON like 0151's columns: null before the
 * migration, so reads (the kitchen's summary reads steps too) never fail. Never declared on the Drizzle table,
 * whose inserts would then name it.
 */
const KEEPS_SCORE = sql<string | null>`to_jsonb(${kidRoutineStepsTable}) ->> 'keeps_score'`;
/** A step's once_at_end (migration 0162), the same way: false before it. */
export const ONCE_AT_END = sql<boolean>`coalesce((to_jsonb(${kidRoutineStepsTable}) ->> 'once_at_end')::boolean, false)`;
const scoreKindOf = (value: unknown): ScoreKind | null => isScoreKind(value) ? value : null;

async function stepsFor(ex: Executor, routineIds: number[]) {
  if (!routineIds.length) return new Map<number, StepRow[]>();
  const rows = await ex.select({
    id: kidRoutineStepsTable.id, routineId: kidRoutineStepsTable.routineId, text: kidRoutineStepsTable.text,
    icon: kidRoutineStepsTable.icon, onlyWhen: kidRoutineStepsTable.onlyWhen, keepScore: KEEPS_SCORE, onceAtEnd: ONCE_AT_END,
  }).from(kidRoutineStepsTable)
    .where(inArray(kidRoutineStepsTable.routineId, routineIds))
    .orderBy(asc(kidRoutineStepsTable.routineId), asc(kidRoutineStepsTable.position), asc(kidRoutineStepsTable.id));
  const by = new Map<number, StepRow[]>();
  for (const row of rows) {
    const list = by.get(row.routineId) ?? [];
    list.push({ id: row.id, text: row.text, icon: row.icon, onlyWhen: row.onlyWhen ?? null, keepScore: scoreKindOf(row.keepScore), onceAtEnd: row.onceAtEnd });
    by.set(row.routineId, list);
  }
  return by;
}

// Where a routine shows and its sets (migration 0151), read out of the row as JSON: before the
// migration a row has no such keys, so every routine reads as the kitchen's, with 3 sets, instead
// of the read failing (the same trick as lib/kioskVoiceSettings.ts; one query either way). Never
// select kid_routines whole (`select().from(kidRoutinesTable)`): name ROUTINE's columns instead.
const SHOWS_ON = sql<RoutinePlace>`coalesce(to_jsonb(${kidRoutinesTable}) ->> 'shows_on', 'kitchen')`;
// 3 is ROUTINE_SETS_DEFAULT, written out so it isn't a bound parameter.
const SETS = sql<number>`coalesce((to_jsonb(${kidRoutinesTable}) ->> 'sets')::int, 3)`;
/** A one-day gym workout's date (migration 0154), else null: read from the row's JSON, so every database can. */
const ON_DATE = sql<string | null>`to_jsonb(${kidRoutinesTable}) ->> 'on_date'`;
const ON_KITCHEN = sql`${SHOWS_ON} = 'kitchen'`;
const ON_GYM = sql`${SHOWS_ON} = 'gym'`;

/** A routine's columns as every database can read them (0151's from the row's JSON). */
const ROUTINE = {
  id: kidRoutinesTable.id,
  memberId: kidRoutinesTable.memberId,
  name: kidRoutinesTable.name,
  days: kidRoutinesTable.days,
  startsAt: kidRoutinesTable.startsAt,
  endsAt: kidRoutinesTable.endsAt,
  points: kidRoutinesTable.points,
  showsOn: SHOWS_ON,
  sets: SETS,
  onDate: ON_DATE,
};
/** The same without 0151's: what an insert or update hands back. */
const ROUTINE_BASE = {
  id: kidRoutinesTable.id,
  memberId: kidRoutinesTable.memberId,
  name: kidRoutinesTable.name,
  days: kidRoutinesTable.days,
  startsAt: kidRoutinesTable.startsAt,
  endsAt: kidRoutinesTable.endsAt,
  points: kidRoutinesTable.points,
};
interface RoutineRow {
  id: number; memberId: number; name: string; days: number; startsAt: string; endsAt: string; points: number; showsOn: RoutinePlace; sets: number;
  /** A one-day workout's date (migration 0154); missing or null = every week on its days. */
  onDate?: string | null;
}

/** Whether it's on `day`: one of its weekdays, and its one date if it has one. */
export function routineOn(routine: { days: number; onDate?: string | null }, day: string): boolean {
  return runsOn(routine.days, day) && (!routine.onDate || routine.onDate === day);
}

/**
 * A one-day workout that's over: before yesterday by the server's (UTC) clock, which is a day of
 * slack for every household's own today. It no longer counts toward ROUTINES_MAX or shows in the
 * app's list.
 */
export function isPastDate(onDate: string | null | undefined, now = new Date()): boolean {
  return !!onDate && onDate < addMaintenanceDays(now.toISOString().slice(0, 10), -1);
}

/** Routines that count toward ROUTINES_MAX: all but one-day workouts that are over. */
export async function countRoutines(ex: Executor, householdId: number, now = new Date()): Promise<number> {
  const since = addMaintenanceDays(now.toISOString().slice(0, 10), -1);
  return ex.$count(kidRoutinesTable, and(eq(kidRoutinesTable.householdId, householdId), sql`(${ON_DATE} IS NULL OR ${ON_DATE} >= ${since})`));
}

/**
 * kid_routines without migration 0151's columns, for adding a kitchen routine on a database that
 * doesn't have them yet (Drizzle names every column a table declares in an insert). The same
 * table; drizzle-kit never sees this (it reads lib/db's schema only).
 */
const kidRoutinesBefore0151 = pgTable("kid_routines", {
  id: serial("id").primaryKey(),
  householdId: integer("household_id").notNull(),
  memberId: integer("member_id").notNull(),
  name: text("name").notNull(),
  days: integer("days").notNull(),
  startsAt: text("starts_at").notNull(),
  endsAt: text("ends_at").notNull(),
  points: integer("points").notNull(),
  createdBy: text("created_by").notNull(),
});

/**
 * Whether migration 0151's columns are there to write. A read that can't fail; asked on every save
 * (saves are a parent's, and rare) rather than remembered, so a database migrated while the server
 * runs is seen at once.
 */
/** Whether migration 0154's external_id and on_date are there. */
async function hasApiColumns(ex: Executor): Promise<boolean> {
  const result = await ex.execute(sql`SELECT 1 FROM information_schema.columns
    WHERE table_schema = current_schema() AND table_name = 'kid_routines' AND column_name = 'external_id' LIMIT 1`);
  return result.rows.length > 0;
}

async function canWritePlace(ex: Executor): Promise<boolean> {
  const result = await ex.execute(sql`SELECT 1 FROM information_schema.columns
    WHERE table_schema = current_schema() AND table_name = 'kid_routines' AND column_name = 'shows_on' LIMIT 1`);
  return result.rows.length > 0;
}

/** Whether migration 0155's keeps_score is there to write (asked only when a save has a step that keeps score). */
async function canWriteScore(ex: Executor): Promise<boolean> {
  const result = await ex.execute(sql`SELECT 1 FROM information_schema.columns
    WHERE table_schema = current_schema() AND table_name = 'kid_routine_steps' AND column_name = 'keeps_score' LIMIT 1`);
  return result.rows.length > 0;
}

/** Whether migration 0162's once_at_end is there to write (asked only when a save has one). */
export async function canWriteOnceAtEnd(ex: Executor): Promise<boolean> {
  const result = await ex.execute(sql`SELECT 1 FROM information_schema.columns
    WHERE table_schema = current_schema() AND table_name = 'kid_routine_steps' AND column_name = 'once_at_end' LIMIT 1`);
  return result.rows.length > 0;
}
export const setOnceAtEnd = (tx: Executor, stepId: number, on: boolean) => tx.execute(sql`UPDATE kid_routine_steps SET once_at_end = ${on} WHERE id = ${stepId}`);

/** Writes saved steps' keeps_score (only those that keep score: the column's default is null). */
async function writeScores(tx: Tx, saved: Array<{ id: number }>, steps: Array<{ keepScore: ScoreKind | null }>): Promise<void> {
  for (const [i, step] of saved.entries()) {
    const kind = steps[i]?.keepScore ?? null;
    if (kind) await tx.execute(sql`UPDATE kid_routine_steps SET keeps_score = ${kind} WHERE id = ${step.id}`);
  }
}

function routineJson(routine: RoutineRow, steps: StepRow[]) {
  return {
    id: String(routine.id),
    memberId: String(routine.memberId),
    name: routine.name,
    days: routine.days,
    startsAt: routine.startsAt,
    endsAt: routine.endsAt,
    points: routine.points,
    showsOn: routine.showsOn,
    sets: routine.sets,
    date: routine.onDate ?? null,
    steps: steps.map(step => ({ id: String(step.id), text: step.text, icon: step.icon, onlyWhen: step.onlyWhen, keepScore: step.keepScore, onceAtEnd: step.onceAtEnd })),
  };
}
export type RoutineJson = ReturnType<typeof routineJson>;

/** Every routine in the household, the kitchen's and the gym's, for the app's editor (not one-day workouts that are over). */
export async function listRoutines(ex: Executor, householdId: number) {
  const routines = (await ex.select(ROUTINE).from(kidRoutinesTable)
    .where(eq(kidRoutinesTable.householdId, householdId))
    .orderBy(asc(kidRoutinesTable.startsAt), asc(kidRoutinesTable.id))).filter(routine => !isPastDate(routine.onDate));
  const steps = await stepsFor(ex, routines.map(routine => routine.id));
  return routines.map(routine => routineJson(routine, steps.get(routine.id) ?? []));
}

export type SaveResult =
  /** `copies`: the same routine made for the other kids a new one was for (none for a change). */
  | { kind: "ok"; routine: RoutineJson; copies: RoutineJson[] }
  | { kind: "missing" } | { kind: "noKid" } | { kind: "tooMany" }
  /** A gym workout before migration 0151, an exercise that keeps score before 0155, or one once at the end before 0162. */
  | { kind: "needsMigration" }
  /** With the settings kept from before, every exercise would be once at the end. */
  | { kind: "onlyEndGames" };

class OnlyEndGames extends Error {}

type RoutineFields = Omit<RoutineInput, "memberIds" | "steps">;

/** One new routine and its steps, inside the caller's transaction (the household's routines locked and counted). */
async function insertRoutine(tx: Tx, householdId: number, fields: RoutineFields, steps: RoutineInput["steps"], by: string, withPlace: boolean): Promise<RoutineJson> {
  const place = placeOf(fields, withPlace);
  const row = {
    householdId, memberId: fields.memberId, name: fields.name, days: fields.days, startsAt: fields.startsAt,
    endsAt: fields.endsAt, points: fields.points, createdBy: by,
  };
  const [routine] = withPlace
    ? await tx.insert(kidRoutinesTable).values({ ...row, ...place }).returning(ROUTINE_BASE)
    : await tx.insert(kidRoutinesBefore0151).values(row).returning({
      id: kidRoutinesBefore0151.id, memberId: kidRoutinesBefore0151.memberId, name: kidRoutinesBefore0151.name,
      days: kidRoutinesBefore0151.days, startsAt: kidRoutinesBefore0151.startsAt, endsAt: kidRoutinesBefore0151.endsAt,
      points: kidRoutinesBefore0151.points,
    });
  const saved = await tx.insert(kidRoutineStepsTable).values(steps.map((step, position) => ({
    routineId: routine.id, position, text: step.text, icon: step.icon, onlyWhen: step.onlyWhen,
  }))).returning({ id: kidRoutineStepsTable.id, text: kidRoutineStepsTable.text, icon: kidRoutineStepsTable.icon, onlyWhen: kidRoutineStepsTable.onlyWhen });
  const scored = place.showsOn === "gym" ? steps.map(step => ({ keepScore: step.keepScore ?? null })) : steps.map(() => ({ keepScore: null }));
  await writeScores(tx, saved, scored);
  const atEnd = steps.map(step => place.showsOn === "gym" && step.onceAtEnd === true);
  for (const [i, step] of saved.entries()) if (atEnd[i]) await setOnceAtEnd(tx, step.id, true);
  return routineJson({ ...routine, ...place }, saved.map((step, i) => ({ ...step, keepScore: scored[i].keepScore, onceAtEnd: atEnd[i] })));
}

/** Where it shows and its sets as stored: before 0151, the kitchen's with the default sets whatever was asked. */
function placeOf(fields: Pick<RoutineFields, "showsOn" | "sets">, withPlace: boolean): { showsOn: RoutinePlace; sets: number } {
  return withPlace ? { showsOn: fields.showsOn, sets: fields.sets } : { showsOn: "kitchen", sets: ROUTINE_SETS_DEFAULT };
}

/** Holds the household's routines while one is added, so two saves can't both squeeze past the cap. */
export async function lockHouseholdRoutines(tx: Tx, householdId: number) {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('homehub-kid-routines'), ${householdId})`);
}

/**
 * Creates a routine, or replaces one (`id`) with new fields and steps. Changing the steps starts
 * today's progress over. A new one may be for several kids (`memberIds`): one routine each, alike,
 * all or none; after that each is its own routine, changed one at a time. A gym workout before
 * migration 0151 saves nothing.
 */
export async function saveRoutine(
  ex: Executor,
  args: { householdId: number; id?: number; input: RoutineInput; by: string },
): Promise<SaveResult> {
  return ex.transaction(async (tx): Promise<SaveResult> => {
    const kids = args.id === undefined ? args.input.memberIds : [args.input.memberId];
    for (const memberId of kids) if (!(await childOf(tx, args.householdId, memberId))) return { kind: "noKid" };
    const withPlace = await canWritePlace(tx);
    if (!withPlace && args.input.showsOn !== "kitchen") return { kind: "needsMigration" };
    if (args.input.steps.some(step => step.keepScore) && !(await canWriteScore(tx))) return { kind: "needsMigration" };
    if (args.input.steps.some(step => step.onceAtEnd) && !(await canWriteOnceAtEnd(tx))) return { kind: "needsMigration" };
    // A one-day workout needs 0154's on_date; one is only ever made, never set on a change.
    const date = args.id === undefined ? args.input.date ?? null : null;
    if (date && !(await hasApiColumns(tx))) return { kind: "needsMigration" };
    // Not said: each kid's setting for those words stays (settleKeepScore), read before anything here changes.
    const settled = new Map<number, Array<ScoreKind | null>>();
    for (const memberId of kids) {
      const kinds = args.input.showsOn === "gym" ? await settleKeepScore(tx, args.householdId, memberId, args.input.steps) : args.input.steps.map(() => null);
      settled.set(memberId, kinds);
    }
    // What was said is remembered only once the save is going ahead (never on a refused one: missing, too many).
    const remember = async () => {
      if (args.input.showsOn !== "gym") return;
      for (const memberId of kids) await rememberKeepScore(tx, args.householdId, memberId, args.input.steps);
    };
    const fields: RoutineFields = {
      memberId: args.input.memberId,
      name: args.input.name,
      days: args.input.days,
      startsAt: args.input.startsAt,
      endsAt: args.input.endsAt,
      points: args.input.points,
      showsOn: args.input.showsOn,
      sets: args.input.sets,
    };
    if (args.id === undefined) {
      await lockHouseholdRoutines(tx, args.householdId);
      const count = await countRoutines(tx, args.householdId);
      if (count + kids.length > ROUTINES_MAX) return { kind: "tooMany" };
      await remember();
      const made: RoutineJson[] = [];
      for (const memberId of kids) {
        const kinds = settled.get(memberId)!;
        const routine = await insertRoutine(tx, args.householdId, { ...fields, memberId }, args.input.steps.map((step, i) => ({ ...step, keepScore: kinds[i] })), args.by, withPlace);
        // "Just today": that one day, like the assistant's dated workouts (deleted two weeks after it).
        if (date) {
          await tx.execute(sql`UPDATE kid_routines SET on_date = ${date}::date WHERE id = ${Number(routine.id)}`);
          routine.date = date;
        }
        made.push(routine);
      }
      return { kind: "ok", routine: made[0], copies: made.slice(1) };
    }
    const place = placeOf(fields, withPlace);
    const [routine] = await tx.update(kidRoutinesTable).set({
      memberId: fields.memberId, name: fields.name, days: fields.days, startsAt: fields.startsAt, endsAt: fields.endsAt,
      points: fields.points, ...(withPlace ? place : {}), updatedAt: new Date(),
    })
      .where(and(eq(kidRoutinesTable.id, args.id), eq(kidRoutinesTable.householdId, args.householdId)))
      .returning(ROUTINE_BASE);
    if (!routine) return { kind: "missing" };
    await remember();
    // Moved to the kitchen: it stops being a one-day gym workout and the assistant's (migration 0154), so the
    // assistant's PUT by that id makes a new one instead of answering "taken" forever (security review, 2026-12-24).
    if (place.showsOn === "kitchen" && (await hasApiColumns(tx))) {
      await tx.execute(sql`UPDATE kid_routines SET external_id = NULL, on_date = NULL WHERE id = ${routine.id}`);
    }
    const onDate = place.showsOn === "gym"
      ? (await tx.select({ onDate: ON_DATE }).from(kidRoutinesTable).where(eq(kidRoutinesTable.id, routine.id)))[0]?.onDate ?? null : null;
    const old = (await tx.select({ id: kidRoutineStepsTable.id, text: kidRoutineStepsTable.text, icon: kidRoutineStepsTable.icon, onlyWhen: kidRoutineStepsTable.onlyWhen, keepScore: KEEPS_SCORE, onceAtEnd: ONCE_AT_END })
      .from(kidRoutineStepsTable).where(eq(kidRoutineStepsTable.routineId, routine.id))
      .orderBy(asc(kidRoutineStepsTable.position), asc(kidRoutineStepsTable.id))).map(step => ({ ...step, keepScore: scoreKindOf(step.keepScore) }));
    // What each step keeps score of as stored: none for the kitchen's (a workout moved to the kitchen loses it).
    const kinds = settled.get(args.input.memberId)!;
    const wantScore = (i: number): ScoreKind | null => place.showsOn === "gym" ? kinds[i] ?? null : null;
    // Same steps (only the name, days, window, points, place or sets changed): keep them, and today's ticks.
    // Once at the end, not said: what the same words had.
    const wantEnd = args.input.steps.map(step => place.showsOn === "gym" && (step.onceAtEnd ?? old.find(had => had.text === step.text)?.onceAtEnd ?? false));
    // Undoes everything above.
    if (place.showsOn === "gym" && wantEnd.every(Boolean)) throw new OnlyEndGames();
    const same = old.length === args.input.steps.length && old.every((step, i) => step.text === args.input.steps[i].text && step.icon === args.input.steps[i].icon);
    if (same) {
      // Only a step's "snowy or cold days" option changed: update it in place, keeping today's ticks.
      for (const [i, step] of old.entries()) {
        const onlyWhen = args.input.steps[i].onlyWhen;
        if ((step.onlyWhen ?? null) !== onlyWhen) {
          await tx.update(kidRoutineStepsTable).set({ onlyWhen }).where(eq(kidRoutineStepsTable.id, step.id));
          step.onlyWhen = onlyWhen;
        }
        // Keep score switched on, off or changed: in place, so the kid's scores and today's sets stay.
        const keepScore = wantScore(i);
        if (step.keepScore !== keepScore) {
          await tx.execute(sql`UPDATE kid_routine_steps SET keeps_score = ${keepScore} WHERE id = ${step.id}`);
          step.keepScore = keepScore;
        }
        if (step.onceAtEnd !== wantEnd[i]) {
          await setOnceAtEnd(tx, step.id, wantEnd[i]);
          step.onceAtEnd = wantEnd[i];
        }
      }
      return { kind: "ok", routine: routineJson({ ...routine, ...place, onDate }, old), copies: [] };
    }
    await tx.delete(kidRoutineStepsTable).where(eq(kidRoutineStepsTable.routineId, routine.id));
    const steps = await tx.insert(kidRoutineStepsTable).values(args.input.steps.map((step, position) => ({
      routineId: routine.id, position, text: step.text, icon: step.icon, onlyWhen: step.onlyWhen,
    }))).returning({ id: kidRoutineStepsTable.id, text: kidRoutineStepsTable.text, icon: kidRoutineStepsTable.icon, onlyWhen: kidRoutineStepsTable.onlyWhen });
    // Scores are kept by the exercise's words, not these rows: rewriting the steps keeps every best.
    const scored = steps.map((_, i) => ({ keepScore: wantScore(i) }));
    await writeScores(tx, steps, scored);
    for (const [i, step] of steps.entries()) if (wantEnd[i]) await setOnceAtEnd(tx, step.id, true);
    return { kind: "ok", routine: routineJson({ ...routine, ...place, onDate }, steps.map((step, i) => ({ ...step, keepScore: scored[i].keepScore, onceAtEnd: wantEnd[i] }))), copies: [] };
  }).catch((err: unknown): SaveResult => {
    if (err instanceof OnlyEndGames) return { kind: "onlyEndGames" };
    throw err;
  });
}

export type CopyResult =
  | { kind: "ok"; made: RoutineJson[]; skipped: Array<{ memberId: string; why: "own" | "has" }> }
  | { kind: "missing" } | { kind: "noKid" } | { kind: "tooMany" };

/**
 * "Copy to…" (Kids → Routines): the same routine (name, days, times, stars, place, sets and steps)
 * made for other kids, one routine each, all or none. Skipped: the routine's own kid, and a kid who
 * already has a routine with the same name (any case) in the same place. Each copy is then its own
 * routine; nothing ties them together.
 */
export async function copyRoutine(
  ex: Executor,
  args: { householdId: number; id: number; memberIds: number[]; by: string },
): Promise<CopyResult> {
  return ex.transaction(async tx => {
    await lockHouseholdRoutines(tx, args.householdId);
    const [routine] = await tx.select(ROUTINE).from(kidRoutinesTable)
      .where(and(eq(kidRoutinesTable.id, args.id), eq(kidRoutinesTable.householdId, args.householdId))).limit(1);
    if (!routine) return { kind: "missing" };
    for (const memberId of args.memberIds) if (!(await childOf(tx, args.householdId, memberId))) return { kind: "noKid" };
    const wanted = args.memberIds.filter(memberId => memberId !== routine.memberId);
    const has = wanted.length ? new Set((await tx.select({ memberId: kidRoutinesTable.memberId }).from(kidRoutinesTable).where(and(
      eq(kidRoutinesTable.householdId, args.householdId),
      inArray(kidRoutinesTable.memberId, wanted),
      sql`lower(${kidRoutinesTable.name}) = lower(${routine.name})`,
      sql`${SHOWS_ON} = ${routine.showsOn}`,
    ))).map(row => row.memberId)) : new Set<number>();
    const skipped: Array<{ memberId: string; why: "own" | "has" }> = args.memberIds
      .filter(memberId => memberId === routine.memberId || has.has(memberId))
      .map(memberId => ({ memberId: String(memberId), why: memberId === routine.memberId ? "own" as const : "has" as const }));
    const kids = wanted.filter(memberId => !has.has(memberId));
    if (!kids.length) return { kind: "ok", made: [], skipped };
    const count = await countRoutines(tx, args.householdId);
    if (count + kids.length > ROUTINES_MAX) return { kind: "tooMany" };
    const steps = ((await stepsFor(tx, [routine.id])).get(routine.id) ?? []).map(step => ({
      text: step.text, icon: step.icon as RoutineIcon, onlyWhen: step.onlyWhen === "snow_or_cold" ? "snow_or_cold" as const : null,
      keepScore: step.keepScore, onceAtEnd: step.onceAtEnd,
    }));
    // A gym copy needs 0151's columns, which a gym routine to copy from already shows are there.
    const withPlace = routine.showsOn !== "kitchen" || await canWritePlace(tx);
    const made: RoutineJson[] = [];
    for (const memberId of kids) {
      const copy = await insertRoutine(tx, args.householdId, {
        memberId, name: routine.name, days: routine.days, startsAt: routine.startsAt, endsAt: routine.endsAt,
        points: routine.points, showsOn: routine.showsOn, sets: routine.sets,
      }, steps, args.by, withPlace);
      // A one-day workout's copies are for that day too (a dated row shows 0154 is there). Never its assistant id.
      if (routine.onDate) {
        await tx.execute(sql`UPDATE kid_routines SET on_date = ${routine.onDate} WHERE id = ${Number(copy.id)}`);
        copy.date = routine.onDate;
      }
      made.push(copy);
    }
    return { kind: "ok", made, skipped };
  });
}

export async function deleteRoutine(ex: Executor, householdId: number, id: number): Promise<boolean> {
  const deleted = await ex.delete(kidRoutinesTable)
    .where(and(eq(kidRoutinesTable.id, id), eq(kidRoutinesTable.householdId, householdId)))
    .returning({ id: kidRoutinesTable.id });
  return deleted.length > 0;
}

export interface KioskRoutine {
  id: string;
  name: string;
  kidName: string;
  kidColor: string | null;
  startsAt: string;
  endsAt: string;
  points: number;
  streak: number;
  finished: boolean;
  /** When a kid tapped Start on it today ("HH:MM", the screen's clock; a morning routine on a day off), else null. */
  startedAt: string | null;
  /** Today's steps only: a snowy-or-cold-days step is left out on a day that isn't one. */
  steps: { id: string; text: string; icon: string; done: boolean; onlyWhen?: StepCondition }[];
}

/**
 * Today's Start times by routine id (migration 0144). Empty before the
 * migration; inside a transaction the read runs in a savepoint, so the
 * missing table can't abort the caller's transaction.
 */
export async function routineStarts(ex: Executor, routineIds: number[], day: string): Promise<Map<number, string>> {
  if (!routineIds.length) return new Map();
  const read = (q: Executor) => q.select({ routineId: kidRoutineStartsTable.routineId, startedAt: kidRoutineStartsTable.startedAt })
    .from(kidRoutineStartsTable)
    .where(and(inArray(kidRoutineStartsTable.routineId, routineIds), eq(kidRoutineStartsTable.day, day)));
  try {
    const rows = ex === db ? await read(db) : await ex.transaction(tx => read(tx));
    return new Map(rows.map(row => [row.routineId, row.startedAt]));
  } catch (err) {
    if (isMissingTable(err)) return new Map();
    throw err;
  }
}

/**
 * The wall screen's routines for `today` (the screen's local day): those that
 * run today, with each step's done state, whether it's finished, and the
 * streak. The screen decides which windows are open by its own clock. The
 * kitchen's only, never a gym workout: this is what the summary, Kids →
 * Routines, the school morning, pop-ups, cheers and Homie all read.
 */
export async function kioskRoutines(ex: Executor, householdId: number, today: string, snowOrCold: boolean | null = null): Promise<KioskRoutine[]> {
  const rows = await ex.select({
    routine: ROUTINE,
    kidName: familyMembersTable.name,
    kidColor: familyMembersTable.color,
  }).from(kidRoutinesTable)
    .innerJoin(familyMembersTable, eq(familyMembersTable.id, kidRoutinesTable.memberId))
    .where(and(eq(kidRoutinesTable.householdId, householdId), ON_KITCHEN))
    .orderBy(asc(kidRoutinesTable.startsAt), asc(familyMembersTable.name), asc(kidRoutinesTable.id));
  const todays = rows.filter(row => routineOn(row.routine, today));
  if (!todays.length) return [];
  const ids = todays.map(row => row.routine.id);
  const [steps, marks, finishedRows, starts] = await Promise.all([
    stepsFor(ex, ids),
    ex.select({ routineId: kidRoutineStepMarksTable.routineId, stepId: kidRoutineStepMarksTable.stepId })
      .from(kidRoutineStepMarksTable)
      .where(and(inArray(kidRoutineStepMarksTable.routineId, ids), eq(kidRoutineStepMarksTable.day, today))),
    ex.select({ routineId: kidRoutineDaysTable.routineId, day: kidRoutineDaysTable.day })
      .from(kidRoutineDaysTable)
      .where(and(inArray(kidRoutineDaysTable.routineId, ids), gte(kidRoutineDaysTable.day, addMaintenanceDays(today, -STREAK_LOOKBACK_DAYS)))),
    routineStarts(ex, ids, today),
  ]);
  const doneSteps = new Set(marks.map(mark => `${mark.routineId}:${mark.stepId}`));
  const finishedBy = new Map<number, Set<string>>();
  for (const row of finishedRows) {
    const set = finishedBy.get(row.routineId) ?? new Set<string>();
    set.add(row.day);
    finishedBy.set(row.routineId, set);
  }
  return todays.map(({ routine, kidName, kidColor }) => {
    const finished = finishedBy.get(routine.id) ?? new Set<string>();
    return {
      id: String(routine.id),
      name: routine.name,
      kidName,
      kidColor: kidColor ?? null,
      startsAt: routine.startsAt,
      endsAt: routine.endsAt,
      points: routine.points,
      streak: streakOf(routine.days, finished, today),
      finished: finished.has(today),
      startedAt: starts.get(routine.id) ?? null,
      steps: (steps.get(routine.id) ?? []).filter(step => stepShowsToday(step.onlyWhen, snowOrCold)).map(step => ({
        id: String(step.id), text: step.text, icon: step.icon, done: doneSteps.has(`${routine.id}:${step.id}`),
        ...(step.onlyWhen === "snow_or_cold" ? { onlyWhen: "snow_or_cold" as const } : {}),
      })),
    };
  });
}

export type MarkResult =
  | { kind: "ok"; finished: boolean; justFinished: boolean; pointsEarned: number }
  | { kind: "missing" }
  | { kind: "notToday" }
  | { kind: "closed" }
  | { kind: "finished" };

/**
 * When a tick happens and what the day is, for the window check
 * (lib/routineWindowRules.ts): the minute on the screen's clock, whether it's
 * a school day, and today's first kids' Hatch wake-up.
 */
export interface RoutineMoment extends RoutineDay { minute: number }

/**
 * A routine finished on the screen's local `day`, inside the caller's
 * transaction with the routine's row locked: records the day (streaks count
 * it) and pays its stars once, through the ledger's unique routine + day
 * index. The one payout for routines: the kitchen's last step and the gym's
 * last set both end here, at once and with no parent's approval (the owner's
 * choice for routines; AJ's again for gym workouts, 2026-12-24). Returns the
 * stars paid now: 0 when it has none, it was already paid, or the kid isn't a
 * child of the household any more.
 */
async function finishRoutineDay(tx: Tx, householdId: number, routine: Pick<RoutineRow, "id" | "memberId" | "name" | "points" | "showsOn">, day: string): Promise<number> {
  await tx.insert(kidRoutineDaysTable).values({ routineId: routine.id, day }).onConflictDoNothing();
  if (!(routine.points > 0) || !(await childOf(tx, householdId, routine.memberId))) return 0;
  // The assistant's workouts (migration 0154): once a day per kid and assistant id, even if the routine row was
  // dropped and made again since (lib/gymKidWorkoutsApi.ts). A routine without one reads null on every database.
  const tagged = await tx.execute(sql`SELECT to_jsonb(r) ->> 'external_id' AS external_id FROM kid_routines r WHERE r.id = ${routine.id}`);
  const externalId = (tagged.rows[0] as { external_id: string | null } | undefined)?.external_id ?? null;
  if (externalId !== null) {
    const first = await tx.execute(sql`INSERT INTO kid_routine_external_days (household_id, external_id, member_id, day)
      VALUES (${householdId}, ${externalId}, ${routine.memberId}, ${day}) ON CONFLICT DO NOTHING RETURNING day`);
    if (!first.rows.length) return 0;
  }
  const inserted = await tx.insert(pointTransactionsTable).values({
    householdId,
    memberId: routine.memberId,
    points: routine.points,
    type: "routine",
    // What the kid's stars history in the app says.
    description: `${routine.showsOn === "gym" ? "Gym workout" : "Routine"}: ${routine.name}`,
    routineId: routine.id,
    occurrenceKey: day,
    createdBy: "wall-screen",
  }).onConflictDoNothing().returning({ id: pointTransactionsTable.id });
  return inserted.length ? routine.points : 0;
}

/**
 * A kid marks one step done (or not done) at the wall screen, for the
 * screen's local `day`. The routine row is locked for the change, so a double
 * tap can't finish it twice; finishing records the day and credits the
 * routine's points once (the ledger's unique routine + day index backs that
 * up). Once finished, the day's steps stay done: that's what earned the
 * streak and the points. The kitchen's routines only: a gym workout is
 * "missing" here (it's done in sets, markGymSet).
 */
export async function markRoutineStep(
  ex: Executor,
  args: {
    householdId: number; routineId: number; stepId: number; day: string; done: boolean; snowOrCold?: boolean | null;
    /** The wall screen's route always passes it: a morning routine's tick outside its window today is refused ("closed"). */
    at?: RoutineMoment;
  },
): Promise<MarkResult> {
  return ex.transaction(async tx => {
    const [routine] = await tx.select(ROUTINE).from(kidRoutinesTable).where(and(
      eq(kidRoutinesTable.id, args.routineId),
      eq(kidRoutinesTable.householdId, args.householdId),
    )).for("update").limit(1);
    if (!routine || routine.showsOn !== "kitchen") return { kind: "missing" };
    if (!runsOn(routine.days, args.day)) return { kind: "notToday" };
    if (args.at) {
      const startedAt = (await routineStarts(tx, [routine.id], args.day)).get(routine.id) ?? null;
      const window = routineWindow({ startsAt: routine.startsAt, endsAt: routine.endsAt, startedAt }, args.at);
      if (!tickAllowedAt(window, args.at.minute)) return { kind: "closed" };
    }
    // Today's steps: a snowy-or-cold-days step doesn't count (or take a tick) on a day that isn't one.
    const steps = (await tx.select({ id: kidRoutineStepsTable.id, onlyWhen: kidRoutineStepsTable.onlyWhen }).from(kidRoutineStepsTable)
      .where(eq(kidRoutineStepsTable.routineId, routine.id))).filter(step => stepShowsToday(step.onlyWhen, args.snowOrCold ?? null));
    if (!steps.some(step => step.id === args.stepId)) return { kind: "missing" };
    const [already] = await tx.select({ day: kidRoutineDaysTable.day }).from(kidRoutineDaysTable)
      .where(and(eq(kidRoutineDaysTable.routineId, routine.id), eq(kidRoutineDaysTable.day, args.day))).limit(1);
    if (already) return args.done ? { kind: "ok", finished: true, justFinished: false, pointsEarned: 0 } : { kind: "finished" };

    if (!args.done) {
      await tx.delete(kidRoutineStepMarksTable).where(and(
        eq(kidRoutineStepMarksTable.routineId, routine.id),
        eq(kidRoutineStepMarksTable.day, args.day),
        eq(kidRoutineStepMarksTable.stepId, args.stepId),
      ));
      return { kind: "ok", finished: false, justFinished: false, pointsEarned: 0 };
    }
    await tx.insert(kidRoutineStepMarksTable).values({ routineId: routine.id, day: args.day, stepId: args.stepId }).onConflictDoNothing();
    const marked = await tx.$count(kidRoutineStepMarksTable, and(
      eq(kidRoutineStepMarksTable.routineId, routine.id),
      eq(kidRoutineStepMarksTable.day, args.day),
      inArray(kidRoutineStepMarksTable.stepId, steps.map(step => step.id)),
    ));
    if (marked < steps.length) return { kind: "ok", finished: false, justFinished: false, pointsEarned: 0 };
    const pointsEarned = await finishRoutineDay(tx, args.householdId, routine, args.day);
    return { kind: "ok", finished: true, justFinished: true, pointsEarned };
  });
}

/**
 * A kitchen routine's set start ("HH:MM") if it's this household's, else null (a gym workout
 * too): whether a tick needs today's school day and Hatch.
 */
export async function routineSetStart(ex: Executor, householdId: number, routineId: number): Promise<string | null> {
  const [row] = await ex.select({ startsAt: kidRoutinesTable.startsAt }).from(kidRoutinesTable)
    .where(and(eq(kidRoutinesTable.id, routineId), eq(kidRoutinesTable.householdId, householdId), ON_KITCHEN)).limit(1);
  return row?.startsAt ?? null;
}

export type StartResult =
  | { kind: "ok"; startedAt: string; started: number }
  | { kind: "open" }
  | { kind: "missing" }
  | { kind: "notToday" }
  | { kind: "notMorning" }
  | { kind: "schoolDay" }
  | { kind: "tooEarly" }
  | { kind: "tooLate" }
  | { kind: "needsMigration" };

/**
 * A kid taps Start on a morning routine on a day off (wall screen → Kids →
 * Routines): it opens for every kid whose morning routine has the same name
 * and is on today, from now for as long as its set window (never past noon).
 * While a Start's window is open, a second tap (or another kid's) answers with
 * that time and changes nothing. Once it has closed, Start opens it again and
 * the row keeps the latest time, so an early or accidental tap can't lock a
 * brother or sister out for the day (`allowRoutineStart` caps the taps; stars
 * are paid once a routine a day whatever happens here). Refused on a school
 * day (it opens by itself), before three hours ahead of the set start, from
 * noon, and while the first Hatch wake-up has it open.
 */
export async function startRoutine(
  ex: Executor,
  args: { householdId: number; routineId: number; day: string; at: RoutineMoment },
): Promise<StartResult> {
  try {
    return await ex.transaction(async tx => {
      const [routine] = await tx.select(ROUTINE).from(kidRoutinesTable).where(and(
        eq(kidRoutinesTable.id, args.routineId),
        eq(kidRoutinesTable.householdId, args.householdId),
      )).limit(1);
      if (!routine || routine.showsOn !== "kitchen") return { kind: "missing" };
      if (!runsOn(routine.days, args.day)) return { kind: "notToday" };
      if (!isMorningRoutine(routine.startsAt)) return { kind: "notMorning" };
      if (args.at.schoolDay) return { kind: "schoolDay" };
      // One start at a time per household, so two kids tapping at once record one time.
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('homehub-kid-routine-start'), ${args.householdId})`);
      const startedAt = (await routineStarts(tx, [routine.id], args.day)).get(routine.id) ?? null;
      const window = routineWindow({ startsAt: routine.startsAt, endsAt: routine.endsAt, startedAt }, args.at);
      if (!canStartAt(window, args.at.minute)) {
        const open = openSpanAt(window, args.at.minute);
        // A double tap, or a brother's, while a Start has it open: the same time, nothing changed.
        if (open?.by === "start" && startedAt) return { kind: "ok", startedAt, started: 0 };
        if (open) return { kind: "open" };
        return args.at.minute < (window.startFrom ?? 0) ? { kind: "tooEarly" } : { kind: "tooLate" };
      }
      // Every kid in it: today's morning routines with the same name (the kitchen's, never a gym workout).
      const group = (await tx.select({ id: kidRoutinesTable.id, days: kidRoutinesTable.days, startsAt: kidRoutinesTable.startsAt })
        .from(kidRoutinesTable)
        .where(and(eq(kidRoutinesTable.householdId, args.householdId), eq(kidRoutinesTable.name, routine.name), ON_KITCHEN)))
        .filter(row => runsOn(row.days, args.day) && isMorningRoutine(row.startsAt));
      const at = routineClock(args.at.minute);
      // One row per routine a day, holding the latest Start.
      const saved = await tx.insert(kidRoutineStartsTable)
        .values(group.map(row => ({ routineId: row.id, day: args.day, startedAt: at })))
        .onConflictDoUpdate({ target: [kidRoutineStartsTable.routineId, kidRoutineStartsTable.day], set: { startedAt: at } })
        .returning({ routineId: kidRoutineStartsTable.routineId });
      return { kind: "ok", startedAt: at, started: saved.length };
    });
  } catch (err) {
    if (isMissingTable(err)) return { kind: "needsMigration" };
    throw err;
  }
}

// ── Kids' workouts on the gym screen (migration 0151) ─────────────────────────

/**
 * One exercise on a kid's gym card. `score` only on one that keeps score (migration 0155): its kind and the kid's
 * best so far (null before the first), never the history or another kid's.
 */
export interface GymKidExercise {
  id: string; text: string; icon: string; score?: { kind: ScoreKind; best: number | null };
  /** Done once, after the last set (migration 0162); only there when it is. */
  atEnd?: true;
}

/** A kid's workout on the gym screen today: one of their routines marked for the gym. */
export interface GymKidWorkout {
  id: string;
  /** The kid's first name only. */
  kidName: string;
  kidColor: string | null;
  name: string;
  points: number;
  sets: number;
  /** Sets done today, 0 up to `sets`. All of them and not finished: the once-at-the-end game is left. */
  setsDone: number;
  finished: boolean;
  /** Today's exercises in order, as a kitchen routine's steps (a snowy-or-cold-days one only on such a day). Never ticked one by one. */
  exercises: GymKidExercise[];
}

/** Sets done as the screen sees them: all once finished or with a game left for the end, else at most one short (a parent may have lowered the count since). */
function setsShown(stored: number, sets: number, finished: boolean, endGame: boolean): number {
  return finished ? sets : Math.max(0, Math.min(stored, endGame ? sets : sets - 1));
}

/**
 * The gym screen's kids' workouts for `today` (the screen's local day): every
 * kid's gym routines that run today, oldest kid first, with today's sets done
 * and whether it's finished. Same day and weather rules as the kitchen's
 * routines; no time window (they're on all day). Never a kitchen routine.
 */
export async function gymKidWorkouts(ex: Executor, householdId: number, today: string, snowOrCold: boolean | null = null): Promise<GymKidWorkout[]> {
  const rows = await ex.select({ routine: ROUTINE, kidName: familyMembersTable.name, kidColor: familyMembersTable.color })
    .from(kidRoutinesTable)
    .innerJoin(familyMembersTable, eq(familyMembersTable.id, kidRoutinesTable.memberId))
    .where(and(eq(kidRoutinesTable.householdId, householdId), eq(familyMembersTable.role, "child"), ON_GYM))
    // Kids oldest first, as everywhere (KIDS_BY_AGE in lib/chorePoints.ts), then each kid's workouts as made.
    .orderBy(sql`${familyMembersTable.birthDate} ASC NULLS LAST`, asc(familyMembersTable.name), asc(familyMembersTable.id), asc(kidRoutinesTable.id));
  const todays = rows.filter(row => routineOn(row.routine, today));
  if (!todays.length) return [];
  const ids = todays.map(row => row.routine.id);
  const [steps, setRows, finishedRows] = await Promise.all([
    stepsFor(ex, ids),
    ex.select({ routineId: kidRoutineSetsTable.routineId, done: kidRoutineSetsTable.done }).from(kidRoutineSetsTable)
      .where(and(inArray(kidRoutineSetsTable.routineId, ids), eq(kidRoutineSetsTable.day, today))),
    ex.select({ routineId: kidRoutineDaysTable.routineId }).from(kidRoutineDaysTable)
      .where(and(inArray(kidRoutineDaysTable.routineId, ids), eq(kidRoutineDaysTable.day, today))),
  ]);
  const done = new Map(setRows.map(row => [row.routineId, row.done]));
  const finished = new Set(finishedRows.map(row => row.routineId));
  // Bests only when some exercise keeps score (then 0155, and its table, are there).
  const wanted = todays.flatMap(({ routine }) => (steps.get(routine.id) ?? []).filter(step => step.keepScore)
    .map(step => ({ memberId: routine.memberId, key: exerciseKey(step.text), kind: step.keepScore! })));
  const bests = wanted.length ? await bestsFor(ex, householdId, wanted) : new Map<string, number>();
  return todays.map(({ routine, kidName, kidColor }) => ({
    id: String(routine.id),
    kidName: kidName.trim().split(/\s+/)[0] ?? "",
    kidColor: kidColor ?? null,
    name: routine.name,
    points: routine.points,
    sets: routine.sets,
    setsDone: setsShown(done.get(routine.id) ?? 0, routine.sets, finished.has(routine.id), (steps.get(routine.id) ?? []).some(step => step.onceAtEnd)),
    finished: finished.has(routine.id),
    exercises: (steps.get(routine.id) ?? []).filter(step => stepShowsToday(step.onlyWhen, snowOrCold))
      .map(step => ({
        id: String(step.id), text: step.text, icon: step.icon,
        ...(step.keepScore ? { score: { kind: step.keepScore, best: bests.get(bestKey(routine.memberId, exerciseKey(step.text), step.keepScore)) ?? null } } : {}),
        ...(step.onceAtEnd ? { atEnd: true as const } : {}),
      })),
  }));
}

/**
 * A kid's day in the progress log (migration 0162, lib/gymKidProgress.ts reads
 * it), which outlives the workout. Its last set taken back: not started. In a
 * savepoint, so before 0162 the tap still counts.
 */
async function logGymDay(tx: Tx, householdId: number, routine: Pick<RoutineRow, "id" | "memberId" | "name" | "sets">, day: string, state: { setsDone: number; finished: boolean; stars: number }): Promise<void> {
  try {
    await tx.transaction(async save => {
      if (state.setsDone === 0) {
        await save.execute(sql`DELETE FROM gym_kid_workout_log WHERE routine_id = ${routine.id} AND day = ${day}::date AND finished_at IS NULL`);
        return;
      }
      await save.execute(sql`
        INSERT INTO gym_kid_workout_log (household_id, member_id, routine_id, day, title, external_id, sets, sets_done, started_at, finished_at, stars)
        SELECT ${householdId}, ${routine.memberId}, r.id, ${day}::date, r.name, to_jsonb(r) ->> 'external_id', ${routine.sets}, ${state.setsDone}, now(),
          CASE WHEN ${state.finished}::boolean THEN now() END, ${state.stars}
        FROM kid_routines r WHERE r.id = ${routine.id}
        ON CONFLICT (routine_id, day) DO UPDATE SET member_id = EXCLUDED.member_id, title = EXCLUDED.title, external_id = EXCLUDED.external_id,
          sets = EXCLUDED.sets, sets_done = EXCLUDED.sets_done, finished_at = EXCLUDED.finished_at, stars = EXCLUDED.stars, updated_at = now()`);
    });
  } catch (err) {
    if (!isMissingTable(err)) throw err;
  }
}

export type SetResult =
  /** `memberId` and `name` are for the Activity item only; never sent to the screen. */
  | { kind: "ok"; sets: number; setsDone: number; finished: boolean; justFinished: boolean; pointsEarned: number; memberId: number; name: string }
  /** Not this household's gym workout, or not on today. */
  | { kind: "missing" }
  /** A set no workout has. */
  | { kind: "invalid" }
  /** Not the next set (or, to take one back, not the last one done): the screen is out of date. */
  | { kind: "order" }
  /** Taking a set back after it's finished: the stars are paid. */
  | { kind: "finished" };

/**
 * A kid taps a set on the gym screen, for the screen's local `day`: done marks
 * the next set, not done takes back the last one done. Sets go in order, so
 * any other set is "order"; tapping one that's already so (a double tap)
 * changes nothing. The routine row is locked for the change, so a double tap
 * can't finish it twice. The last set finishes the workout and pays its stars
 * at once, once a day, through the kitchen routines' own payout
 * (finishRoutineDay); after that its sets stay done. With a game once at the
 * end (migration 0162) the last set doesn't finish it: the game does, as one
 * more "set" (`sets` + 1) that can't be taken back, and pays then.
 */
export async function markGymSet(
  ex: Executor,
  args: { householdId: number; routineId: number; set: number; day: string; done: boolean },
): Promise<SetResult> {
  return ex.transaction(async tx => {
    const [routine] = await tx.select(ROUTINE).from(kidRoutinesTable).where(and(
      eq(kidRoutinesTable.id, args.routineId),
      eq(kidRoutinesTable.householdId, args.householdId),
    )).for("update").limit(1);
    if (!routine || routine.showsOn !== "gym" || !routineOn(routine, args.day)) return { kind: "missing" };
    const about = { sets: routine.sets, memberId: routine.memberId, name: routine.name };
    const [endStep] = await tx.select({ id: kidRoutineStepsTable.id }).from(kidRoutineStepsTable)
      .where(and(eq(kidRoutineStepsTable.routineId, routine.id), ONCE_AT_END)).limit(1);
    const total = routine.sets + (endStep ? 1 : 0);
    // The place after the most sets a workout may have is only ever a game's.
    if (args.set > ROUTINE_SETS_MAX && !endStep) return { kind: "invalid" };
    const [already] = await tx.select({ day: kidRoutineDaysTable.day }).from(kidRoutineDaysTable)
      .where(and(eq(kidRoutineDaysTable.routineId, routine.id), eq(kidRoutineDaysTable.day, args.day))).limit(1);
    if (already) {
      return args.done ? { kind: "ok", ...about, setsDone: routine.sets, finished: true, justFinished: false, pointsEarned: 0 } : { kind: "finished" };
    }
    if (args.set < 1 || args.set > total) return { kind: "order" };
    const [row] = await tx.select({ done: kidRoutineSetsTable.done }).from(kidRoutineSetsTable)
      .where(and(eq(kidRoutineSetsTable.routineId, routine.id), eq(kidRoutineSetsTable.day, args.day))).limit(1);
    const done = setsShown(row?.done ?? 0, routine.sets, false, !!endStep);
    const unchanged = { kind: "ok" as const, ...about, setsDone: done, finished: false, justFinished: false, pointsEarned: 0 };
    if (args.done ? args.set <= done : args.set > done) return unchanged;
    if (args.set !== (args.done ? done + 1 : done)) return { kind: "order" };
    const next = args.done ? done + 1 : done - 1;
    const setsDone = Math.min(next, routine.sets);
    await tx.insert(kidRoutineSetsTable).values({ routineId: routine.id, day: args.day, done: setsDone })
      .onConflictDoUpdate({ target: [kidRoutineSetsTable.routineId, kidRoutineSetsTable.day], set: { done: setsDone, updatedAt: new Date() } });
    if (next < total) {
      await logGymDay(tx, args.householdId, routine, args.day, { setsDone, finished: false, stars: 0 });
      return { ...unchanged, setsDone };
    }
    const pointsEarned = await finishRoutineDay(tx, args.householdId, routine, args.day);
    await logGymDay(tx, args.householdId, routine, args.day, { setsDone, finished: true, stars: pointsEarned });
    return { kind: "ok", ...about, setsDone: routine.sets, finished: true, justFinished: true, pointsEarned };
  });
}

/** Starts one household's screen may make: a few a minute, and a day's worth (one routine a day is the use). */
export const ROUTINE_STARTS_PER_MINUTE = 6;
export const ROUTINE_STARTS_PER_DAY = 30;
const startTimes = new Map<number, number[]>();

/** In-memory limit on Start per household; true = allowed (and counted). */
export function allowRoutineStart(householdId: number, now = Date.now()): boolean {
  const dayAgo = now - 24 * 60 * 60 * 1000;
  const recent = (startTimes.get(householdId) ?? []).filter(at => at > dayAgo);
  const lastMinute = recent.filter(at => at > now - 60_000).length;
  if (lastMinute >= ROUTINE_STARTS_PER_MINUTE || recent.length >= ROUTINE_STARTS_PER_DAY) {
    startTimes.set(householdId, recent);
    return false;
  }
  recent.push(now);
  startTimes.set(householdId, recent);
  if (startTimes.size > 1000) for (const [key, times] of startTimes) if (!times.some(at => at > dayAgo)) startTimes.delete(key);
  return true;
}

/**
 * Step changes one household's screens may make per hour (a busy morning with three kids is ~50). The gym screen's
 * set taps have an allowance of their own (allowGymSetTap), so a kid flipping a set on and off at the gym can't use
 * up the kitchen's on a school morning.
 */
export const STEP_MARKS_PER_HOUR = 300;
/** Set taps one household's gym screens may make per hour. */
export const GYM_SET_TAPS_PER_HOUR = 300;
const markTimes = new Map<number, number[]>();
const gymTapTimes = new Map<number, number[]>();

function allowIn(times: Map<number, number[]>, perHour: number, householdId: number, now: number): boolean {
  const since = now - 60 * 60 * 1000;
  const recent = (times.get(householdId) ?? []).filter(at => at > since);
  if (recent.length >= perHour) {
    times.set(householdId, recent);
    return false;
  }
  recent.push(now);
  times.set(householdId, recent);
  if (times.size > 1000) for (const [key, list] of times) if (!list.some(at => at > since)) times.delete(key);
  return true;
}

/** In-memory limit on step marks per household; true = allowed (and counted). */
export function allowStepMark(householdId: number, now = Date.now()): boolean {
  return allowIn(markTimes, STEP_MARKS_PER_HOUR, householdId, now);
}

/** In-memory limit on the gym screen's set taps per household, apart from the kitchen's; true = allowed (and counted). */
export function allowGymSetTap(householdId: number, now = Date.now()): boolean {
  return allowIn(gymTapTimes, GYM_SET_TAPS_PER_HOUR, householdId, now);
}
