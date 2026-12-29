/**
 * A parents' workout in sections (lib/gymSections.ts has the rules; migration
 * 0162 the columns and the checks). An exercise's `section` and `perSide` are
 * what the assistant sent, else worked out from its words.
 *
 * The last section's check (stretching, when there is any) is the workout's own
 * completed state, not a second fact beside it: checking it completes the
 * workout, unchecking it puts it back to scheduled, and a workout completed or
 * reopened in the app reads the same way here. The other checks are rows in
 * workout_section_checks.
 *
 * The new columns are read out of the row as JSON and never declared on the
 * Drizzle table, so everything keeps working before 0162; writing them then
 * throws SectionsNeedMigration (503). Never log an exercise or a title.
 */
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { db, workoutExercisesTable, workoutsTable, type WorkoutExercise } from "@workspace/db";
import { isMissingTable } from "./dbErrors";
import { GYM_SECTIONS, isGymSection, lastSection, perSideOf, sectionList, sectionsOf, type GymSection } from "./gymSections";

type Db = typeof db;
type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];
type Executor = Db | Tx;

export class SectionsNeedMigration extends Error {
  constructor() { super("WORKOUT_SECTIONS_NEED_MIGRATION"); }
}
export const SECTIONS_NOT_READY = "Workout sections aren't switched on yet (migration 0162). Leave section and perSide out, or try again after HomeHub's next update.";
export const SECTION_FIELDS_RULE = `section is one of ${GYM_SECTIONS.join(", ")} (or null: worked out), perSide is true, false or null`;

export async function sectionsReady(ex: Executor): Promise<boolean> {
  const result = await ex.execute(sql`SELECT to_regclass('workout_section_checks') IS NOT NULL AS ok`);
  return (result.rows[0] as { ok?: boolean } | undefined)?.ok === true;
}

// ── Exercises ───────────────────────────────────────────────────────────────

/** What a request said about an exercise's section; a field left out isn't there. */
export interface SectionFields { section?: GymSection | null; perSide?: boolean | null }

/** An exercise's section and perSide from a request body, or false when one isn't valid. */
export function sectionFields(raw: unknown): SectionFields | false {
  const item = raw && typeof raw === "object" ? raw as Record<string, unknown> : {};
  const fields: SectionFields = {};
  if (item.section !== undefined) {
    if (item.section !== null && !isGymSection(item.section)) return false;
    fields.section = item.section;
  }
  if (item.perSide !== undefined) {
    if (item.perSide !== null && typeof item.perSide !== "boolean") return false;
    fields.perSide = item.perSide;
  }
  return fields;
}

/** A body's exercises as validated, each with its section fields (the generated schemas drop them); false when one isn't valid. */
export function withSectionFields<T extends object>(parsed: readonly T[] | null | undefined, raw: unknown): Array<T & SectionFields> | false {
  const list = Array.isArray(raw) ? raw : [];
  const out: Array<T & SectionFields> = [];
  for (const [index, exercise] of (parsed ?? []).entries()) {
    const fields = sectionFields(list[index]);
    if (!fields) return false;
    out.push({ ...exercise, ...fields });
  }
  return out;
}

/** Saves what was said for one exercise; nothing said writes nothing. */
export async function saveSectionFields(tx: Executor, exerciseId: number, fields: SectionFields): Promise<void> {
  const set = [
    ...(fields.section !== undefined ? [sql`section = ${fields.section}`] : []),
    ...(fields.perSide !== undefined ? [sql`per_side = ${fields.perSide}`] : []),
  ];
  // Nulls are what a row already says before 0162, or as made.
  if (!set.length || !(await sectionsReady(tx))) {
    if (fields.section || typeof fields.perSide === "boolean") throw new SectionsNeedMigration();
    return;
  }
  await tx.execute(sql`UPDATE workout_exercises SET ${sql.join(set, sql`, `)} WHERE id = ${exerciseId}`);
}

export type SectionedExercise = WorkoutExercise & { section: GymSection; sectionGuessed: boolean; perSide: boolean };

/** Workouts' exercises in order, each with its section and whether it's per side. */
export async function sectionedExercises(ex: Executor, workoutIds: number[]): Promise<Map<number, SectionedExercise[]>> {
  const out = new Map<number, SectionedExercise[]>();
  if (!workoutIds.length) return out;
  const rows = await ex.select({
    exercise: workoutExercisesTable,
    section: sql<string | null>`to_jsonb(${workoutExercisesTable}) ->> 'section'`,
    perSide: sql<string | null>`to_jsonb(${workoutExercisesTable}) ->> 'per_side'`,
  }).from(workoutExercisesTable).where(inArray(workoutExercisesTable.workoutId, workoutIds))
    .orderBy(asc(workoutExercisesTable.sortOrder), asc(workoutExercisesTable.id));
  for (const workoutId of workoutIds) {
    const mine = rows.filter(row => row.exercise.workoutId === workoutId);
    const sections = sectionsOf(mine.map(row => ({ ...row.exercise, section: row.section })));
    out.set(workoutId, mine.map((row, index) => ({
      ...row.exercise,
      section: sections[index],
      sectionGuessed: !isGymSection(row.section),
      perSide: perSideOf({ ...row.exercise, perSide: row.perSide === null ? null : row.perSide === "true" }),
    })));
  }
  return out;
}

