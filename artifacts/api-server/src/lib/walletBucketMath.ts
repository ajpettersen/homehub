/**
 * The pure rules behind Spend, Invest and Give (lib/walletBuckets.ts does the
 * database side). Amounts are whole cents.
 *
 * - To split is whatever of the wallet isn't in a bucket.
 * - Invest is lots: each deposit earns `ratePct` of its amount at that moment
 *   (interest already paid included) at every 30-day mark from its deposit,
 *   rounded down to the cent, and can leave Invest only after it unlocks.
 * - Give gets the parents' match on money a kid puts in; the match itself is
 *   never matched again.
 */

export const INTEREST_PERIOD_DAYS = 30;
const DAY_MS = 24 * 60 * 60 * 1000;
/** Most marks one job run catches up for a lot (about two years). */
export const MAX_MARKS_PER_RUN = 24;
/** Biggest amount one split, move, ask or donation can be: $100,000. */
export const BUCKET_AMOUNT_MAX = 10_000_000;

export type Bucket = "spend" | "invest" | "give";

export interface BucketSettings {
  investRatePct: number;
  investLockDays: number;
  giveMatchPct: number;
  /** Every N stars a kid can spend become money; null = never automatically. */
  starsEvery: number | null;
}

export const BUCKET_DEFAULTS: BucketSettings = { investRatePct: 10, investLockDays: 30, giveMatchPct: 100, starsEvery: null };

export const SETTING_LIMITS = {
  investRatePct: [0, 50],
  investLockDays: [1, 365],
  giveMatchPct: [0, 300],
  starsEvery: [1, 100_000],
} as const;

/** When mark `k` (1, 2, …) of a lot deposited at `depositedAt` falls. */
export function markAt(depositedAt: Date, k: number): Date {
  return new Date(depositedAt.getTime() + k * INTEREST_PERIOD_DAYS * DAY_MS);
}

/** Marks due by `now` (0 before the first). */
export function marksDue(depositedAt: Date, now: Date): number {
  const elapsed = now.getTime() - depositedAt.getTime();
  return elapsed < 0 ? 0 : Math.floor(elapsed / (INTEREST_PERIOD_DAYS * DAY_MS));
}

/** Interest on `amountCents` at `ratePct`, rounded down to the cent. Never negative. */
export function interestFor(amountCents: number, ratePct: number): number {
  if (amountCents <= 0 || ratePct <= 0) return 0;
  return Math.floor((amountCents * ratePct) / 100);
}

/** The parents' match on `cents` put into Give, rounded down to the cent. */
export function matchFor(cents: number, matchPct: number): number {
  if (cents <= 0 || matchPct <= 0) return 0;
  return Math.floor((cents * matchPct) / 100);
}

/** What a lot grows to after `marks` marks with nothing taken out (for showing "about $X in 30 days"). */
export function compound(amountCents: number, ratePct: number, marks: number): number {
  let amount = amountCents;
  for (let i = 0; i < marks; i += 1) amount += interestFor(amount, ratePct);
  return amount;
}

export interface SplitInput { spend: number; invest: number; give: number }

/** Checks a split of To split money: whole, non-negative cents, something to split, and no more than there is. */
export function checkSplit(input: Partial<Record<keyof SplitInput, unknown>>, toSplit: number):
  { ok: true; split: SplitInput; total: number } | { ok: false; error: string } {
  const read = (value: unknown) => (value === undefined || value === null || value === "" ? 0 : Number(value));
  const split = { spend: read(input.spend), invest: read(input.invest), give: read(input.give) };
  for (const value of Object.values(split)) {
    if (!Number.isInteger(value) || value < 0 || value > BUCKET_AMOUNT_MAX) {
      return { ok: false, error: "Amounts must be whole cents, zero or more." };
    }
  }
  const total = split.spend + split.invest + split.give;
  if (total <= 0) return { ok: false, error: "Put some money in a bucket first." };
  if (total > toSplit) return { ok: false, error: `There's only $${(Math.max(0, toSplit) / 100).toFixed(2)} to split.` };
  return { ok: true, split, total };
}

