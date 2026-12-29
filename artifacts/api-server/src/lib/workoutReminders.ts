// Workouts → Health and the opt-in "mark your workout" reminder: the database
// side (migration 0114). Signed-in app only: nothing here is reachable from
// /api/kiosk, voice or the agent key. Never log a workout's contents.
import {
  db,
  familyMembersTable,
  householdNotificationPreferencesTable,
  workoutExercisesTable,
  workoutMovesTable,
  workoutParticipantsTable,
  workoutPreferencesTable,
  workoutReminderSettingsTable,
  workoutsTable,
} from "@workspace/db";
import { and, asc, eq, gte, inArray, sql } from "drizzle-orm";
import {
  healthRangeStart,
  workoutHealth,
  type HealthMove,
  type HealthWorkout,
  type WorkoutHealth,
} from "./workoutHealthMath";
import { resolveMaintenanceTimeZone } from "./maintenanceDates";
import { DEFAULT_REMIND_AT, reminderBody, reminderDue } from "./workoutReminderRules";

/** Missing table (42P01) or column (42703): 0114 hasn't been applied. */
export function needsMigration(err: unknown): boolean {
  const code = (err as { code?: string; cause?: { code?: string } } | null)?.code
    ?? (err as { cause?: { code?: string } } | null)?.cause?.code;
  return code === "42P01" || code === "42703";
}

function localDate(now: Date, timezone: string): { date: string; time: string } {
  const read = (zone: string) => {
    const parts = new Intl.DateTimeFormat("en-CA", {
      timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit",
      hour: "2-digit", minute: "2-digit", hourCycle: "h23",
    }).formatToParts(now);
    const part = (type: Intl.DateTimeFormatPartTypes) => parts.find(value => value.type === type)?.value ?? "";
    return { date: `${part("year")}-${part("month")}-${part("day")}`, time: `${part("hour")}:${part("minute")}` };
  };
  try {
    return read(timezone);
  } catch {
    return read("UTC");
  }
}

/**
 * The household's workout day: Workouts' own timezone, else the notification one, else UTC. A stored "UTC" is the
 * column's default, not a choice (it turned "today" over at 6 PM Central), so it counts as not set.
 */
export async function workoutTimezones(householdIds: number[]): Promise<Map<number, string>> {
  if (householdIds.length === 0) return new Map();
  const [workoutRows, notificationRows] = await Promise.all([
    db.select({ householdId: workoutPreferencesTable.householdId, timezone: workoutPreferencesTable.timezone })
      .from(workoutPreferencesTable).where(inArray(workoutPreferencesTable.householdId, householdIds)),
    db.select({ householdId: householdNotificationPreferencesTable.householdId, timezone: householdNotificationPreferencesTable.timezone })
      .from(householdNotificationPreferencesTable).where(inArray(householdNotificationPreferencesTable.householdId, householdIds)),
  ]);
  const zones = new Map<number, string>();
  for (const id of householdIds) zones.set(id, "UTC");
  for (const rows of [notificationRows, workoutRows]) {
    for (const row of rows) if (row.timezone && row.timezone !== "UTC" && resolveMaintenanceTimeZone(row.timezone)) zones.set(row.householdId, row.timezone);
  }
  return zones;
}

/** One household's, or `fallback` (a screen's own zone) when neither was ever picked. */
export async function workoutTimezone(householdId: number, fallback?: unknown): Promise<string> {
  const zone = (await workoutTimezones([householdId])).get(householdId) ?? "UTC";
  if (zone !== "UTC" || !fallback) return zone;
  return resolveMaintenanceTimeZone(fallback) ?? "UTC";
}

export async function workoutToday(householdId: number, now = new Date()): Promise<string> {
  const zones = await workoutTimezones([householdId]);
  return localDate(now, zones.get(householdId) ?? "UTC").date;
}

// ── Reminder setting (one per adult) ──────────────────────────────────────

export interface ReminderSetting {
  enabled: boolean;
  remindAt: string;
  /** false until migration 0114 is applied: the switch can't be saved yet. */
  available: boolean;
}

