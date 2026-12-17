import { checkExitPin } from "./kioskExitPin";
import { checkSpendMove, moveFromSpend, wallMoveRule, type MoveFromSpendResult, type SpendMove } from "./walletBuckets";
import type { Executor } from "./chorePoints";

// A move out of Spend at the wall screen, under the parent's rule
// (wallMoveRule in lib/walletBuckets.ts):
// - none: no limit (the default);
// - cap:  at most limitCents a kid per local day at the wall (checked inside
//         the move's transaction, with the kid's row locked);
// - pin:  a move above limitCents needs the wall screen's exit PIN, sent
//         with the move and checked in this request (lib/kioskExitPin.ts:
//         the same misses and 15-minute lock as leaving and Give stars).
//         With no exit PIN set, a move above the amount is refused (Settings
//         won't save "pin" without one; this covers a PIN removed later).
// The app's move (routes/walletBuckets.ts) never comes through here.

export type WallMoveResult =
  | MoveFromSpendResult
  | { kind: "needs_pin" }
  | { kind: "pin_not_set" }
  | { kind: "pin_locked" }
  | { kind: "pin_wrong" };

export async function moveAtWall(
  ex: Executor,
  args: {
    householdId: number; memberId: number; move: Partial<Record<keyof SpendMove, unknown>>;
    timeZone: string; pin?: unknown; now?: Date;
  },
  options: { checkPin?: typeof checkExitPin } = {},
): Promise<WallMoveResult> {
  const rule = await wallMoveRule(ex, args.householdId);
  if (rule.rule === "pin") {
    // The amount asked for, before the balance is known: a bad amount is
    // refused by moveFromSpend below with its own words.
    const asked = checkSpendMove(args.move, Number.MAX_SAFE_INTEGER);
    if (asked.ok && asked.total > rule.limitCents) {
      if (args.pin === undefined || args.pin === null || args.pin === "") return { kind: "needs_pin" };
      const pin = await (options.checkPin ?? checkExitPin)(args.householdId, args.pin);
      if (pin === "not_set") return { kind: "pin_not_set" };
      if (pin === "locked") return { kind: "pin_locked" };
      if (pin !== "ok") return { kind: "pin_wrong" };
    }
  }
  return moveFromSpend(ex, {
    householdId: args.householdId,
    memberId: args.memberId,
    move: args.move,
    createdBy: "wall-screen",
    source: "screen",
    now: args.now,
    dailyCap: rule.rule === "cap" ? { cents: rule.limitCents, timeZone: args.timeZone } : undefined,
  });
}
