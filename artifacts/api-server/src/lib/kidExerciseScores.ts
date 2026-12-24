/**
 * Personal bests for the kids' gym exercises (AJ, 2026-12-24: "Build personal
 * bests"; migration 0155). A parent marks an exercise of a kid's gym workout
 * as keeping score (Kids → Routines: highest number, fastest or longest time); at the
 * gym screen the kid types a number and the card shows the best to beat.
 *
 * - Scores are kept by household, kid and the exercise's words as they
 *   normalize (exerciseKey) plus the kind, never by step row: editing a
 *   workout rewrites its steps, and next week's copy is new rows, but "Make
 *   10 free throws" keeps its best.
 * - The best is worked out from the rows (the highest or longest, or the fastest), so
 *   deleting a wrong score in the app, or the screen's Undo, puts the right
 *   best back by itself. A tie isn't a new best.
 * - Bounded: each kid's exercise keeps its best plus the latest
 *   SCORES_KEPT; older rows are deleted on each save.
 * - Scores pay no stars, ever (a kid could type their way to them), and never
 *   reach the kitchen's screen, its summary or Homie.
 *
 * Kept free of the logger so tests can bundle it. Never log a score, a name
 * or an exercise.
 */
import { sql } from "drizzle-orm";
import type { db } from "@workspace/db";
import { isMissingTable } from "./dbErrors";
import { isScoreKind, runsOn, type ScoreKind } from "./kidRoutines";

/** Highest number and longest time: more is better. Fastest time: less is. */
export const biggerIsBetter = (kind: ScoreKind): boolean => kind !== "fastest";

type Db = typeof db;
type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];
type Executor = Db | Tx;

/** Each kid's exercise keeps its best plus this many latest scores. */
export const SCORES_KEPT = 20;
/** A highest score: a whole number 0–9999. */
export const HIGHEST_MAX = 9999;
/** A time (fastest or longest): whole seconds, 0:01 to 59:59. */
export const FASTEST_MAX_SECONDS = 59 * 60 + 59;
/** The words a key keeps at most. */
const KEY_MAX = 80;

/** An exercise's words as scores are kept by: lowercase, accents and punctuation gone, spaces single. */
export function exerciseKey(text: string): string {
  return text.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ").trim().slice(0, KEY_MAX).trim();
}

/** Whether `value` is a score `kind` can keep. */
export function validScore(kind: ScoreKind, value: unknown): value is number {
  if (typeof value !== "number" || !Number.isInteger(value)) return false;
  return kind === "highest" ? value >= 0 && value <= HIGHEST_MAX : value >= 1 && value <= FASTEST_MAX_SECONDS;
}

/** Whether `value` beats `best` for `kind` (a first score always does; a tie never). */
export function beats(kind: ScoreKind, value: number, best: number | null): boolean {
  return best === null || (biggerIsBetter(kind) ? value > best : value < best);
}

export const bestKey = (memberId: number, key: string, kind: ScoreKind) => `${memberId}|${kind}|${key}`;

/** Each wanted kid's best per exercise and kind, by bestKey. Empty before migration 0155. */
export async function bestsFor(ex: Executor, householdId: number, wanted: Array<{ memberId: number; key: string; kind: ScoreKind }>): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  if (!wanted.length) return out;
  const members = [...new Set(wanted.map(item => item.memberId))];
  const keys = [...new Set(wanted.map(item => item.key))];
  try {
    const result = await ex.execute(sql`
      SELECT member_id AS "memberId", exercise_key AS "key", kind,
        CASE WHEN kind = 'fastest' THEN min(value) ELSE max(value) END AS best
      FROM kid_exercise_scores
      WHERE household_id = ${householdId}
        AND member_id IN (${sql.join(members.map(id => sql`${id}`), sql`, `)})
        AND exercise_key IN (${sql.join(keys.map(key => sql`${key}`), sql`, `)})
      GROUP BY member_id, exercise_key, kind`);
    for (const row of result.rows as Array<{ memberId: number; key: string; kind: ScoreKind; best: number }>) {
      out.set(bestKey(Number(row.memberId), row.key, row.kind), Number(row.best));
    }
  } catch (err) {
    if (!isMissingTable(err)) throw err;
  }
  return out;
}

export type SaveScoreResult =
  | { kind: "ok"; scoreId: number; scoreKind: ScoreKind; value: number; previousBest: number | null; best: number; newBest: boolean }
  /** Not this household's gym workout on today, or not one of its exercises that keeps score. */
  | { kind: "missing" }
  | { kind: "invalid" }
  /** Migration 0155 isn't applied. */
  | { kind: "needsMigration" };