/** A positive amount in cents from a request body, or null. */
export function parseCents(value: unknown): number | null {
  const n = Number(value);
  if (value === null || value === "" || typeof value === "boolean" || !Number.isInteger(n) || n <= 0 || n > BUCKET_AMOUNT_MAX) return null;
  return n;
}

export interface LotNow { id: number; amountCents: number; depositedAt: Date; unlocksAt: Date }

/** Unlocked money now, and the next lot still locked (when it unlocks and how much is in it). */
export function investView(lots: LotNow[], now: Date) {
  let invested = 0;
  let unlocked = 0;
  let nextUnlock: { at: Date; cents: number } | null = null;
  let nextInterestAt: Date | null = null;
  for (const lot of lots) {
    if (lot.amountCents <= 0) continue;
    invested += lot.amountCents;
    if (lot.unlocksAt.getTime() <= now.getTime()) unlocked += lot.amountCents;
    else if (!nextUnlock || lot.unlocksAt < nextUnlock.at) nextUnlock = { at: lot.unlocksAt, cents: lot.amountCents };
    else if (lot.unlocksAt.getTime() === nextUnlock.at.getTime()) nextUnlock.cents += lot.amountCents;
    const next = markAt(lot.depositedAt, marksDue(lot.depositedAt, now) + 1);
    if (!nextInterestAt || next < nextInterestAt) nextInterestAt = next;
  }
  return { invested, unlocked, nextUnlock, nextInterestAt };
}

/**
 * Takes `cents` out of unlocked lots, oldest first. Returns each lot's part,
 * or null when the unlocked lots don't cover it.
 */
export function takeFromLots(lots: LotNow[], cents: number, now: Date): Array<{ lotId: number; cents: number }> | null {
  const open = lots
    .filter(lot => lot.amountCents > 0 && lot.unlocksAt.getTime() <= now.getTime())
    .sort((a, b) => a.depositedAt.getTime() - b.depositedAt.getTime() || a.id - b.id);
  const parts: Array<{ lotId: number; cents: number }> = [];
  let left = cents;
  for (const lot of open) {
    if (left <= 0) break;
    const take = Math.min(lot.amountCents, left);
    parts.push({ lotId: lot.id, cents: take });
    left -= take;
  }
  return left > 0 ? null : parts;
}

/** Stars to turn into money now: whole steps of `every` out of what isn't held by waiting asks. */
export function starsToConvert(available: number, every: number | null): number {
  if (!every || every <= 0 || available < every) return 0;
  return Math.floor(available / every) * every;
}

/** Checks the settings body. Fields left out keep `current`. */
export function checkSettings(body: Record<string, unknown>, current: BucketSettings):
  { ok: true; settings: BucketSettings } | { ok: false; error: string } {
  const next: BucketSettings = { ...current };
  const whole = (key: keyof typeof SETTING_LIMITS, label: string): string | null => {
    if (!(key in body)) return null;
    const raw = body[key];
    if (key === "starsEvery" && (raw === null || raw === "" || raw === 0)) {
      next.starsEvery = null;
      return null;
    }
    const n = Number(raw);
    const [min, max] = SETTING_LIMITS[key];
    if (raw === null || raw === "" || typeof raw === "boolean" || !Number.isInteger(n) || n < min || n > max) {
      return `${label} must be a whole number from ${min} to ${max}.`;
    }
    (next as unknown as Record<string, number>)[key] = n;
    return null;
  };
  const error = whole("investRatePct", "Interest")
    ?? whole("investLockDays", "Days locked")
    ?? whole("giveMatchPct", "The Give match")
    ?? whole("starsEvery", "Stars per payout");
  return error ? { ok: false, error } : { ok: true, settings: next };
}

/** "Spend $5 · Invest $5" for an activity row. */
export function splitTarget(split: Partial<SplitInput>): string {
  const money = (cents: number) => `$${(cents / 100).toFixed(cents % 100 === 0 ? 0 : 2)}`;
  return [
    (split.spend ?? 0) > 0 ? `Spend ${money(split.spend ?? 0)}` : null,
    (split.invest ?? 0) > 0 ? `Invest ${money(split.invest ?? 0)}` : null,
    (split.give ?? 0) > 0 ? `Give ${money(split.give ?? 0)}` : null,
  ].filter(Boolean).join(" · ");
}
