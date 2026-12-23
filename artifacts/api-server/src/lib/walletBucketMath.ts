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
 * - Taxes (migration 0146; money is a record only, a tax pays nobody): opened
 *   Invest money moving to Spend pays `investTaxPct` of the growth in it
 *   (growthShare, growthTax), never of the deposit; moving it to Give is
 *   tax-free. Each year (from INCOME_TAX_FIRST_YEAR) a kid pays
 *   `incomeTaxPct` of what they earned less their own donations (yearTax).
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
  /** Tax on the growth in opened Invest money moved to Spend, whole percent (0 = none; migration 0146). */
  investTaxPct: number;
  /** The yearly tax on what a kid earned, less their own donations, whole percent (0 = none; migration 0146). */
  incomeTaxPct: number;
}

/**
 * 0.32% a day is the old default of 10% per 30 days, compounded daily
 * (migration 0137's column default); both taxes 25% (the owner's choice,
 * 2026-12-23, migration 0146's column defaults).
 */
export const BUCKET_DEFAULTS: BucketSettings = {
  investDailyBp: 32, investLockDays: 30, giveMatchPct: 100, starsEvery: null, investTaxPct: 25, incomeTaxPct: 25,
};

/** The daily rate a parent can pick: 0% to 2% a day, in steps of 0.01%. */
export const DAILY_BP_MAX = 200;

export const SETTING_LIMITS = {
  investLockDays: [1, 365],
  giveMatchPct: [0, 300],
  starsEvery: [1, 100_000],
  investTaxPct: [0, 100],
  incomeTaxPct: [0, 100],
} as const;

/** When mark `k` (1, 2, …) of a lot deposited at `depositedAt` fell (the old 30-day interest). */
export function markAt(depositedAt: Date, k: number): Date {
  return new Date(depositedAt.getTime() + k * INTEREST_PERIOD_DAYS * DAY_MS);
}

/**
 * When a lot's daily interest starts: the last 30-day mark the old interest
 * paid (before migration 0137), else its deposit. The old code only paid at
 * marks and counted every mark it passed, even one worth 0 cents, so the
 * days after the last one were never paid: a lot from before the switch
 * loses no partial month, and nothing is paid twice.
 */