/**
 * A score typed at the gym screen for a kid's exercise (`stepId` of `routineId`), on the screen's local `day`:
 * checked (this household's gym workout, on today, for a kid; the exercise in it and keeping score), saved, older
 * ones trimmed. One kid's exercise at a time (an advisory lock), so two saves can't both be "new best".
 */
export async function saveScore(
  ex: Executor,
  args: { householdId: number; routineId: number; stepId: number; day: string; value: unknown },
): Promise<SaveScoreResult> {
  try {
    return await ex.transaction(async tx => {
      const found = await tx.execute(sql`
        SELECT r.member_id AS "memberId", r.days, s.text, to_jsonb(s) ->> 'keeps_score' AS "keepScore"
        FROM kid_routine_steps s
        JOIN kid_routines r ON r.id = s.routine_id
        JOIN family_members m ON m.id = r.member_id AND m.household_id = r.household_id AND m.role = 'child'
        WHERE s.id = ${args.stepId} AND r.id = ${args.routineId} AND r.household_id = ${args.householdId}
          AND coalesce(to_jsonb(r) ->> 'shows_on', 'kitchen') = 'gym'
        LIMIT 1`);
      const step = found.rows[0] as { memberId: number; days: number; text: string; keepScore: string | null } | undefined;
      if (!step || !runsOn(Number(step.days), args.day)) return { kind: "missing" as const };
      const scoreKind = isScoreKind(step.keepScore) ? step.keepScore : null;
      if (!scoreKind) return { kind: "missing" as const };
      if (!validScore(scoreKind, args.value)) return { kind: "invalid" as const };
      const value = args.value;
      const memberId = Number(step.memberId);
      const key = exerciseKey(step.text);
      if (!key) return { kind: "missing" as const };
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('homehub-kid-scores'), ${memberId})`);
      const previous = (await bestsFor(tx, args.householdId, [{ memberId, key, kind: scoreKind }])).get(bestKey(memberId, key, scoreKind)) ?? null;
      const inserted = await tx.execute(sql`
        INSERT INTO kid_exercise_scores (household_id, member_id, exercise_key, kind, value, exercise, day)
        VALUES (${args.householdId}, ${memberId}, ${key}, ${scoreKind}, ${value}, ${step.text.slice(0, 60)}, ${args.day})
        RETURNING id`);
      const scoreId = Number((inserted.rows[0] as { id: number }).id);
      await trim(tx, args.householdId, memberId, key, scoreKind);
      const newBest = beats(scoreKind, value, previous);
      return { kind: "ok" as const, scoreId, scoreKind, value, previousBest: previous, best: newBest ? value : previous!, newBest };
    });
  } catch (err) {
    if (isMissingTable(err)) return { kind: "needsMigration" };
    throw err;
  }
}

/** Keeps one kid's exercise to its best plus the latest SCORES_KEPT. */
async function trim(tx: Tx, householdId: number, memberId: number, key: string, kind: ScoreKind): Promise<void> {
  const order = biggerIsBetter(kind) ? sql`value DESC, id ASC` : sql`value ASC, id ASC`;
  await tx.execute(sql`
    DELETE FROM kid_exercise_scores
    WHERE household_id = ${householdId} AND member_id = ${memberId} AND exercise_key = ${key} AND kind = ${kind}
      AND id NOT IN (
        SELECT id FROM kid_exercise_scores
        WHERE household_id = ${householdId} AND member_id = ${memberId} AND exercise_key = ${key} AND kind = ${kind}
        ORDER BY created_at DESC, id DESC LIMIT ${SCORES_KEPT})
      AND id <> (
        SELECT id FROM kid_exercise_scores
        WHERE household_id = ${householdId} AND member_id = ${memberId} AND exercise_key = ${key} AND kind = ${kind}
        ORDER BY ${order} LIMIT 1)`);
}

/**
 * Deletes one score of this household (the app's "delete", or the gym screen's Undo, which checks it may first).
 * Returns that kid's exercise's best afterwards (null with none left), or "missing".
 */
export async function deleteScore(ex: Executor, householdId: number, scoreId: number): Promise<{ kind: "ok"; scoreKind: ScoreKind; best: number | null } | { kind: "missing" }> {
  try {
    return await ex.transaction(async tx => {
      const gone = await tx.execute(sql`
        DELETE FROM kid_exercise_scores WHERE id = ${scoreId} AND household_id = ${householdId}
        RETURNING member_id AS "memberId", exercise_key AS "key", kind`);
      const row = gone.rows[0] as { memberId: number; key: string; kind: ScoreKind } | undefined;
      if (!row) return { kind: "missing" as const };
      const best = (await bestsFor(tx, householdId, [{ memberId: Number(row.memberId), key: row.key, kind: row.kind }]))
        .get(bestKey(Number(row.memberId), row.key, row.kind)) ?? null;
      return { kind: "ok" as const, scoreKind: row.kind, best };
    });
  } catch (err) {
    if (isMissingTable(err)) return { kind: "missing" };
    throw err;
  }
}

/** One kid's exercise in the app's list: its words (as last typed), kind, best and the latest scores, newest first. */
export interface KidBest {
  key: string;
  exercise: string;
  kind: ScoreKind;
  best: number;
  scores: Array<{ id: string; value: number; day: string; best: boolean }>;
}
export interface KidBests { memberId: string; name: string; exercises: KidBest[] }

/**
 * Every kid's bests in the household for the app (Kids → Routines → Personal bests): kids oldest first, each
 * exercise by its words. Empty before migration 0155. Parents only (the route checks).
 */
/** The app's list shows each kid's newest this many exercises. */
export const BESTS_LIST_EXERCISES = 40;

export async function listBests(ex: Executor, householdId: number): Promise<KidBests[]> {
  let rows: Array<{ id: number; memberId: number; name: string; key: string; kind: ScoreKind; value: number; exercise: string; day: string }>;
  try {
    const result = await ex.execute(sql`
      SELECT s.id, s.member_id AS "memberId", m.name, s.exercise_key AS "key", s.kind, s.value, s.exercise, s.day::text AS day
      FROM kid_exercise_scores s
      JOIN family_members m ON m.id = s.member_id AND m.household_id = s.household_id AND m.role = 'child'
      WHERE s.household_id = ${householdId}
      ORDER BY m.birth_date ASC NULLS LAST, m.name ASC, m.id ASC, s.created_at DESC, s.id DESC
      LIMIT 20000`);
    rows = result.rows as typeof rows;
  } catch (err) {
    if (isMissingTable(err)) return [];
    throw err;
  }
  const kids = new Map<number, { memberId: string; name: string; exercises: Map<string, KidBest & { bestId: number }> }>();
  for (const row of rows) {
    const memberId = Number(row.memberId);
    const kid = kids.get(memberId) ?? { memberId: String(memberId), name: row.name.trim().split(/\s+/)[0] ?? "", exercises: new Map() };
    kids.set(memberId, kid);
    const at = `${row.kind}|${row.key}`;
    // The newest BESTS_LIST_EXERCISES exercises a kid scored (rows come newest first), so reworded ones can't grow it forever.
    if (!kid.exercises.has(at) && kid.exercises.size >= BESTS_LIST_EXERCISES) continue;
    const value = Number(row.value);
    const entry = kid.exercises.get(at) ?? { key: row.key, exercise: row.exercise, kind: row.kind, best: value, bestId: Number(row.id), scores: [] };
    if (beats(row.kind, value, entry.best) || (value === entry.best && Number(row.id) < entry.bestId)) { entry.best = value; entry.bestId = Number(row.id); }
    entry.scores.push({ id: String(row.id), value, day: row.day, best: false });
    kid.exercises.set(at, entry);
  }
  return [...kids.values()].map(kid => ({
    memberId: kid.memberId,
    name: kid.name,
    exercises: [...kid.exercises.values()]
      .sort((a, b) => a.exercise.localeCompare(b.exercise) || a.kind.localeCompare(b.kind))
      .map(({ bestId, ...entry }) => ({ ...entry, scores: entry.scores.map(score => ({ ...score, best: Number(score.id) === bestId })) })),
  }));
}

// ── The gym screen's Undo: only the score this screen just saved ──────────────

/** How long after saving a score the same screen may take it back. */
export const SCORE_UNDO_MS = 15_000;
const justSaved = new Map<number, { screen: string; householdId: number; at: number }>();

/** Remembers a score this screen saved, for its Undo: only its latest (an earlier one can no longer be taken back here). */
export function rememberScore(scoreId: number, screen: string, householdId: number, now = Date.now()): void {
  for (const [id, entry] of justSaved) if (now - entry.at > SCORE_UNDO_MS || entry.screen === screen) justSaved.delete(id);
  justSaved.set(scoreId, { screen, householdId, at: now });
}

/** Whether this screen may take back `scoreId` now (once: the memory is spent). */
export function takeUndo(scoreId: number, screen: string, householdId: number, now = Date.now()): boolean {
  const entry = justSaved.get(scoreId);
  if (!entry || entry.screen !== screen || entry.householdId !== householdId || now - entry.at > SCORE_UNDO_MS || now < entry.at - 1_000) return false;
  justSaved.delete(scoreId);
  return true;
}

// ── Limits (in memory, per household) ─────────────────────────────────────────

export const SCORES_PER_MINUTE = 20;
export const SCORES_PER_DAY = 300;
const scoreTimes = new Map<number, number[]>();

/** One more score save for this household: true = allowed (and counted). 20 a minute and 300 a day. */
export function allowScore(householdId: number, now = Date.now()): boolean {
  const times = (scoreTimes.get(householdId) ?? []).filter(at => now - at < 24 * 60 * 60_000);
  const lastMinute = times.filter(at => now - at < 60_000).length;
  if (lastMinute >= SCORES_PER_MINUTE || times.length >= SCORES_PER_DAY) {
    scoreTimes.set(householdId, times);
    return false;
  }
  times.push(now);
  scoreTimes.set(householdId, times);
  return true;
}

/** For tests: forget every limit and Undo. */
export function resetScoreMemory(): void {
  scoreTimes.clear();
  justSaved.clear();
}


/**
 * "Keep score" when a save doesn't say it (Harper replaces the kids' workouts every day through the agent API, by
 * date, and may leave it out): the same words for the same kid keep their setting. In order: the parent's last choice
 * for those words (kid_exercise_score_settings, Off included), else what the kid's gym workouts say now, newest
 * first (Off included), else the kind of the kid's latest score for those words, else off. Steps that said it are
 * left as said. Read before the save changes anything.
 */
export async function settleKeepScore(ex: Executor, householdId: number, memberId: number, steps: Array<{ text: string; keepScore?: ScoreKind | null }>): Promise<Array<ScoreKind | null>> {
  if (steps.every(step => step.keepScore !== undefined)) return steps.map(step => step.keepScore ?? null);
  // Asked first, not caught: inside the save's transaction a failed read would spoil everything after it.
  if (!(await tablesReady(ex))) return steps.map(step => step.keepScore ?? null);
  const known = new Map<string, ScoreKind | null>();
  const note = (key: string, kind: unknown) => { if (key && !known.has(key)) known.set(key, isScoreKind(kind) ? kind : null); };
  const chosen = await ex.execute(sql`
    SELECT exercise_key AS key, kind FROM kid_exercise_score_settings WHERE household_id = ${householdId} AND member_id = ${memberId}`);
  for (const row of chosen.rows as Array<{ key: string; kind: unknown }>) note(row.key, row.kind);
  const now = await ex.execute(sql`
    SELECT s.text, to_jsonb(s)->>'keeps_score' AS kind
    FROM kid_routine_steps s JOIN kid_routines r ON r.id = s.routine_id
    WHERE r.household_id = ${householdId} AND r.member_id = ${memberId} AND to_jsonb(r)->>'shows_on' = 'gym'
    ORDER BY r.updated_at DESC NULLS LAST, s.id DESC
    LIMIT 2000`);
  for (const row of now.rows as Array<{ text: string; kind: unknown }>) note(exerciseKey(row.text), row.kind);
  const scored = await ex.execute(sql`
    SELECT DISTINCT ON (exercise_key) exercise_key AS key, kind FROM kid_exercise_scores
    WHERE household_id = ${householdId} AND member_id = ${memberId}
    ORDER BY exercise_key, created_at DESC, id DESC`);
  for (const row of scored.rows as Array<{ key: string; kind: unknown }>) note(row.key, row.kind);
  return steps.map(step => step.keepScore !== undefined ? step.keepScore : known.get(exerciseKey(step.text)) ?? null);
}

/** Remembers a parent's Keep score choice (a save that said it) for each of a kid's exercise words. */
export async function rememberKeepScore(ex: Executor, householdId: number, memberId: number, steps: Array<{ text: string; keepScore?: ScoreKind | null }>): Promise<void> {
  const said = new Map<string, ScoreKind | null>();
  for (const step of steps) if (step.keepScore !== undefined) { const key = exerciseKey(step.text); if (key) said.set(key, step.keepScore); }
  if (!said.size || !(await tablesReady(ex))) return;
  const values = sql.join([...said].map(([key, kind]) => sql`(${householdId}, ${memberId}, ${key}, ${kind}, now())`), sql`, `);
  await ex.execute(sql`
    INSERT INTO kid_exercise_score_settings (household_id, member_id, exercise_key, kind, updated_at) VALUES ${values}
    ON CONFLICT (household_id, member_id, exercise_key) DO UPDATE SET kind = EXCLUDED.kind, updated_at = now()`);
}

async function tablesReady(ex: Executor): Promise<boolean> {
  const ready = await ex.execute(sql`SELECT to_regclass('kid_exercise_scores') IS NOT NULL AND to_regclass('kid_exercise_score_settings') IS NOT NULL AS ready`);
  return (ready.rows[0] as { ready?: boolean } | undefined)?.ready === true;
}
