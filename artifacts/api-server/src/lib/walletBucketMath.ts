/**
 * The pure rules behind Spend, Invest and Give (lib/walletBuckets.ts does the
 * database side). Amounts are whole cents.
 *
 * - To split is whatever of the wallet isn't in a bucket.
 * - Invest is lots: each deposit earns the household's daily rate (in
 *   hundredths of a percent, "bp": 75 = 0.75% a day) for every whole day it
 *   has been in, compounding: each day's interest earns interest after that.
 *   Interest stays in its lot, so it unlocks with it. Fractions of a cent are
 *   carried per lot (in millionths of a cent, `CARRY_UNITS`), never rounded
 *   away. A lot leaves Invest only after it unlocks.
 * - Before migration 0137 a lot earned a "% per 30 days" at every 30-day
 *   mark; marks already paid stay paid, and daily interest starts after the
 *   last of them (accrualStart).
 * - Give gets the parents' match on money a kid puts in; the match itself is
 *   never matched again.
 */

/** The old interest period (migration 0131): still how far back a lot's paid marks reach. */
export const INTEREST_PERIOD_DAYS = 30;
export const DAY_MS = 24 * 60 * 60 * 1000;
/** A lot's carried fraction of a cent is kept in these units: a million to the cent. */
export const CARRY_UNITS = 1_000_000;
/** Most days one job run catches up for a lot (a year); the next run does the rest. */
export const MAX_DAYS_PER_RUN = 366;
/** Biggest amount one split, move, ask or donation can be: $100,000. */
export const BUCKET_AMOUNT_MAX = 10_000_000;

export type Bucket = "spend" | "invest" | "give";

export interface BucketSettings {
  /** Invest interest a day, in hundredths of a percent: 75 = 0.75% a day. */
  investDailyBp: number;
  investLockDays: number;
  giveMatchPct: number;
  /** Every N stars a kid can spend become money; null = never automatically. */
  starsEvery: number | null;
}

/** 0.32% a day is the old default of 10% per 30 days, compounded daily (migration 0137's column default). */
export const BUCKET_DEFAULTS: BucketSettings = { investDailyBp: 32, investLockDays: 30, giveMatchPct: 100, starsEvery: null };

/** The daily rate a parent can pick: 0% to 2% a day, in steps of 0.01%. */
export const DAILY_BP_MAX = 200;

export const SETTING_LIMITS = {
  investLockDays: [1, 365],
  giveMatchPct: [0, 300],
  starsEvery: [1, 100_000],
} as const;

/** When mark `k` (1, 2, …) of a lot deposited at `depositedAt` fell (the old 30-day interest). */
export function markAt(depositedAt: Date, k: number): Date {
  return new Date(depositedAt.getTime() + k * INTEREST_PERIOD_DAYS * DAY_MS);
}

/**
 * When a lot's daily interest starts: its deposit, or for a lot from before
 * migration 0137 the switch-over (`interestFrom`), but never before the last
 * 30-day mark the old interest paid (an old server may pay one after the
 * switch). Nothing is paid twice.
 */
export function accrualStart(lot: { depositedAt: Date; interestFrom: Date | null; paidMarks: number }): Date {
  const from = lot.interestFrom ?? lot.depositedAt;
  const lastMark = markAt(lot.depositedAt, lot.paidMarks);
  return from.getTime() >= lastMark.getTime() ? from : lastMark;
}

/**
 * Interest is credited once a day, for every lot day that ended by the last
 * midnight (UTC): one wallet row per kid per day, however many lots.
 */
export function creditCutoff(now: Date): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
}

/**
 * One day's interest on a lot holding `cents` plus `carry`, at `bp`, in
 * carry units, never negative. Worked as two exact parts (whole cents, then
 * the carry), so it stays exact in a double even for a $1,000,000 lot.
 */
export function dayInterestUnits(cents: number, carry: number, bp: number): number {
  if (cents <= 0 || bp <= 0) return 0;
  return cents * bp * (CARRY_UNITS / 10_000) + Math.floor((carry * bp) / 10_000);
}

/** Something that changed what's in a lot (a deposit, an undo, a move to Spend), and when. */
export interface LotChange { cents: number; at: Date }

/**
 * A lot's interest for the days that ended by `until` and aren't paid yet
 * (day k ends at `start` + k days), compounding daily: each day earns on what
 * was in the lot at its end, interest already paid included, plus the carried
 * fraction. Whole cents come out in `cents`; the rest stays in `carry`.
 * A day the lot was empty (or held more than `ceiling`) earns nothing.
 */
