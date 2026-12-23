import { checkExitPin } from "./kioskExitPin";
import {
  moveFromSpend, moveInvestToGive, wallMoveRule,
  type InvestToGiveResult, type MoveFromSpendResult, type SpendMove, type WallMoveRule, type WallRefusal,
} from "./walletBuckets";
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
// Opened Invest money moved into Give at the wall (migration 0146) counts
// toward the same limit: Give money is matched, like a move from Spend.
// The app's moves (routes/walletBuckets.ts) never come through here.

export type WallMoveResult = MoveFromSpendResult;

/** The wall's limit for one move: none, or the cap and what happens over it (a refusal, or null after the right PIN). */
function wallLimitFor(rule: WallMoveRule, householdId: number, pinGiven: unknown, checkPin: typeof checkExitPin) {
  if (rule.rule === "none") return undefined;
  const whenOver = async (): Promise<WallRefusal | null> => {
    if (rule.rule === "cap") return { kind: "over_cap" };
    if (pinGiven === undefined || pinGiven === null || pinGiven === "") return { kind: "needs_pin" };
    const pin = await checkPin(householdId, pinGiven);
    if (pin === "not_set") return { kind: "pin_not_set" };
    if (pin === "locked") return { kind: "pin_locked" };
    if (pin !== "ok") return { kind: "pin_wrong" };
    return null;
  };
  return { cents: rule.limitCents, whenOver };
}

export async function moveAtWall(
  ex: Executor,
  args: { householdId: number; memberId: number; move: Partial<Record<keyof SpendMove, unknown>>; pin?: unknown; now?: Date },
  options: { checkPin?: typeof checkExitPin } = {},
): Promise<WallMoveResult> {
  const rule = await wallMoveRule(ex, args.householdId);
  return moveFromSpend(ex, {
    householdId: args.householdId,
    memberId: args.memberId,
    move: args.move,
    createdBy: "wall-screen",
    source: "screen",
    now: args.now,
    wallLimit: wallLimitFor(rule, args.householdId, args.pin, options.checkPin ?? checkExitPin),
  });
}

/** Opened Invest money into Give at the wall: tax-free, matched once its Undo has passed, under the same limit. */
export async function investToGiveAtWall(
  ex: Executor,
  args: { householdId: number; memberId: number; cents: unknown; pin?: unknown; now?: Date },
  options: { checkPin?: typeof checkExitPin } = {},
): Promise<InvestToGiveResult> {
  const rule = await wallMoveRule(ex, args.householdId);
  return moveInvestToGive(ex, {
    householdId: args.householdId,
    memberId: args.memberId,
    cents: args.cents,
    createdBy: "wall-screen",
    source: "screen",
    now: args.now,
    wallLimit: wallLimitFor(rule, args.householdId, args.pin, options.checkPin ?? checkExitPin),
  });
}
