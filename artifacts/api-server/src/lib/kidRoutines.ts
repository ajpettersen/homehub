/**
 * Kids' routines: a parent sets them up per kid in the app (name, weekdays, a
 * time window, ordered steps with an icon from ROUTINE_ICONS). The wall
 * screen reads today's and marks steps done one at a time. Progress belongs
 * to the household-local day the screen is in, so it starts over at local
 * midnight. Finishing every step records the day (streaks count those) and,
 * if the parent set points, credits them through the points ledger at most
 * once per routine per day (row lock plus a unique index).
 *
 * Kept free of the logger so tests can bundle it.
 */
import { and, asc, eq, gte, inArray, sql } from "drizzle-orm";
import {
  db,
  familyMembersTable,
  kidRoutineDaysTable,
  kidRoutineStartsTable,
  kidRoutineStepMarksTable,
  kidRoutineStepsTable,
  kidRoutinesTable,
  pointTransactionsTable,
  type KidRoutine,
} from "@workspace/db";
import { isMissingTable } from "./dbErrors";
import { addMaintenanceDays } from "./maintenanceDates";
import { canStartAt, isMorningRoutine, openSpanAt, routineClock, routineWindow, tickAllowedAt, type RoutineDay } from "./routineWindowRules";

type Db = typeof db;
type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];
export type Executor = Db | Tx;

/** The icons a step may use (names the web maps to pictures). Keep in step with components/kiosk/routineIcons.ts. */
export const ROUTINE_ICONS = [
  "sun", "moon", "bed", "toothbrush", "shower", "bath", "shirt", "shoes", "hair",
  "breakfast", "snack", "dinner", "water", "medicine", "backpack", "homework", "book",
  "music", "practice", "tidy", "laundry", "dishes", "pet", "plant", "outside", "screen-off", "hug", "star",
  // Added for chores and rewards (lib/kidPictures.ts); routines may use them too.
  "trash", "movie", "game", "treat", "gift",
] as const;
export type RoutineIcon = typeof ROUTINE_ICONS[number];

export const ROUTINE_NAME_MAX = 40;
export const STEP_TEXT_MAX = 60;
export const STEPS_MAX = 12;
export const ROUTINE_POINTS_MAX = 1000;
/** Routines one household may have. */
export const ROUTINES_MAX = 40;
/** How far back a streak is counted. */
const STREAK_LOOKBACK_DAYS = 400;

export interface RoutineInput {
  memberId: number;
  name: string;
  days: number;
  startsAt: string;
  endsAt: string;
  points: number;
  steps: { text: string; icon: RoutineIcon; onlyWhen: StepCondition | null }[];
}

/** A step shown only on some days: "snow_or_cold" = only when lib/weatherWear.ts snowOrColdDay says so. */
export const STEP_CONDITIONS = ["snow_or_cold"] as const;
export type StepCondition = typeof STEP_CONDITIONS[number];

/** Whether a step shows today: always, unless it's a snowy-or-cold-only step on a day known not to be one. */
export function stepShowsToday(onlyWhen: string | null | undefined, snowOrCold: boolean | null): boolean {
  return onlyWhen !== "snow_or_cold" || snowOrCold !== false;
}

const TIME = /^([01][0-9]|2[0-3]):[0-5][0-9]$/;

