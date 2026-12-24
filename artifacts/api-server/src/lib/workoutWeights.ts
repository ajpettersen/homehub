/**
 * Weights on the parents' shared gym card (AJ, 2026-12-24; migration 0156).
 *
 * AJ and Emily share one workout but lift different weights, so a weight is a person's for an exercise's words
 * (`exerciseKey`, the same normalizing as the kids' personal bests), never the shared workout's. The planned
 * `weight_lbs` on the exercise stays as Harper or the app wrote it; an entry never changes it.
 *
 * - The gym screen (routes/kioskWorkout.ts, behind the workouts' PIN) shows each participant's weight today, else
 *   the last one they used, and saves one for a person taking part in one of today's workouts on that screen.
 * - The app (routes/workoutWeights.ts) shows a workout's weights to the parents taking part in it, and lets them
 *   fix one; another adult's weights show only on workouts both take part in. Harper's key may read (owner,
 *   2026-12-24), never write.
 * - Never the kitchen screen or Homie, and nothing here is logged but error names.
 * - Bounded: one row per person, words and day, and each person's latest WEIGHTS_KEPT per words.
 */
import { sql } from "drizzle-orm";
import type { db } from "@workspace/db";
import { exerciseKey } from "./kidExerciseScores";

type Db = typeof db;
type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];
export type Executor = Db | Tx;

export const WEIGHT_MAX_LBS = 999.5;
/** Each person keeps this many days of weights per exercise's words. */
export const WEIGHTS_KEPT = 30;

/** A weight in pounds: 0–999.5 in halves (22.5). */
export function validWeight(lbs: unknown): lbs is number {
  return typeof lbs === "number" && Number.isFinite(lbs) && lbs >= 0 && lbs <= WEIGHT_MAX_LBS && Number.isInteger(lbs * 2);
}

/**
 * Whether the plan says an exercise takes no weight: duration only (a plank, a run), or marked bodyweight in its
 * notes or by a planned weight of 0. Never guessed from the name.
 */
export function takesWeight(exercise: { weightLbs: number | null; reps: number | null; durationSeconds: number | null; notes: string | null }): boolean {
  if (exercise.weightLbs === 0) return false;
  if (exercise.notes && /\bbody[\s-]?weight\b/i.test(exercise.notes)) return false;
  if ((exercise.durationSeconds ?? 0) > 0 && !exercise.reps && !exercise.weightLbs) return false;
  return true;
}

async function ready(ex: Executor): Promise<boolean> {
  const answer = await ex.execute(sql`SELECT to_regclass('workout_weights') IS NOT NULL AS ready`);
  return (answer.rows[0] as { ready?: boolean } | undefined)?.ready === true;
}

export interface PersonWeight { memberId: string; today: number | null; last: number | null }

/**
 * Today's and the last earlier weight for each person on each exercise's words: by `${memberId}|${key}`. Null
 * before 0156 (the screen then shows no chips).
 */
export async function weightsFor(ex: Executor, householdId: number, memberIds: number[], names: string[], today: string): Promise<Map<string, { today: number | null; last: number | null }> | null> {
  const out = new Map<string, { today: number | null; last: number | null }>();
  const keys = [...new Set(names.map(exerciseKey).filter(Boolean))];
  if (!(await ready(ex))) return null;
  if (!memberIds.length || !keys.length) return out;
  const rows = await ex.execute(sql`
    SELECT DISTINCT ON (member_id, exercise_key, is_today) member_id AS "memberId", exercise_key AS key, half_lbs AS half, is_today AS "isToday"
    FROM (
      SELECT *, day = ${today}::date AS is_today FROM workout_weights
      WHERE household_id = ${householdId}
        AND member_id IN (${sql.join(memberIds.map(id => sql`${id}`), sql`, `)})
        AND exercise_key IN (${sql.join(keys.map(key => sql`${key}`), sql`, `)})
        AND day <= ${today}::date
    ) w
    ORDER BY member_id, exercise_key, is_today, day DESC, updated_at DESC, id DESC`);
  for (const row of rows.rows as Array<{ memberId: number; key: string; half: number; isToday: boolean }>) {
    const at = `${row.memberId}|${row.key}`;
    const entry = out.get(at) ?? { today: null, last: null };
    if (row.isToday) entry.today = Number(row.half) / 2;
    else entry.last = Number(row.half) / 2;
    out.set(at, entry);
  }
  return out;
}

/** The weights on an exercise row, for its participants, in their order (none for one that takes no weight). */
export function weightsOnExercise(found: Map<string, { today: number | null; last: number | null }>, participantIds: number[], name: string): PersonWeight[] {
  const key = exerciseKey(name);
  return participantIds.map(id => ({ memberId: String(id), ...(found.get(`${id}|${key}`) ?? { today: null, last: null }) }));
}

export type SaveWeight = { kind: "ok"; lbs: number | null } | { kind: "needsMigration" };

/**
 * Sets (or with null, clears) a person's weight for an exercise's words on `day`, noting the workout and exercise
 * row it was for. The caller has checked the person, workout and exercise. Keeps the latest WEIGHTS_KEPT days.
 */
