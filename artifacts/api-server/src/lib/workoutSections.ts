/**
 * A parents' workout in sections (lib/gymSections.ts has the rules; migration
 * 0162 the columns and the checks). An exercise's `section` and `perSide` are
 * what the assistant sent, else worked out from its words.
 *
 * The last section's check (stretching, when there is any) is the workout's own
 * completed state, not a second fact beside it: checking it completes the
 * workout, unchecking it puts it back to scheduled, and a workout completed or
 * reopened in the app reads the same way here. The other checks are rows in
 * workout_section_checks. A tap that arrives late (a retry) never undoes what
 * someone did after it: tapOf and staleTap.
 *
 * The new columns are read out of the row as JSON and never declared on the
 * Drizzle table, so everything keeps working before 0162; writing them then
 * throws SectionsNeedMigration (503). Never log an exercise or a title.
 */
import { asc, eq, inArray, sql } from "drizzle-orm";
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
      WHERE checked_at IS NOT NULL AND workout_id IN (${sql.join(workoutIds.map(id => sql`${id}`), sql`, `)})`);
    return (result.rows as Array<{ workout_id: number; section: string; checked_at: string | Date }>)
      .map(row => ({ workoutId: Number(row.workout_id), section: row.section, checkedAt: new Date(row.checked_at) }));
  } catch (err) {
    if (isMissingTable(err)) return [];
    throw err;
  }
}

type SessionState = { id: number; sessionStatus: string; completedAt: Date | null };

/** Each workout's sections in order, with when each was checked (null: not). The last one's is the workout's completed time. */
export async function sectionStates(ex: Executor, workouts: readonly SessionState[], exercises: Map<number, SectionedExercise[]>, ready = true): Promise<Map<number, SectionState[]>> {
  // `ready` false (known before 0162): the missing table isn't asked for, since that would undo a transaction's writes.
  const stored = ready ? await storedChecks(ex, workouts.map(workout => workout.id)) : [];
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

/** How late a tap may arrive and keep its own time (the gym was offline). */
export const TAP_LATE_MS = 12 * 60 * 60_000;

/** A check tapped at the gym screen, on the server's clock. */
export interface Tap {
  /** When it was tapped; null when that can't be known (a retry whose age makes no sense: the tablet's clock moved). */
  at: Date | null;
  /** Sent before, so it may have been saved already and changed by someone since. */
  resend: boolean;
  screenId: string;
  /** The tablet's own time for it: only ever compared with the same tablet's other taps. */
  screenMs: number | null;
}

/**
 * The tap in a request: { at, ageMs, resend }, `at` being the tablet's time for it, `ageMs` how long ago that was as it's
 * sent and `resend` whether it was sent before. The tablet's clock may be off, so the time kept is the server's own,
 * less the age (up to 12 hours).
 */
export function tapOf(body: unknown, screenId: string, now = new Date()): Tap {
  const { at, ageMs, resend } = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
  const screenMs = typeof at === "string" ? Date.parse(at) : NaN;
  const known = typeof ageMs === "number" && ageMs >= 0 && ageMs <= TAP_LATE_MS;
  return {
    at: known ? new Date(now.valueOf() - ageMs) : resend === true ? null : now,
    resend: resend === true,
    screenId,
    screenMs: Number.isNaN(screenMs) ? null : screenMs,
  };
}

/** What last changed a check: when, and which screen's tap ("<screen id>@<its own time>"; null: not a tap). */
export interface LastChange { at: Date | null; tap: string | null }
const tapText = (tap: Tap) => (tap.screenMs === null ? null : `${tap.screenId}@${tap.screenMs}`);

/** Whether something was changed after this tap, so the tap must change nothing. */
export function staleTap(last: LastChange, tap: Tap): boolean {
  if (!last.at) return false;
  const split = last.tap?.lastIndexOf("@") ?? -1;
  if (last.tap && split > 0 && last.tap.slice(0, split) === tap.screenId && (!tap.resend || tap.screenMs !== null)) {
    // Its own last tap: the screen sends them one at a time, in order. Only a retry can be older.
    return tap.resend && tap.screenMs! < Number(last.tap.slice(split + 1));
  }
  return !tap.at || tap.at < last.at;
}

export type MarkSectionResult =
  /** `stale`: someone changed it after the tap, so nothing was changed; the rest is how it is now. */
  | { kind: "ok"; done: boolean; sections: SectionState[]; stale: boolean }
  | { kind: "missing" }
  /** Not a planned workout, or it's marked skipped. */
  | { kind: "closed" }
  | { kind: "needsMigration" };

/**
 * Checks (or unchecks) one section of a planned workout, or (section null) the whole workout. The last section
 * completes the workout at the time of the tap, or puts it back to scheduled, whatever the others say. The workout's
 * row is locked, so a double tap or two screens change nothing twice, a repeat keeps the first time, and a tap from
 * before the last change changes nothing. The caller has checked whose workout it is and that it's today's.
 */
export async function markSection(ex: Executor, args: { workoutId: number; section: GymSection | null; done: boolean; tap: Tap }): Promise<MarkSectionResult> {
  const { tap, section } = args;
  return ex.transaction(async (tx): Promise<MarkSectionResult> => {
    const [row] = await tx.select({
      workout: workoutsTable,
      changedAt: sql<string | null>`to_jsonb(${workoutsTable}) ->> 'session_status_changed_at'`,
      changedTap: sql<string | null>`to_jsonb(${workoutsTable}) ->> 'session_status_tap'`,
      updatedAt: sql<string | null>`to_jsonb(${workoutsTable}) ->> 'updated_at'`,
    }).from(workoutsTable).where(eq(workoutsTable.id, args.workoutId)).for("update").limit(1);
    if (!row) return { kind: "missing" };
    const { workout } = row;
    if (workout.scheduledDate === null || !["scheduled", "completed"].includes(workout.sessionStatus)) return { kind: "closed" };
    const exercises = await sectionedExercises(tx, [workout.id]);
    const sections = sectionList(exercises.get(workout.id) ?? []);
    if (section && !sections.includes(section)) return { kind: "missing" };
    const ready = await sectionsReady(tx);
    const at = tap.at ?? new Date();
    let state: SessionState = workout;
    let stale = false;
    if (!section || section === lastSection(sections)) {
      if (args.done !== (workout.sessionStatus === "completed")) {
        // Before 0162 nobody knows when it was completed or reopened: a retry goes by the row's last change of any kind.
        const changed = ready ? row.changedAt : tap.resend ? row.updatedAt : null;
        stale = staleTap({ at: changed ? new Date(changed) : null, tap: ready ? row.changedTap : null }, tap);
        if (!stale) {
          [state] = await tx.update(workoutsTable).set(args.done
            ? { sessionStatus: "completed", completedAt: at, followUpDismissedAt: at }
            : { sessionStatus: "scheduled", completedAt: null })
            .where(eq(workoutsTable.id, workout.id)).returning();
          // The trigger said "now, by nobody": it was this tap, then.
          if (ready) await tx.execute(sql`UPDATE workouts SET session_status_changed_at = ${at.toISOString()}::timestamptz, session_status_tap = ${tapText(tap)} WHERE id = ${workout.id}`);
        }
      }
    } else {
      if (!ready) return { kind: "needsMigration" };
      const result = await tx.execute(sql`SELECT checked_at, changed_at, tap FROM workout_section_checks WHERE workout_id = ${workout.id} AND section = ${section}`);
      const last = result.rows[0] as { checked_at: string | Date | null; changed_at: string | Date; tap: string | null } | undefined;
      if (args.done !== !!last?.checked_at) {
        stale = !!last && staleTap({ at: new Date(last.changed_at), tap: last.tap }, tap);
        const checkedAt = args.done ? at.toISOString() : null;
        if (!stale) await tx.execute(sql`INSERT INTO workout_section_checks (workout_id, section, checked_at, changed_at, tap)
          VALUES (${workout.id}, ${section}, ${checkedAt}::timestamptz, ${at.toISOString()}::timestamptz, ${tapText(tap)})
          ON CONFLICT (workout_id, section) DO UPDATE SET checked_at = EXCLUDED.checked_at, changed_at = EXCLUDED.changed_at, tap = EXCLUDED.tap`);
      }
    }
    return { kind: "ok", done: state.sessionStatus === "completed", sections: (await sectionStates(tx, [state], exercises, ready)).get(workout.id) ?? [], stale };
  });
}