export function accrueLot(input: {
  start: Date;
  accruedDays: number;
  carry: number;
  bp: number;
  /** Everything put in or taken out of the lot except interest. */
  changes: LotChange[];
  /** Interest already paid into the lot (all of it for earlier days). */
  interestCents: number;
  until: Date;
  maxDays?: number;
  ceiling?: number;
}): { days: number; carry: number; cents: number } {
  const maxDays = input.maxDays ?? MAX_DAYS_PER_RUN;
  const ceiling = input.ceiling ?? Number.POSITIVE_INFINITY;
  const changes = [...input.changes].sort((a, b) => a.at.getTime() - b.at.getTime());
  let days = input.accruedDays;
  let carry = input.carry;
  let cents = 0;
  let principal = 0;
  let next = 0;
  while (days - input.accruedDays < maxDays) {
    const end = input.start.getTime() + (days + 1) * DAY_MS;
    if (end > input.until.getTime()) break;
    while (next < changes.length && changes[next].at.getTime() <= end) principal += changes[next++].cents;
    const inLot = principal + input.interestCents + cents;
    if (inLot <= ceiling) {
      carry += dayInterestUnits(inLot, carry, input.bp);
      const whole = Math.floor(carry / CARRY_UNITS);
      carry -= whole * CARRY_UNITS;
      cents += whole;
    }
    days += 1;
  }
  return { days, carry, cents };
}

/** What `cents` grows to after `days` days at `bp` a day, fractions carried (for showing "about $X"). */
export function compoundDaily(cents: number, bp: number, days: number): number {
  return cents + accrueLot({
    start: new Date(0), accruedDays: 0, carry: 0, bp, changes: [{ cents, at: new Date(0) }],
    interestCents: 0, until: new Date(days * DAY_MS), maxDays: days,
  }).cents;
}

/** What `bp` a day comes to over 30 days, compounded, in percent (75 → about 25.1). */
export function thirtyDayPct(bp: number): number {
  return (Math.pow(1 + bp / 10_000, INTEREST_PERIOD_DAYS) - 1) * 100;
}

/** The daily rate (bp) whose 30 days of compounding make `pct30` (migration 0137's backfill: 25 → 75). */
export function dailyBpFor(pct30: number): number {
  return Math.round((Math.pow(1 + pct30 / 100, 1 / INTEREST_PERIOD_DAYS) - 1) * 10_000);
}

/** "0.75" for 75 bp: the daily rate as parents type it. */
export function dailyPct(bp: number): number {
  return bp / 100;
}

/** The parents' match on `cents` put into Give, rounded down to the cent. */
export function matchFor(cents: number, matchPct: number): number {
  if (cents <= 0 || matchPct <= 0) return 0;
  return Math.floor((cents * matchPct) / 100);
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

/** Most locked deposits listed for a kid (the app lists them; the wall screen needs the next). */
export const LOCKED_LISTED = 60;

/**
 * Unlocked money now, the next lot still locked (when it unlocks and how
 * much is in it), and every locked lot, soonest first.
 */
export function investView(lots: LotNow[], now: Date) {
  let invested = 0;
  let unlocked = 0;
  let nextUnlock: { at: Date; cents: number } | null = null;
  const locked: Array<{ at: Date; cents: number }> = [];
  for (const lot of lots) {
    if (lot.amountCents <= 0) continue;
    invested += lot.amountCents;
    if (lot.unlocksAt.getTime() <= now.getTime()) {
      unlocked += lot.amountCents;
      continue;
    }
    locked.push({ at: lot.unlocksAt, cents: lot.amountCents });
    if (!nextUnlock || lot.unlocksAt < nextUnlock.at) nextUnlock = { at: lot.unlocksAt, cents: lot.amountCents };
    else if (lot.unlocksAt.getTime() === nextUnlock.at.getTime()) nextUnlock.cents += lot.amountCents;
  }
  locked.sort((a, b) => a.at.getTime() - b.at.getTime());
  return { invested, unlocked, nextUnlock, locked: locked.slice(0, LOCKED_LISTED), lockedCount: locked.length };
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

/**
 * The daily rate a parent typed ("0.75", 0.75) in hundredths of a percent, or
 * null: 0 to 2, at most two decimals.
 */
export function parseDailyPct(raw: unknown): number | null {
  if (raw === null || raw === "" || typeof raw === "boolean" || raw === undefined) return null;
  if (typeof raw === "string" && (raw.trim() === "" || !/^\s*\d{0,2}(\.\d{0,2})?\s*$/.test(raw))) return null;
  const n = Number(raw);
  if (!Number.isFinite(n)) return null;
  const bp = Math.round(n * 100);
  if (Math.abs(n * 100 - bp) > 1e-6 || bp < 0 || bp > DAILY_BP_MAX) return null;
  return bp;
}

/**
 * Checks the settings body. Fields left out keep `current`. The daily rate
 * comes as `investDailyPct` (percent a day); the old `investRatePct` is
 * ignored (migration 0137 left it unread).
 */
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
  const daily = (): string | null => {
    if (!("investDailyPct" in body)) return null;
    const bp = parseDailyPct(body.investDailyPct);
    if (bp === null) return "Interest must be from 0 to 2 (% a day), with at most two decimals.";
    next.investDailyBp = bp;
    return null;
  };
  const error = daily()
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
