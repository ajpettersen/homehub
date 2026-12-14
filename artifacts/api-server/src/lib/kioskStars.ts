/**
 * "Give stars" at the wall screen: a parent types the screen's exit PIN and
 * gives a kid a few chore points ("stars" on the screen) on the spot.
 *
 * The screen has no sign-in, so every give carries the PIN and is checked in
 * the same request (lib/kioskExitPin.ts, sharing its miss counter and 15
 * minute lock with Exit). Nothing reusable is handed out. Beyond the PIN:
 * - give only, 1 to STARS_MAX at once, to a child of the screen's household;
 * - a reason from a fixed list, or none (no free text on the wall screen);
 * - at most STARS_PER_DAY from the screen per household in any 24 hours,
 *   counted from the ledger under a per-household lock, so a restart or
 *   two taps at once can't go over;
 * - a per-household and server-wide request rate.
 *
 * Gifts are ordinary 'adjustment' rows made by "wall-screen", so they show in
 * the app's history, and a parent can take each one back there once
 * (takeBackChorePoints).
 */
import { and, eq, gt, sql } from "drizzle-orm";
import { db, pointTransactionsTable } from "@workspace/db";
import { WALL_SCREEN_BY, adjustPoints, type Executor } from "./chorePoints";
import { checkExitPin } from "./kioskExitPin";
import { SlidingWindowLimiter, takeVoiceSlot, type LimitRule } from "./voiceLimits";

export const STARS_MAX = 20;
export const STARS_PER_DAY = 50;
const DAY_MS = 24 * 60 * 60 * 1000;

/** What a reason chip says; also what the history and Activity show. */
export const STAR_REASONS = ["Helping out", "Good listening", "Extra chore", "Being kind", "Great effort"] as const;
export type StarReason = typeof STAR_REASONS[number];

/** The description every screen gift starts with; the app's take-back finds them by `createdBy`. */
export function starsDescription(reason: StarReason | null): string {
  return reason ? `At the wall screen · ${reason}` : "At the wall screen";
}

export const GIVE_STARS_LIMITS: LimitRule[] = [
  { limiter: new SlidingWindowLimiter(8, 60_000), perHousehold: true },
  { limiter: new SlidingWindowLimiter(60, DAY_MS), perHousehold: true },
  { limiter: new SlidingWindowLimiter(400, DAY_MS), perHousehold: false },
];

export type GiveStarsInput = { memberId: unknown; stars: unknown; reason: unknown; pin: unknown };
export type GiveStarsResult =
  | { ok: true; memberId: number; stars: number; reason: StarReason | null; leftToday: number }
  | { ok: false; status: number; error: string };

export function parseGiveStars(input: GiveStarsInput):
  { ok: true; memberId: number; stars: number; reason: StarReason | null } | { ok: false; error: string } {
  const memberId = Number(input.memberId);
  const stars = Number(input.stars);
  if (!Number.isInteger(memberId) || memberId <= 0) return { ok: false, error: "Pick a kid." };
  if (!Number.isInteger(stars) || stars < 1 || stars > STARS_MAX) return { ok: false, error: `Give 1 to ${STARS_MAX} stars at a time.` };
  if (input.reason !== null && input.reason !== undefined && !STAR_REASONS.includes(input.reason as StarReason)) {
    return { ok: false, error: "Pick a reason from the list." };
  }
  return { ok: true, memberId, stars, reason: (input.reason ?? null) as StarReason | null };
}

/** Stars the screen gave this household in the last 24 hours. */
async function givenToday(ex: Pick<typeof db, "select">, householdId: number, now: Date): Promise<number> {
  const [row] = await ex.select({ total: sql<string>`coalesce(sum(${pointTransactionsTable.points}), 0)` })
    .from(pointTransactionsTable)
    .where(and(
      eq(pointTransactionsTable.householdId, householdId),
      eq(pointTransactionsTable.type, "adjustment"),
      eq(pointTransactionsTable.createdBy, WALL_SCREEN_BY),
      gt(pointTransactionsTable.points, 0),
      gt(pointTransactionsTable.createdAt, new Date(now.getTime() - DAY_MS)),
    ));
  return Number(row?.total ?? 0);
}

export async function giveStars(
  householdId: number,
  input: GiveStarsInput,
  options: { limits?: LimitRule[]; checkPin?: typeof checkExitPin; now?: () => Date; ex?: Executor } = {},
): Promise<GiveStarsResult> {
  const parsed = parseGiveStars(input);
  if (!parsed.ok) return { ok: false, status: 400, error: parsed.error };
  if (!takeVoiceSlot(options.limits ?? GIVE_STARS_LIMITS, householdId)) {
    return { ok: false, status: 429, error: "That's a lot of stars at once. Try again in a minute." };
  }

  const pin = await (options.checkPin ?? checkExitPin)(householdId, input.pin);
  if (pin === "not_set") return { ok: false, status: 404, error: "A parent needs to set an exit PIN first, in HomeHub Settings → Wall screen." };
  if (pin === "locked") return { ok: false, status: 429, error: "Too many wrong PINs. Try again in 15 minutes." };
  if (pin !== "ok") return { ok: false, status: 401, error: "That PIN isn't right." };

  const now = (options.now ?? (() => new Date()))();
  return (options.ex ?? db).transaction(async tx => {
    // One give at a time per household, so the daily total can't be passed by two at once.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('kiosk-give-stars'), ${householdId})`);
    const given = await givenToday(tx, householdId, now);
    const left = STARS_PER_DAY - given;
    if (parsed.stars > left) {
      return {
        ok: false as const, status: 409,
        error: left > 0
          ? `The wall screen can give ${left} more ${left === 1 ? "star" : "stars"} today. Give more in the HomeHub app.`
          : "That's all the stars the wall screen can give today. Give more in the HomeHub app.",
      };
    }
    const result = await adjustPoints(tx, {
      householdId, memberId: parsed.memberId, points: parsed.stars,
      note: starsDescription(parsed.reason), createdBy: WALL_SCREEN_BY,
    });
    if (result.kind === "missing") return { ok: false as const, status: 404, error: "That kid isn't in this household." };
    return { ok: true as const, memberId: parsed.memberId, stars: parsed.stars, reason: parsed.reason, leftToday: left - parsed.stars };
  });
}