export async function readReminderSetting(householdId: number, memberId: number): Promise<ReminderSetting> {
  try {
    const [row] = await db.select().from(workoutReminderSettingsTable).where(and(
      eq(workoutReminderSettingsTable.householdId, householdId),
      eq(workoutReminderSettingsTable.memberId, memberId),
    )).limit(1);
    return { enabled: row?.enabled ?? false, remindAt: row?.remindAt ?? DEFAULT_REMIND_AT, available: true };
  } catch (err) {
    if (needsMigration(err)) return { enabled: false, remindAt: DEFAULT_REMIND_AT, available: false };
    throw err;
  }
}

export async function saveReminderSetting(
  householdId: number,
  memberId: number,
  value: { enabled: boolean; remindAt: string },
): Promise<ReminderSetting> {
  const [row] = await db.insert(workoutReminderSettingsTable).values({
    householdId, memberId, enabled: value.enabled, remindAt: value.remindAt,
  }).onConflictDoUpdate({
    target: [workoutReminderSettingsTable.householdId, workoutReminderSettingsTable.memberId],
    set: { enabled: value.enabled, remindAt: value.remindAt, updatedAt: new Date() },
  }).returning();
  return { enabled: row.enabled, remindAt: row.remindAt, available: true };
}

// ── Moves ─────────────────────────────────────────────────────────────────

/**
 * Notes that a planned workout moved, inside the caller's transaction and in
 * a savepoint, so before 0114 is applied the move itself still happens.
 */
export async function recordWorkoutMove(
  tx: any,
  move: { householdId: number; workoutId: number; fromDate: string | null; toDate: string },
): Promise<void> {
  if (!move.fromDate || move.fromDate === move.toDate) return;
  try {
    await tx.transaction(async (sp: any) => {
      await sp.insert(workoutMovesTable).values({
        householdId: move.householdId,
        workoutId: move.workoutId,
        fromDate: move.fromDate,
        toDate: move.toDate,
      });
    });
  } catch (err) {
    if (!needsMigration(err)) throw err;
  }
}

// ── Health ────────────────────────────────────────────────────────────────

/**
 * One adult's Health: only workouts they take part in (their own, and
 * "Together" ones they're in). Nobody else's.
 */
export async function loadWorkoutHealth(householdId: number, memberId: number, now = new Date()): Promise<WorkoutHealth> {
  const today = await workoutToday(householdId, now);
  const from = healthRangeStart(today);
  const dayExpression = sql<string>`COALESCE(${workoutsTable.scheduledDate}, ${workoutsTable.workoutDate})`;
  const rows = await db.select({
    id: workoutsTable.id,
    date: dayExpression,
    status: workoutsTable.sessionStatus,
    scheduledDate: workoutsTable.scheduledDate,
    title: workoutsTable.title,
    durationMinutes: workoutsTable.durationMinutes,
  }).from(workoutsTable)
    .innerJoin(workoutParticipantsTable, eq(workoutParticipantsTable.workoutId, workoutsTable.id))
    .innerJoin(familyMembersTable, eq(familyMembersTable.id, workoutParticipantsTable.memberId))
    .where(and(
      eq(workoutParticipantsTable.memberId, memberId),
      eq(familyMembersTable.householdId, householdId),
      gte(dayExpression, from),
    ));
  const ids = rows.map(row => row.id);
  const [participants, exercises, moves] = ids.length === 0 ? [[], [], []] : await Promise.all([
    db.select({ workoutId: workoutParticipantsTable.workoutId, n: sql<number>`count(*)::int` })
      .from(workoutParticipantsTable).where(inArray(workoutParticipantsTable.workoutId, ids))
      .groupBy(workoutParticipantsTable.workoutId),
    db.select({
      workoutId: workoutExercisesTable.workoutId,
      muscleGroups: workoutExercisesTable.muscleGroups,
      sets: workoutExercisesTable.sets,
      reps: workoutExercisesTable.reps,
      weightLbs: workoutExercisesTable.weightLbs,
      durationSeconds: workoutExercisesTable.durationSeconds,
    }).from(workoutExercisesTable).where(inArray(workoutExercisesTable.workoutId, ids))
      .orderBy(asc(workoutExercisesTable.sortOrder), asc(workoutExercisesTable.id)),
    loadMoves(householdId, ids),
  ]);
  const counts = new Map(participants.map(row => [row.workoutId, Number(row.n)]));
  const byWorkout = new Map<number, HealthWorkout["exercises"]>();
  for (const exercise of exercises) {
    const list = byWorkout.get(exercise.workoutId) ?? [];
    list.push({
      muscleGroups: exercise.muscleGroups ?? [],
      sets: exercise.sets,
      reps: exercise.reps,
      weightLbs: exercise.weightLbs,
      durationSeconds: exercise.durationSeconds,
    });
    byWorkout.set(exercise.workoutId, list);
  }
  const workouts: HealthWorkout[] = rows.map(row => ({
    id: row.id,
    date: String(row.date).slice(0, 10),
    status: row.status,
    planned: row.scheduledDate !== null,
    together: (counts.get(row.id) ?? 1) > 1,
    title: row.title,
    durationMinutes: row.durationMinutes,
    exercises: byWorkout.get(row.id) ?? [],
  }));
  return workoutHealth({ today, workouts, moves });
}

