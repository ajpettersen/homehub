import { checkExitPin } from "./kioskExitPin";
import { moveFromSpend, wallMoveRule, type MoveFromSpendResult, type SpendMove, type WallRefusal } from "./walletBuckets";
import type { Executor } from "./chorePoints";

// A move out of Spend at the wall screen, under the parent's rule
// (wallMoveRule in lib/walletBuckets.ts):
// - none: no limit (the default);
// - cap:  at most limitCents a kid in any 24 hours at the wall;
// - pin:  once a kid's wall moves in 24 hours, this one included, pass
//         limitCents, the wall screen's exit PIN, sent with the move and
//         checked in this request (lib/kioskExitPin.ts: the same misses and
//         15-minute lock as leaving and Give stars).
// Both count inside the move's transaction, with the kid's row locked, so
// several small moves at once can't slip under the limit. With no exit PIN
// set, a move over the amount is refused (Settings won't save "pin" without
// one; this covers a PIN removed later).
// The app's move (routes/walletBuckets.ts) never comes through here.

export type WallMoveResult = MoveFromSpendResult;

export async function moveAtWall(
  ex: Executor,
  args: { householdId: number; memberId: number; move: Partial<Record<keyof SpendMove, unknown>>; pin?: unknown; now?: Date },
  options: { checkPin?: typeof checkExitPin } = {},
): Promise<WallMoveResult> {
  const rule = await wallMoveRule(ex, args.householdId);
  const whenOver = async (): Promise<WallRefusal | null> => {
    if (rule.rule === "cap") return { kind: "over_cap" };
    if (args.pin === undefined || args.pin === null || args.pin === "") return { kind: "needs_pin" };
    const pin = await (options.checkPin ?? checkExitPin)(args.householdId, args.pin);
    if (pin === "not_set") return { kind: "pin_not_set" };
    if (pin === "locked") return { kind: "pin_locked" };
    if (pin !== "ok") return { kind: "pin_wrong" };
    return null;
  };
  return moveFromSpend(ex, {
    householdId: args.householdId,
    memberId: args.memberId,
    move: args.move,
    createdBy: "wall-screen",
    source: "screen",
    now: args.now,
    wallLimit: rule.rule === "none" ? undefined : { cents: rule.limitCents, whenOver },
  });
}