/** A parent's routine from the app, checked. */
export function parseRoutineInput(body: unknown): { ok: true; value: RoutineInput } | { ok: false; error: string } {
  if (!body || typeof body !== "object") return { ok: false, error: "Missing routine" };
  const input = body as Record<string, unknown>;
  const memberId = Number(input.memberId);
  if (!Number.isInteger(memberId) || memberId <= 0) return { ok: false, error: "Pick a kid" };
  const name = typeof input.name === "string" ? input.name.replace(/\s+/g, " ").trim() : "";
  if (!name || name.length > ROUTINE_NAME_MAX) return { ok: false, error: `Name it (up to ${ROUTINE_NAME_MAX} characters)` };
  const days = Number(input.days);
  if (!Number.isInteger(days) || days < 1 || days > 127) return { ok: false, error: "Pick at least one day" };
  const startsAt = typeof input.startsAt === "string" ? input.startsAt : "";
  const endsAt = typeof input.endsAt === "string" ? input.endsAt : "";
  if (!TIME.test(startsAt) || !TIME.test(endsAt)) return { ok: false, error: "Times look like 06:45" };
  if (startsAt >= endsAt) return { ok: false, error: "It has to end after it starts (on the same day)" };
  const points = input.points === undefined || input.points === null || input.points === "" ? 0 : Number(input.points);
  if (!Number.isInteger(points) || points < 0 || points > ROUTINE_POINTS_MAX) return { ok: false, error: `Stars are a whole number from 0 to ${ROUTINE_POINTS_MAX}` };
  if (!Array.isArray(input.steps) || input.steps.length < 1 || input.steps.length > STEPS_MAX) return { ok: false, error: `Give it 1 to ${STEPS_MAX} steps` };
  const steps: RoutineInput["steps"] = [];
  for (const raw of input.steps) {
    const step = raw && typeof raw === "object" ? raw as Record<string, unknown> : {};
    const text = typeof step.text === "string" ? step.text.replace(/\s+/g, " ").trim() : "";
    if (!text || text.length > STEP_TEXT_MAX) return { ok: false, error: `Each step needs words (up to ${STEP_TEXT_MAX} characters)` };
    const icon = typeof step.icon === "string" && (ROUTINE_ICONS as readonly string[]).includes(step.icon) ? step.icon as RoutineIcon : null;
    if (!icon) return { ok: false, error: "Pick a picture for each step" };
    const onlyWhen = step.onlyWhen === undefined || step.onlyWhen === null || step.onlyWhen === "" ? null
      : (STEP_CONDITIONS as readonly string[]).includes(step.onlyWhen as string) ? step.onlyWhen as StepCondition : undefined;
    if (onlyWhen === undefined) return { ok: false, error: "That step option isn't one HomeHub knows" };
    steps.push({ text, icon, onlyWhen });
  }
  return { ok: true, value: { memberId, name, days, startsAt, endsAt, points, steps } };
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

async function childOf(ex: Executor, householdId: number, memberId: number) {
  const [child] = await ex.select({ id: familyMembersTable.id }).from(familyMembersTable).where(and(
    eq(familyMembersTable.id, memberId),
    eq(familyMembersTable.householdId, householdId),
    eq(familyMembersTable.role, "child"),
  )).limit(1);
  return child ?? null;
}

interface StepRow { id: number; text: string; icon: string; onlyWhen: string | null }

async function stepsFor(ex: Executor, routineIds: number[]) {
  if (!routineIds.length) return new Map<number, StepRow[]>();
  const rows = await ex.select().from(kidRoutineStepsTable)
    .where(inArray(kidRoutineStepsTable.routineId, routineIds))
    .orderBy(asc(kidRoutineStepsTable.routineId), asc(kidRoutineStepsTable.position), asc(kidRoutineStepsTable.id));
  const by = new Map<number, StepRow[]>();
  for (const row of rows) {
    const list = by.get(row.routineId) ?? [];
    list.push({ id: row.id, text: row.text, icon: row.icon, onlyWhen: row.onlyWhen ?? null });
    by.set(row.routineId, list);
  }
  return by;
}

function routineJson(routine: KidRoutine, steps: StepRow[]) {
  return {
    id: String(routine.id),
    memberId: String(routine.memberId),
    name: routine.name,
    days: routine.days,
    startsAt: routine.startsAt,
    endsAt: routine.endsAt,
    points: routine.points,
    steps: steps.map(step => ({ id: String(step.id), text: step.text, icon: step.icon, onlyWhen: step.onlyWhen })),
  };
}

/** Every routine in the household, for the app's editor. */
export async function listRoutines(ex: Executor, householdId: number) {
  const routines = await ex.select().from(kidRoutinesTable)
    .where(eq(kidRoutinesTable.householdId, householdId))
    .orderBy(asc(kidRoutinesTable.startsAt), asc(kidRoutinesTable.id));
  const steps = await stepsFor(ex, routines.map(routine => routine.id));
  return routines.map(routine => routineJson(routine, steps.get(routine.id) ?? []));
}

export type SaveResult = { kind: "ok"; routine: ReturnType<typeof routineJson> } | { kind: "missing" } | { kind: "noKid" } | { kind: "tooMany" };

/** Creates a routine, or replaces one (`id`) with new fields and steps. Changing the steps starts today's progress over. */
export async function saveRoutine(
  ex: Executor,
  args: { householdId: number; id?: number; input: RoutineInput; by: string },
): Promise<SaveResult> {
  return ex.transaction(async tx => {
    if (!(await childOf(tx, args.householdId, args.input.memberId))) return { kind: "noKid" };
    const fields = {
      memberId: args.input.memberId,
      name: args.input.name,
      days: args.input.days,
      startsAt: args.input.startsAt,
      endsAt: args.input.endsAt,
      points: args.input.points,
    };
    let routine: KidRoutine | undefined;
    if (args.id === undefined) {
      // Counted with the household's routines locked, so two saves can't both squeeze past the cap.
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('homehub-kid-routines'), ${args.householdId})`);
      const count = await tx.$count(kidRoutinesTable, eq(kidRoutinesTable.householdId, args.householdId));
      if (count >= ROUTINES_MAX) return { kind: "tooMany" };
      [routine] = await tx.insert(kidRoutinesTable).values({ ...fields, householdId: args.householdId, createdBy: args.by }).returning();
    } else {
      [routine] = await tx.update(kidRoutinesTable).set({ ...fields, updatedAt: new Date() })
        .where(and(eq(kidRoutinesTable.id, args.id), eq(kidRoutinesTable.householdId, args.householdId)))
        .returning();
      if (!routine) return { kind: "missing" };
      const old = await tx.select({ id: kidRoutineStepsTable.id, text: kidRoutineStepsTable.text, icon: kidRoutineStepsTable.icon, onlyWhen: kidRoutineStepsTable.onlyWhen })
        .from(kidRoutineStepsTable).where(eq(kidRoutineStepsTable.routineId, routine.id))
        .orderBy(asc(kidRoutineStepsTable.position), asc(kidRoutineStepsTable.id));
      // Same steps (only the name, days, window or points changed): keep them, and today's ticks.
      const same = old.length === args.input.steps.length && old.every((step, i) => step.text === args.input.steps[i].text && step.icon === args.input.steps[i].icon);
      if (same) {
        // Only a step's "snowy or cold days" option changed: update it in place, keeping today's ticks.
        for (const [i, step] of old.entries()) {
          const onlyWhen = args.input.steps[i].onlyWhen;
          if ((step.onlyWhen ?? null) !== onlyWhen) {
            await tx.update(kidRoutineStepsTable).set({ onlyWhen }).where(eq(kidRoutineStepsTable.id, step.id));
            step.onlyWhen = onlyWhen;
          }
        }
      }
      if (same) return { kind: "ok", routine: routineJson(routine, old) };
      await tx.delete(kidRoutineStepsTable).where(eq(kidRoutineStepsTable.routineId, routine.id));
    }
    const steps = await tx.insert(kidRoutineStepsTable).values(args.input.steps.map((step, position) => ({
      routineId: routine!.id, position, text: step.text, icon: step.icon, onlyWhen: step.onlyWhen,
    }))).returning({ id: kidRoutineStepsTable.id, text: kidRoutineStepsTable.text, icon: kidRoutineStepsTable.icon, onlyWhen: kidRoutineStepsTable.onlyWhen });
    return { kind: "ok", routine: routineJson(routine, steps) };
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
 * streak. The screen decides which windows are open by its own clock.
 */
export async function kioskRoutines(ex: Executor, householdId: number, today: string, snowOrCold: boolean | null = null): Promise<KioskRoutine[]> {
  const rows = await ex.select({
    routine: kidRoutinesTable,
    kidName: familyMembersTable.name,
    kidColor: familyMembersTable.color,
  }).from(kidRoutinesTable)
    .innerJoin(familyMembersTable, eq(familyMembersTable.id, kidRoutinesTable.memberId))
    .where(eq(kidRoutinesTable.householdId, householdId))
    .orderBy(asc(kidRoutinesTable.startsAt), asc(familyMembersTable.name), asc(kidRoutinesTable.id));
  const todays = rows.filter(row => runsOn(row.routine.days, today));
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
 * A kid marks one step done (or not done) at the wall screen, for the
 * screen's local `day`. The routine row is locked for the change, so a double
 * tap can't finish it twice; finishing records the day and credits the
 * routine's points once (the ledger's unique routine + day index backs that
 * up). Once finished, the day's steps stay done: that's what earned the
 * streak and the points.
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
    const [routine] = await tx.select().from(kidRoutinesTable).where(and(
      eq(kidRoutinesTable.id, args.routineId),
      eq(kidRoutinesTable.householdId, args.householdId),
    )).for("update").limit(1);
    if (!routine) return { kind: "missing" };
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

    await tx.insert(kidRoutineDaysTable).values({ routineId: routine.id, day: args.day }).onConflictDoNothing();
    let pointsEarned = 0;
    if (routine.points > 0 && await childOf(tx, args.householdId, routine.memberId)) {
      const inserted = await tx.insert(pointTransactionsTable).values({
        householdId: args.householdId,
        memberId: routine.memberId,
        points: routine.points,
        type: "routine",
        description: `Routine: ${routine.name}`,
        routineId: routine.id,
        occurrenceKey: args.day,
        createdBy: "wall-screen",
      }).onConflictDoNothing().returning({ id: pointTransactionsTable.id });
      pointsEarned = inserted.length ? routine.points : 0;
    }
    return { kind: "ok", finished: true, justFinished: true, pointsEarned };
  });
}

/** A routine's set start ("HH:MM") if it's this household's, else null: whether a tick needs today's school day and Hatch. */
export async function routineSetStart(ex: Executor, householdId: number, routineId: number): Promise<string | null> {
  const [row] = await ex.select({ startsAt: kidRoutinesTable.startsAt }).from(kidRoutinesTable)
    .where(and(eq(kidRoutinesTable.id, routineId), eq(kidRoutinesTable.householdId, householdId))).limit(1);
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
      const [routine] = await tx.select().from(kidRoutinesTable).where(and(
        eq(kidRoutinesTable.id, args.routineId),
        eq(kidRoutinesTable.householdId, args.householdId),
      )).limit(1);
      if (!routine) return { kind: "missing" };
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
      // Every kid in it: today's morning routines with the same name.
      const group = (await tx.select({ id: kidRoutinesTable.id, days: kidRoutinesTable.days, startsAt: kidRoutinesTable.startsAt })
        .from(kidRoutinesTable)
        .where(and(eq(kidRoutinesTable.householdId, args.householdId), eq(kidRoutinesTable.name, routine.name))))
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

/** Step changes one household's screen may make per hour (a busy morning with three kids is ~50). */
export const STEP_MARKS_PER_HOUR = 300;
const markTimes = new Map<number, number[]>();

/** In-memory limit on step marks per household; true = allowed (and counted). */
export function allowStepMark(householdId: number, now = Date.now()): boolean {
  const since = now - 60 * 60 * 1000;
  const recent = (markTimes.get(householdId) ?? []).filter(at => at > since);
  if (recent.length >= STEP_MARKS_PER_HOUR) {
    markTimes.set(householdId, recent);
    return false;
  }
  recent.push(now);
  markTimes.set(householdId, recent);
  if (markTimes.size > 1000) for (const [key, times] of markTimes) if (!times.some(at => at > since)) markTimes.delete(key);
  return true;
}
