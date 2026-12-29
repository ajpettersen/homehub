/**
 * The kids' progress at the gym screen over some days, for a parent or the
 * owner's assistant (GET /api/gym-kid-workouts/progress; owner, 2026-12-29):
 * which workouts each kid started or finished, sets done, when, stars earned,
 * and the scores and personal bests from their games. Read-only, from
 * gym_kid_workout_log (migration 0162; written by markGymSet, kept after the
 * workout itself is gone) and kid_exercise_scores (0155, which keeps each
 * exercise's best plus its latest 20). Never reachable from /api/kiosk. Never
 * log a name, a title or a score.
 */
import { sql } from "drizzle-orm";
import { isMissingTable } from "./dbErrors";
import { beats } from "./kidExerciseScores";
import type { ProgressRange } from "./gymProgressRange";
import type { Executor, ScoreKind } from "./kidRoutines";

export interface ProgressWorkout {
  workoutId: string; externalId: string | null; day: string; title: string; status: "started" | "finished";
  sets: number; setsDone: number; startedAt: string | null; finishedAt: string | null; stars: number;
}
export interface ProgressScore { day: string; exercise: string; kind: ScoreKind; value: number; at: string; personalBest: boolean }
export interface ProgressBest { exercise: string; kind: ScoreKind; best: number; day: string }
export interface ProgressKid {
  memberId: string; name: string; workoutsStarted: number; workoutsFinished: number; setsDone: number; starsEarned: number;
  workouts: ProgressWorkout[]; scores: ProgressScore[]; personalBests: ProgressBest[];
}

const iso = (value: unknown): string | null => value === null || value === undefined ? null : new Date(value as string | Date).toISOString();

/** Every kid of the household, oldest first, with what they did in the range. Null before migration 0162. */
export async function gymKidProgress(ex: Executor, householdId: number, range: ProgressRange): Promise<(ProgressRange & { kids: ProgressKid[] }) | null> {
  let log: Array<Record<string, unknown>>;
  try {
    log = (await ex.execute(sql`SELECT member_id, routine_id, day::text AS day, title, external_id, sets, sets_done, started_at, finished_at, stars
      FROM gym_kid_workout_log WHERE household_id = ${householdId} AND day BETWEEN ${range.from}::date AND ${range.to}::date
      ORDER BY day, coalesce(finished_at, started_at), routine_id`)).rows as typeof log;
  } catch (err) {
    if (isMissingTable(err)) return null;
    throw err;
  }
  const kids = (await ex.execute(sql`SELECT id, name FROM family_members WHERE household_id = ${householdId} AND role = 'child'
    ORDER BY birth_date ASC NULLS LAST, name, id`)).rows as Array<{ id: number; name: string }>;
  // Every score of theirs (bounded: a best plus 20 per exercise), so a best from before the range is still the best.
  let scores: Array<{ id: number; member_id: number; exercise_key: string; exercise: string; kind: ScoreKind; value: number; day: string; created_at: string }> = [];
  try {
    scores = (await ex.execute(sql`SELECT id, member_id, exercise_key, exercise, kind, value, day::text AS day, created_at
      FROM kid_exercise_scores WHERE household_id = ${householdId} ORDER BY created_at, id LIMIT 20000`)).rows as typeof scores;
  } catch (err) {
    if (!isMissingTable(err)) throw err;
  }
  const best = new Map<string, (typeof scores)[number]>();
  const keyOf = (score: (typeof scores)[number]) => `${score.member_id}|${score.kind}|${score.exercise_key}`;
  for (const score of scores) {
    const now = best.get(keyOf(score));
    if (!now || beats(score.kind, Number(score.value), Number(now.value))) best.set(keyOf(score), score);
  }
  return {
    ...range,
    kids: kids.map(kid => {
      const memberId = Number(kid.id);
      const workouts = log.filter(row => Number(row.member_id) === memberId).map((row): ProgressWorkout => ({
        workoutId: String(row.routine_id), externalId: (row.external_id as string | null) ?? null, day: String(row.day), title: String(row.title),
        status: row.finished_at === null ? "started" : "finished", sets: Number(row.sets), setsDone: Number(row.sets_done),
        startedAt: iso(row.started_at), finishedAt: iso(row.finished_at), stars: Number(row.stars),
      }));
      const mine = scores.filter(score => Number(score.member_id) === memberId && score.day >= range.from && score.day <= range.to);
      const played = [...new Set(mine.map(keyOf))].map(key => best.get(key)!);
      return {
        memberId: String(memberId),
        name: String(kid.name ?? "").trim().split(/\s+/)[0] ?? "",
        workoutsStarted: workouts.length,
        workoutsFinished: workouts.filter(workout => workout.status === "finished").length,
        setsDone: workouts.reduce((sum, workout) => sum + workout.setsDone, 0),
        starsEarned: workouts.reduce((sum, workout) => sum + workout.stars, 0),
        workouts,
        scores: mine.map(score => ({
          day: score.day, exercise: score.exercise, kind: score.kind, value: Number(score.value), at: iso(score.created_at)!,
          personalBest: best.get(keyOf(score))!.id === score.id,
        })),
        personalBests: played.map(score => ({ exercise: score.exercise, kind: score.kind, best: Number(score.value), day: score.day }))
          .sort((a, b) => a.exercise.localeCompare(b.exercise)),
      };
    }),
  };
}
