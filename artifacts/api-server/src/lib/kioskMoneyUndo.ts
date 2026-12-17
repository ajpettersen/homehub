/**
 * Undo for a split a kid just made at the wall screen (owner, 2026-12-17),
 * shaped like the chore Undo (lib/kioskChoreUndo.ts): only a split this same
 * screen made through POST /api/kiosk/money/:memberId/split, remembered here
 * in memory, keyed by household, screen and split (a deploy or another
 * screen forgets it), within SPLIT_UNDO_MS by the server's clock, once.
 * Whether the money is still there to take back is undoScreenSplit's check
 * (lib/walletBuckets.ts), and the database's.
 *
 * Kept free of the logger so tests can bundle it.
 */
import { SPLIT_UNDO_MS } from "./walletBuckets";

const MAX_REMEMBERED = 500;
const remembered = new Map<string, number>();

function keyFor(householdId: number, screenId: string | null, splitId: number): string {
  return `${householdId}:${screenId ?? "legacy"}:${splitId}`;
}

function prune(now: number): void {
  for (const [key, at] of remembered) if (now - at > SPLIT_UNDO_MS) remembered.delete(key);
  while (remembered.size > MAX_REMEMBERED) remembered.delete(remembered.keys().next().value as string);
}

export function rememberScreenSplit(householdId: number, screenId: string | null, splitId: number, now = Date.now()): void {
  prune(now);
  remembered.set(keyFor(householdId, screenId, splitId), now);
}

/**
 * True once, if this screen made the split within the window: the split is
 * forgotten right away, so two quick taps can't both undo it.
 */
export function takeScreenSplit(householdId: number, screenId: string | null, splitId: number, now = Date.now()): boolean {
  prune(now);
  const key = keyFor(householdId, screenId, splitId);
  const at = remembered.get(key);
  if (at === undefined || now - at > SPLIT_UNDO_MS || now < at - 1_000) return false;
  remembered.delete(key);
  return true;
}

/** For tests. */
export function resetScreenSplits(): void {
  remembered.clear();
}
