/**
 * Undo for a chore a kid just checked off at the wall screen (family survey,
 * 2026-12-15: a sibling's Done tapped by mistake needed a parent in the app).
 *
 * Deliberately narrow, since the wall screen has no sign-in:
 * - only a completion this same screen made through
 *   POST /api/kiosk/chores/:id/complete (remembered here, in memory, keyed by
 *   household, screen and chore; a deploy or another screen forgets it);
 * - only within UNDO_WINDOW_MS of that completion, by the server's clock;
 * - only while it is still that chore's most recent completion (same
 *   completed_at, to the millisecond);
 * - never a paid chore (those wait for a parent anyway);
 * - once: the chore reopens, and the points go back through the ledger's own
 *   reversal (a 'chore_undo' row, unique per row it reverses).
 *
 * Kept free of the logger so tests can bundle it.
 */
import { and, eq, inArray } from "drizzle-orm";
import { choresTable, pointTransactionsTable } from "@workspace/db";
import { WALL_SCREEN_BY, occurrenceKeyFor, takeBackChorePoints, type Executor } from "./chorePoints";

/** How long after Done the screen may undo it (its button shows for 10 s; the rest is slack for a slow network). */
export const UNDO_WINDOW_MS = 15_000;
/** Most completions remembered at once, server-wide (each lives 15 s). */
const MAX_REMEMBERED = 500;

const remembered = new Map<string, { completedAtMs: number }>();

function keyFor(householdId: number, screenId: string | null, choreId: number): string {
  return `${householdId}:${screenId ?? "legacy"}:${choreId}`;
}

function prune(now: number): void {
  for (const [key, entry] of remembered) if (now - entry.completedAtMs > UNDO_WINDOW_MS) remembered.delete(key);
  // A burst can't grow it without bound: the oldest go first (insertion order).
  while (remembered.size > MAX_REMEMBERED) remembered.delete(remembered.keys().next().value as string);
}

/** Called after this screen checked a plain (unpaid) chore off. */
export function rememberScreenCompletion(householdId: number, screenId: string | null, choreId: number, completedAt: Date, now = Date.now()): void {
  prune(now);
  remembered.set(keyFor(householdId, screenId, choreId), { completedAtMs: completedAt.getTime() });
}

/** The completion this screen may still undo, or null (none, someone else's, or too late). */
export function screenCompletionFor(householdId: number, screenId: string | null, choreId: number, now = Date.now()): Date | null {
  prune(now);
  const entry = remembered.get(keyFor(householdId, screenId, choreId));
  if (!entry || now - entry.completedAtMs > UNDO_WINDOW_MS || now < entry.completedAtMs - 1_000) return null;
  return new Date(entry.completedAtMs);
}

export function forgetScreenCompletion(householdId: number, screenId: string | null, choreId: number): void {
  remembered.delete(keyFor(householdId, screenId, choreId));
}

/** For tests. */
export function resetScreenCompletions(): void {
  remembered.clear();
}

export type UndoResult =
  | { kind: "ok"; points: number; title: string; assigneeId: number | null }
  | { kind: "missing" }
  | { kind: "changed" };

/**
 * Reopens the chore and takes its points back, if `completedAt` is still its
 * current completion and it isn't paid. The caller has already checked that
 * this screen made that completion moments ago (screenCompletionFor).
 */
export async function undoScreenChoreCompletion(
  ex: Executor,
  args: { householdId: number; propertyIds: number[]; choreId: number; completedAt: Date },
): Promise<UndoResult> {
  if (!args.propertyIds.length) return { kind: "missing" };
  return ex.transaction(async tx => {
    const [chore] = await tx.select().from(choresTable).where(and(
      eq(choresTable.id, args.choreId),
      inArray(choresTable.propertyId, args.propertyIds),
    )).limit(1).for("update");
    if (!chore) return { kind: "missing" } as const;
    if (
      chore.rewardCents !== 0 ||
      chore.status !== "approved" ||
      !chore.completedAt ||
      chore.completedAt.getTime() !== args.completedAt.getTime()
    ) return { kind: "changed" } as const;

    const [credit] = await tx.select({ id: pointTransactionsTable.id }).from(pointTransactionsTable).where(and(
      eq(pointTransactionsTable.householdId, args.householdId),
      eq(pointTransactionsTable.choreId, chore.id),
      eq(pointTransactionsTable.type, "chore"),
      eq(pointTransactionsTable.occurrenceKey, occurrenceKeyFor(chore.completedAt)),
    )).limit(1);
    if (credit) {
      // The ledger's own reversal: one 'chore_undo' row, and it reopens the chore.
      const taken = await takeBackChorePoints(tx, { householdId: args.householdId, transactionId: credit.id, createdBy: WALL_SCREEN_BY });
      if (taken.kind !== "ok" || !taken.reopened) throw new UndoRaced();
      return { kind: "ok", points: taken.points, title: chore.title, assigneeId: chore.assigneeId ?? null } as const;
    }
    // Worth no points (or not a kid's): just reopen it.
    await tx.update(choresTable).set({ status: "open", completedAt: null, completedBy: null, completionNote: null })
      .where(eq(choresTable.id, chore.id));
    return { kind: "ok", points: 0, title: chore.title, assigneeId: chore.assigneeId ?? null } as const;
  }).catch(err => {
    if (err instanceof UndoRaced) return { kind: "changed" } as const;
    throw err;
  });
}

class UndoRaced extends Error {}