// ── Checks ──────────────────────────────────────────────────────────────────

export interface SectionState { section: GymSection; checkedAt: string | null }

async function storedChecks(ex: Executor, workoutIds: number[]): Promise<Array<{ workoutId: number; section: string; checkedAt: Date }>> {
  if (!workoutIds.length) return [];
  try {
    const result = await ex.execute(sql`SELECT workout_id, section, checked_at FROM workout_section_checks
      WHERE workout_id IN (${sql.join(workoutIds.map(id => sql`${id}`), sql`, `)})`);
    return (result.rows as Array<{ workout_id: number; section: string; checked_at: string | Date }>)
      .map(row => ({ workoutId: Number(row.workout_id), section: row.section, checkedAt: new Date(row.checked_at) }));
  } catch (err) {
    if (isMissingTable(err)) return [];
    throw err;
  }
}

type SessionState = { id: number; sessionStatus: string; completedAt: Date | null };

/** Each workout's sections in order, with when each was checked (null: not). The last one's is the workout's completed time. */
export async function sectionStates(ex: Executor, workouts: readonly SessionState[], exercises: Map<number, SectionedExercise[]>): Promise<Map<number, SectionState[]>> {
  const stored = await storedChecks(ex, workouts.map(workout => workout.id));
  return new Map(workouts.map(workout => {
    const sections = sectionList(exercises.get(workout.id) ?? []);
    const last = lastSection(sections);
    return [workout.id, sections.map((section): SectionState => {
      const at = stored.find(row => row.workoutId === workout.id && row.section === section)?.checkedAt ?? null;
      const checkedAt = section !== last ? at
        : workout.sessionStatus === "completed" ? workout.completedAt ?? at : null;
      return { section, checkedAt: checkedAt?.toISOString() ?? null };
    })];
  }));
}

export type MarkSectionResult =
  | { kind: "ok"; done: boolean; sections: SectionState[] }
  | { kind: "missing" }
  /** Not a planned workout, or it's marked skipped. */
  | { kind: "closed" }
  | { kind: "needsMigration" };

/**
 * Checks (or unchecks) one section of a planned workout. The last section completes the workout at `at`, or puts it
 * back to scheduled, whatever the others say. The workout's row is locked, so a double tap or two screens change
 * nothing twice, and a repeat keeps the first time. The caller has checked whose workout it is and that it's today's.
 */
export async function markSection(ex: Executor, args: { workoutId: number; section: GymSection; done: boolean; at: Date }): Promise<MarkSectionResult> {
  return ex.transaction(async (tx): Promise<MarkSectionResult> => {
    const [workout] = await tx.select().from(workoutsTable).where(eq(workoutsTable.id, args.workoutId)).for("update").limit(1);
    if (!workout) return { kind: "missing" };
    if (workout.scheduledDate === null || !["scheduled", "completed"].includes(workout.sessionStatus)) return { kind: "closed" };
    const exercises = await sectionedExercises(tx, [workout.id]);
    const sections = sectionList(exercises.get(workout.id) ?? []);
    if (!sections.includes(args.section)) return { kind: "missing" };
    const last = args.section === lastSection(sections);
    const ready = await sectionsReady(tx);
    // The last section needs only the workout's own state, so it works before 0162.
    if (!ready && !last) return { kind: "needsMigration" };
    let state: SessionState = workout;
    if (last && args.done !== (workout.sessionStatus === "completed")) {
      [state] = await tx.update(workoutsTable).set(args.done
        ? { sessionStatus: "completed", completedAt: args.at, followUpDismissedAt: args.at }
        : { sessionStatus: "scheduled", completedAt: null })
        .where(and(eq(workoutsTable.id, workout.id))).returning();
    }
    if (ready) {
      if (args.done) await tx.execute(sql`INSERT INTO workout_section_checks (workout_id, section, checked_at)
        VALUES (${workout.id}, ${args.section}, ${args.at.toISOString()}::timestamptz) ON CONFLICT DO NOTHING`);
      else await tx.execute(sql`DELETE FROM workout_section_checks WHERE workout_id = ${workout.id} AND section = ${args.section}`);
    }
    return { kind: "ok", done: state.sessionStatus === "completed", sections: (await sectionStates(tx, [state], exercises)).get(workout.id) ?? [] };
  });
}

/** How late a check may arrive and keep its own time (the gym was offline). */
export const SECTION_LATE_MS = 12 * 60 * 60_000;

/** When it was tapped, as the screen says, if that's believable (up to 12 hours ago, not ahead); else now. */
export function tappedAt(value: unknown, now = new Date()): Date {
  const at = typeof value === "string" ? new Date(value) : null;
  if (!at || Number.isNaN(at.valueOf()) || at > now || now.valueOf() - at.valueOf() > SECTION_LATE_MS) return now;
  return at;
}