export async function saveWeight(ex: Db, args: {
  householdId: number; memberId: number; name: string; lbs: number | null; day: string; workoutId: number; exerciseId: number;
}): Promise<SaveWeight> {
  const key = exerciseKey(args.name);
  return ex.transaction(async tx => {
    if (!(await ready(tx))) return { kind: "needsMigration" } as const;
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('homehub-workout-weights'), ${args.memberId})`);
    await tx.execute(sql`DELETE FROM workout_weights WHERE household_id = ${args.householdId} AND member_id = ${args.memberId}
      AND exercise_key = ${key} AND day = ${args.day}::date`);
    if (args.lbs === null) return { kind: "ok", lbs: null } as const;
    await tx.execute(sql`INSERT INTO workout_weights (household_id, member_id, exercise_key, exercise, half_lbs, day, workout_id, workout_exercise_id)
      VALUES (${args.householdId}, ${args.memberId}, ${key}, ${args.name.slice(0, 120)}, ${Math.round(args.lbs * 2)}, ${args.day}::date, ${args.workoutId}, ${args.exerciseId})`);
    await tx.execute(sql`DELETE FROM workout_weights WHERE id IN (
      SELECT id FROM workout_weights WHERE household_id = ${args.householdId} AND member_id = ${args.memberId} AND exercise_key = ${key}
      ORDER BY day DESC, id DESC OFFSET ${WEIGHTS_KEPT})`);
    return { kind: "ok", lbs: args.lbs } as const;
  });
}

export interface WeightHistory {
  memberId: string;
  exercises: Array<{ key: string; exercise: string; latest: number; recent: Array<{ day: string; lbs: number; workoutId: string | null }> }>;
}

/**
 * Each person's weights per exercise (latest first, at most `recent` days each), for the app and Harper's key.
 * `sharedWith`: only weights logged on workouts that member also takes part in (another adult's), else all.
 */
export async function weightHistory(ex: Executor, householdId: number, memberIds: number[], options: { sharedWith?: number; recent?: number } = {}): Promise<WeightHistory[]> {
  if (!memberIds.length || !(await ready(ex))) return [];
  const recent = Math.max(1, Math.min(WEIGHTS_KEPT, options.recent ?? 10));
  const shared = options.sharedWith === undefined ? sql`TRUE`
    : sql`w.workout_id IN (SELECT workout_id FROM workout_participants WHERE member_id = ${options.sharedWith})`;
  const rows = await ex.execute(sql`
    SELECT w.member_id AS "memberId", w.exercise_key AS key, w.exercise, w.half_lbs AS half, w.day::text AS day, w.workout_id AS "workoutId"
    FROM workout_weights w
    WHERE w.household_id = ${householdId} AND w.member_id IN (${sql.join(memberIds.map(id => sql`${id}`), sql`, `)}) AND ${shared}
    ORDER BY w.member_id, w.day DESC, w.id DESC
    LIMIT 5000`);
  const people = new Map<number, Map<string, WeightHistory["exercises"][number]>>();
  for (const row of rows.rows as Array<{ memberId: number; key: string; exercise: string; half: number; day: string; workoutId: number | null }>) {
    const mine = people.get(row.memberId) ?? new Map();
    people.set(row.memberId, mine);
    const lbs = Number(row.half) / 2;
    const entry = mine.get(row.key) ?? { key: row.key, exercise: row.exercise, latest: lbs, recent: [] };
    if (entry.recent.length < recent) entry.recent.push({ day: row.day, lbs, workoutId: row.workoutId === null ? null : String(row.workoutId) });
    mine.set(row.key, entry);
  }
  return memberIds.filter(id => people.has(id)).map(id => ({ memberId: String(id), exercises: [...people.get(id)!.values()].slice(0, 100) }));
}

/** A workout's logged weights by exercise row and person (on its own day's rows), for the app's workout view. */
export async function weightsOnWorkout(ex: Executor, householdId: number, workoutId: number): Promise<Array<{ exerciseId: string; memberId: string; lbs: number }>> {
  if (!(await ready(ex))) return [];
  const rows = await ex.execute(sql`
    SELECT workout_exercise_id AS "exerciseId", member_id AS "memberId", half_lbs AS half FROM workout_weights
    WHERE household_id = ${householdId} AND workout_id = ${workoutId} AND workout_exercise_id IS NOT NULL
    ORDER BY id`);
  return (rows.rows as Array<{ exerciseId: number; memberId: number; half: number }>).map(row => ({ exerciseId: String(row.exerciseId), memberId: String(row.memberId), lbs: Number(row.half) / 2 }));
}

// ── Limits at the gym screen (in memory, like the screen's other caps) ───────
const PER_MINUTE = 60;
const PER_DAY = 400;
const used = new Map<number, { minute: number; inMinute: number; day: string; inDay: number }>();
export function allowWeight(householdId: number, now = Date.now()): boolean {
  const minute = Math.floor(now / 60_000), day = new Date(now).toISOString().slice(0, 10);
  const entry = used.get(householdId) ?? { minute, inMinute: 0, day, inDay: 0 };
  if (entry.minute !== minute) { entry.minute = minute; entry.inMinute = 0; }
  if (entry.day !== day) { entry.day = day; entry.inDay = 0; }
  if (entry.inMinute >= PER_MINUTE || entry.inDay >= PER_DAY) return false;
  entry.inMinute += 1; entry.inDay += 1;
  used.set(householdId, entry);
  return true;
}
export const WEIGHT_LIMITS = { perMinute: PER_MINUTE, perDay: PER_DAY };
export function resetWeightLimits(): void { used.clear(); }
