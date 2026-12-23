/**
 * Marking a maintenance task done: one-time tasks finish, recurring ones move
 * their next due date to the completion day plus their interval. Shared by
 * the app's complete route (routes/maintenance.ts), the wall screen's Done
 * (routes/kioskMaintenance.ts) and a parent approving a kids' job
 * (lib/maintenanceKidJobs.ts), so they can't drift apart. Supply counts are
 * the app route's own business, never this.
 *
 * Kept free of the logger so tests can bundle it.
 */
import { and, eq, inArray } from "drizzle-orm";
import { db, maintenanceTasksTable } from "@workspace/db";
import { addMaintenanceDays } from "./maintenanceDates";

type Db = typeof db;
type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];
export type MaintenanceExecutor = Db | Tx;

/** The fields a completion changes, before or after it. */
export interface CompletionFields {
  lastCompletedAt: Date | null;
  lastCompletedBy: string | null;
  nextDueDate: string;
  isCompleted: boolean;
}

export type MaintenanceTaskRow = typeof maintenanceTasksTable.$inferSelect;

/** Noon UTC stands for the calendar day, so nothing parses a date-only value in the server's own zone. */
export function completedAtFor(completionDate: string): Date {
  return new Date(`${completionDate}T12:00:00Z`);
}

/** What completing `task` on `completionDate` sets (pure). */
export function completionChanges(task: Pick<MaintenanceTaskRow, "scheduleType" | "frequencyDays" | "nextDueDate" | "isCompleted">, completionDate: string, completedBy: string | null): CompletionFields {
  const lastCompletedAt = completedAtFor(completionDate);
  if (task.scheduleType === "one-time") {
    return { lastCompletedAt, lastCompletedBy: completedBy, nextDueDate: task.nextDueDate, isCompleted: true };
  }
  return { lastCompletedAt, lastCompletedBy: completedBy, nextDueDate: addMaintenanceDays(completionDate, task.frequencyDays!), isCompleted: task.isCompleted };
}

/**
 * Completes one task in the given properties. Returns the row before and the
 * fields after, or null when it isn't there. Run inside a transaction when the
 * caller needs the before/after to be exact (the wall's Undo).
 */
export async function completeMaintenanceTask(
  ex: MaintenanceExecutor,
  args: { taskId: number; propertyIds: number[]; completionDate: string; completedBy: string | null },
): Promise<{ before: MaintenanceTaskRow; after: CompletionFields } | null> {
  if (!args.propertyIds.length) return null;
  const [before] = await ex.select().from(maintenanceTasksTable).where(and(
    eq(maintenanceTasksTable.id, args.taskId),
    inArray(maintenanceTasksTable.propertyId, args.propertyIds),
  )).limit(1).for("update");
  if (!before) return null;
  const after = completionChanges(before, args.completionDate, args.completedBy);
  await ex.update(maintenanceTasksTable).set(after).where(and(
    eq(maintenanceTasksTable.id, args.taskId),
    inArray(maintenanceTasksTable.propertyId, args.propertyIds),
  ));
  return { before, after };
}
