/**
 * Undo for a maintenance task marked done at the wall screen's Maintenance
 * tab (the owner, 2026-12-23), the same narrow shape as a chore's
 * (lib/kioskChoreUndo.ts), since the wall screen has no sign-in:
 * - only a completion this same screen made through
 *   POST /api/kiosk/maintenance/:id/done (remembered here, in memory, keyed by
 *   household, screen and task; a deploy or another screen forgets it);
 * - only within UNDO_WINDOW_MS of it, by the server's clock;
 * - only while the task still shows exactly what that completion set (last
 *   done, by whom, next due date, finished): anything changed since, in the
 *   app or by another Done, wins;
 * - once: the task gets back what it had before.
 *
 * Kept free of the logger so tests can bundle it.
 */
import { and, eq, inArray } from "drizzle-orm";
import { maintenanceTasksTable } from "@workspace/db";
import type { CompletionFields, MaintenanceExecutor } from "./maintenanceComplete";

/** How long after Done the screen may undo it (its button shows for 10 s; the rest is slack for a slow network). */
export const MAINTENANCE_UNDO_WINDOW_MS = 15_000;
/** Most completions remembered at once, server-wide (each lives 15 s). */
const MAX_REMEMBERED = 500;

interface Remembered { at: number; before: CompletionFields; after: CompletionFields }
const remembered = new Map<string, Remembered>();

function keyFor(householdId: number, screenId: string | null, taskId: number): string {
  return `${householdId}:${screenId ?? "legacy"}:${taskId}`;
}

function prune(now: number): void {
  for (const [key, entry] of remembered) if (now - entry.at > MAINTENANCE_UNDO_WINDOW_MS) remembered.delete(key);
  while (remembered.size > MAX_REMEMBERED) remembered.delete(remembered.keys().next().value as string);
}

/** Called after this screen marked a task done. */
export function rememberWallMaintenanceDone(householdId: number, screenId: string | null, taskId: number, before: CompletionFields, after: CompletionFields, now = Date.now()): void {
  prune(now);
  remembered.delete(keyFor(householdId, screenId, taskId));
  remembered.set(keyFor(householdId, screenId, taskId), { at: now, before, after });
}

/**
 * Takes this screen's completion of a task, if it may still be undone: it's
 * forgotten at once, so two quick taps can't both undo it.
 */
export function takeWallMaintenanceDone(householdId: number, screenId: string | null, taskId: number, now = Date.now()): { before: CompletionFields; after: CompletionFields } | null {
  prune(now);
  const key = keyFor(householdId, screenId, taskId);
  const entry = remembered.get(key);
  remembered.delete(key);
  if (!entry || now - entry.at > MAINTENANCE_UNDO_WINDOW_MS || now < entry.at - 1_000) return null;
  return { before: entry.before, after: entry.after };
}

/** For tests. */
export function resetWallMaintenanceDone(): void {
  remembered.clear();
}

const sameTime = (a: Date | null, b: Date | null) => (a?.getTime() ?? null) === (b?.getTime() ?? null);

/** Whether a task row still shows exactly what a completion set. */
export function stillAsCompleted(row: CompletionFields, after: CompletionFields): boolean {
  return sameTime(row.lastCompletedAt, after.lastCompletedAt)
    && row.lastCompletedBy === after.lastCompletedBy
    && row.nextDueDate === after.nextDueDate
    && row.isCompleted === after.isCompleted;
}

/** Puts back what the task had before, if it still shows the completion. Returns its title, or null when it changed. */
export async function undoWallMaintenanceDone(
  ex: MaintenanceExecutor,
  args: { taskId: number; propertyIds: number[]; before: CompletionFields; after: CompletionFields },
): Promise<{ title: string; propertyId: number } | null> {
  if (!args.propertyIds.length) return null;
  return ex.transaction(async tx => {
    const [row] = await tx.select().from(maintenanceTasksTable).where(and(
      eq(maintenanceTasksTable.id, args.taskId),
      inArray(maintenanceTasksTable.propertyId, args.propertyIds),
    )).limit(1).for("update");
    if (!row || !stillAsCompleted(row, args.after)) return null;
    await tx.update(maintenanceTasksTable).set({
      lastCompletedAt: args.before.lastCompletedAt,
      lastCompletedBy: args.before.lastCompletedBy,
      nextDueDate: args.before.nextDueDate,
      isCompleted: args.before.isCompleted,
    }).where(eq(maintenanceTasksTable.id, row.id));
    return { title: row.title, propertyId: row.propertyId };
  });
}