async function loadMoves(householdId: number, workoutIds: number[]): Promise<HealthMove[]> {
  try {
    const rows = await db.select({ workoutId: workoutMovesTable.workoutId, fromDate: workoutMovesTable.fromDate })
      .from(workoutMovesTable)
      .where(and(eq(workoutMovesTable.householdId, householdId), inArray(workoutMovesTable.workoutId, workoutIds)));
    return rows;
  } catch (err) {
    if (needsMigration(err)) return [];
    throw err;
  }
}

// ── The reminder push ─────────────────────────────────────────────────────

export interface WorkoutReminderEvent {
  householdId: number;
  memberId: number;
  workoutId: number;
  localDate: string;
  title: string;
  body: string;
}

/**
 * Planned workouts, on their own day, that someone who turned the reminder on
 * hasn't marked by their time. One event per person and workout; the planner
 * sends it once a day per device.
 */
export async function dueWorkoutReminders(now: Date, householdIds: number[]): Promise<WorkoutReminderEvent[]> {
  if (householdIds.length === 0) return [];
  let settings: Array<typeof workoutReminderSettingsTable.$inferSelect>;
  try {
    settings = await db.select().from(workoutReminderSettingsTable).where(and(
      inArray(workoutReminderSettingsTable.householdId, householdIds),
      eq(workoutReminderSettingsTable.enabled, true),
    ));
  } catch (err) {
    if (needsMigration(err)) return [];
    throw err;
  }
  if (settings.length === 0) return [];
  const zones = await workoutTimezones([...new Set(settings.map(setting => setting.householdId))]);
  const due = settings.flatMap(setting => {
    const clock = localDate(now, zones.get(setting.householdId) ?? "UTC");
    return reminderDue(clock.time, setting.remindAt) ? [{ ...setting, today: clock.date }] : [];
  });
  if (due.length === 0) return [];
  const rows = await db.select({
    workoutId: workoutsTable.id,
    title: workoutsTable.title,
    scheduledDate: workoutsTable.scheduledDate,
    memberId: workoutParticipantsTable.memberId,
    householdId: familyMembersTable.householdId,
  }).from(workoutsTable)
    .innerJoin(workoutParticipantsTable, eq(workoutParticipantsTable.workoutId, workoutsTable.id))
    .innerJoin(familyMembersTable, eq(familyMembersTable.id, workoutParticipantsTable.memberId))
    .where(and(
      eq(workoutsTable.sessionStatus, "scheduled"),
      inArray(workoutParticipantsTable.memberId, due.map(setting => setting.memberId)),
      inArray(workoutsTable.scheduledDate, [...new Set(due.map(setting => setting.today))]),
    ));
  const events: WorkoutReminderEvent[] = [];
  for (const row of rows) {
    const setting = due.find(value => value.memberId === row.memberId && value.householdId === row.householdId);
    if (!setting || row.scheduledDate !== setting.today) continue;
    events.push({
      householdId: row.householdId,
      memberId: row.memberId,
      workoutId: row.workoutId,
      localDate: setting.today,
      title: "Mark your workout",
      body: reminderBody(row.title),
    });
  }
  return events;
}