export function accrualStart(lot: { depositedAt: Date; paidMarks: number }): Date {
  return markAt(lot.depositedAt, lot.paidMarks);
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
    ?? whole("starsEvery", "Stars per payout")
    ?? whole("investTaxPct", "The tax on growth")
    ?? whole("incomeTaxPct", "The yearly tax");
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

// ── Taxes (migration 0146) ──────────────────────────────────────────────────

/**
 * The growth in a lot now: the interest it earned less the growth already
 * moved out of it, never more than what's in it. Moves made before 0146
 * wrote no growth, so they count as deposit first: the lot's growth stays
 * in it and is taxed when it leaves for Spend (a little more than sharing
 * it out would have; only lots that had money moved out before 0146).
 */
export function growthIn(lot: { amountCents: number; interestCents: number; growthOut: number }): number {
  return Math.max(0, Math.min(lot.amountCents, lot.interestCents - lot.growthOut));
}

/**
 * How much of `take` cents out of a lot holding `amount` (of which `growth`
 * is growth) is growth: its share, rounded down to the cent, so the deposit
 * goes first by a fraction. Taking the rest of a lot takes all its growth,
 * so over a lot's life every cent of growth is counted exactly once.
 */
export function growthShare(take: number, amount: number, growth: number): number {
  if (take <= 0 || amount <= 0 || growth <= 0) return 0;
  if (take >= amount) return Math.min(growth, amount);
  return Math.floor((growth * take) / amount);
}

/**
 * The tax on `growth` cents at `pct` percent, plus the fraction of a cent
 * the lot still owes (`carry`, in CARRY_UNITS): whole cents now, the rest
 * carried. Nothing (and the carry kept) when there's no growth or the rate is 0.
 */
export function growthTax(growth: number, pct: number, carry: number): { cents: number; carry: number } {
  if (growth <= 0 || pct <= 0) return { cents: 0, carry };
  const units = growth * pct * (CARRY_UNITS / 100) + carry;
  const cents = Math.floor(units / CARRY_UNITS);
  return { cents, carry: units - cents * CARRY_UNITS };
}

/** An Invest lot as a move out of it sees it. */
export interface TaxLot extends LotNow { interestCents: number; growthOut: number; taxCarry: number }

export interface MovePart { lotId: number; cents: number; growth: number; tax: number; carry: number }

/**
 * Takes `cents` out of unlocked lots, oldest first (takeFromLots), with each
 * part's growth and, at `taxPct`, its tax. Null when the unlocked lots don't
 * cover it. `taxPct` 0 (a move to Give) still says each part's growth, so
 * it's never counted again.
 */
export function planInvestMove(lots: TaxLot[], cents: number, now: Date, taxPct: number):
  { parts: MovePart[]; growth: number; tax: number } | null {
  const taken = takeFromLots(lots, cents, now);
  if (!taken) return null;
  const byId = new Map(lots.map(lot => [lot.id, lot]));
  let growth = 0;
  let tax = 0;
  const parts = taken.map(part => {
    const lot = byId.get(part.lotId)!;
    const share = growthShare(part.cents, lot.amountCents, growthIn(lot));
    const owed = growthTax(share, taxPct, lot.taxCarry);
    growth += share;
    tax += owed.cents;
    return { lotId: part.lotId, cents: part.cents, growth: share, tax: owed.cents, carry: owed.carry };
  });
  return { parts, growth, tax };
}

/**
 * The lots after these moves, in order (waiting asks, oldest first): what a
 * later move would take from. Lots a move can't cover are left as they are.
 */
export function afterMoves(lots: TaxLot[], moves: number[], now: Date, taxPct: number): TaxLot[] {
  let current = lots.map(lot => ({ ...lot }));
  for (const cents of moves) {
    const plan = planInvestMove(current, cents, now, taxPct);
    if (!plan) continue;
    current = current.map(lot => {
      const part = plan.parts.find(p => p.lotId === lot.id);
      return part ? { ...lot, amountCents: lot.amountCents - part.cents, growthOut: lot.growthOut + part.growth, taxCarry: part.carry } : lot;
    });
  }
  return current;
}

/** The first year whose earnings are taxed (the owner: "starts with income from Jan 1, 2027"). */
export const INCOME_TAX_FIRST_YEAR = 2027;

/**
 * Wallet rows that count as a kid's earnings: an approved paid chore and
 * stars turned into money. Not interest (taxed as growth when it moves to
 * Spend), not a parent's own credits, debits or adjustments (gifts, fixes,
 * allowance a parent types), not Give's match, not donations or taxes.
 */
export const EARNED_TYPES = ["chore_reward", "points"] as const;

/** One change to a kid's Give, oldest first: money a kid put in, the parents' match, an undo, or a donation. */
export type GiveChange = { at: Date; kind: "own" | "match" | "out"; cents: number };

/**
 * The kid's own share of donations from Give between `from` and `to`. Give
 * holds the kid's own money and the parents' match; a donation takes from
 * both in proportion (the match's share rounded down, so the kid's own share
 * gets the odd cent). An undo (kind "own", negative) takes back what a kid
 * just put in, before any match.
 */
export function ownDonations(changes: GiveChange[], from: Date, to: Date): number {
  const sorted = [...changes].sort((a, b) => a.at.getTime() - b.at.getTime());
  let own = 0;
  let match = 0;
  let donated = 0;
  for (const change of sorted) {
    if (change.kind === "own") own = Math.max(0, own + change.cents);
    else if (change.kind === "match") match += change.cents;
    else {
      const out = Math.min(-change.cents, own + match);
      if (out <= 0) continue;
      const fromMatch = Math.floor((out * match) / (own + match));
      const fromOwn = out - fromMatch;
      own -= fromOwn;
      match -= fromMatch;
      if (change.at.getTime() >= from.getTime() && change.at.getTime() < to.getTime()) donated += fromOwn;
    }
  }
  return donated;
}

export interface YearTax { earned: number; donated: number; taxable: number; ratePct: number; cents: number }

/**
 * A year's tax: `ratePct` of what was earned less the kid's own donations,
 * never below zero, rounded down to the cent. No tax for a year before
 * INCOME_TAX_FIRST_YEAR.
 */
export function yearTax(year: number, earned: number, donated: number, ratePct: number): YearTax {
  const taxable = Math.max(0, earned - donated);
  const cents = year < INCOME_TAX_FIRST_YEAR || ratePct <= 0 ? 0 : Math.floor((taxable * ratePct) / 100);
  return { earned, donated, taxable, ratePct, cents };
}

/** "2027 taxes: 25% of $48.00 earned, less $6.00 donated": the history line for a year's bill. */
export function yearTaxText(year: number, tax: YearTax): string {
  const money = (cents: number) => `$${(cents / 100).toFixed(2)}`;
  return `${year} taxes: ${tax.ratePct}% of ${money(tax.earned)} earned${tax.donated > 0 ? `, less ${money(tax.donated)} donated` : ""}`;
}

/** The calendar year of `at` on `timeZone`'s clock (an unknown zone counts as UTC). */
export function yearIn(at: Date, timeZone: string): number {
  try {
    return Number(new Intl.DateTimeFormat("en-US", { timeZone, year: "numeric" }).format(at));
  } catch {
    return at.getUTCFullYear();
  }
}
