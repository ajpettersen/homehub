// Splitting a kid's To split money among Spend, Invest and Give, on the wall
// screen and in the app (server: api-server lib/walletBuckets.ts, which
// re-checks everything). Whole cents only; never more than there is.

export type MoneyBucket = "spend" | "invest" | "give";
export type Split = Record<MoneyBucket, number>;

export const NO_SPLIT: Split = { spend: 0, invest: 0, give: 0 };
export const BUCKETS: MoneyBucket[] = ["spend", "invest", "give"];

export function splitTotal(split: Split): number {
  return split.spend + split.invest + split.give;
}

/** What's still to put somewhere. */
export function leftToSplit(split: Split, available: number): number {
  return Math.max(0, available - splitTotal(split));
}

/**
 * Adds `delta` cents to one bucket: never below zero, and never past what's
 * left (a big "+" just fills the rest).
 */
export function stepSplit(split: Split, bucket: MoneyBucket, delta: number, available: number): Split {
  const others = splitTotal(split) - split[bucket];
  const room = Math.max(0, available - others);
  const next = Math.min(room, Math.max(0, split[bucket] + delta));
  return next === split[bucket] ? split : { ...split, [bucket]: next };
}

/** Everything that's left goes in this bucket. */
export function fillRest(split: Split, bucket: MoneyBucket, available: number): Split {
  return stepSplit(split, bucket, leftToSplit(split, available), available);
}

/** The parents' match on what goes into Give, rounded down to the cent (as the server does). */
export function matchOf(give: number, matchPct: number): number {
  return give > 0 && matchPct > 0 ? Math.floor((give * matchPct) / 100) : 0;
}

/** "$5", "$5.25", "-$1.50", "$1,234". */
export function dollars(cents: number): string {
  const sign = cents < 0 ? "-" : "";
  const abs = Math.abs(cents);
  const digits = abs % 100 === 0 ? 0 : 2;
  return `${sign}$${(abs / 100).toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits })}`;
}

/** "$5.00" style, for amounts that line up in a column. */
export function dollarsExact(cents: number): string {
  const sign = cents < 0 ? "-" : "";
  return `${sign}$${(Math.abs(cents) / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

/** Steps an amount to ask for between 0 and `max`. */
export function stepAmount(amount: number, delta: number, max: number): number {
  return Math.min(Math.max(0, max), Math.max(0, amount + delta));
}

/** "Jan 12" for an unlock date, in the screen's own time zone. */
export function shortDate(iso: string): string {
  return new Date(iso).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

/** "Fri, Jan 16": the day locked Invest money opens, in the screen's own time zone. */
export function openDate(when: string | Date): string {
  return new Date(when).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" });
}

/** When money put in Invest now opens: `lockDays` days from `now`. */
export function opensAfter(lockDays: number, now = new Date()): Date {
  return new Date(now.getTime() + lockDays * 24 * 60 * 60 * 1000);
}

/**
 * What a daily rate (percent a day, compounding) comes to over 30 days, in
 * whole percent, as Settings shows it: 0.75 → 25. Null for a rate that isn't
 * a number.
 */
export function thirtyDayPercent(dailyPct: number): number | null {
  if (!Number.isFinite(dailyPct) || dailyPct < 0) return null;
  return Math.round((Math.pow(1 + dailyPct / 100, 30) - 1) * 100);
}

/** "0.75% a day": a daily rate without trailing zeros. */
export function dailyRate(dailyPct: number): string {
  return `${Number(dailyPct.toFixed(2))}% a day`;
}

/**
 * What Invest's note says on the wall screen: when the next locked money
 * opens ("$5.00 opens Fri, Jan 16", after "$3 ready · " when some already
 * has), "$3 ready" once it all has, else how it grows. `short` is for a note
 * that won't fit even small: the opening without the weekday (Ask shows
 * what's ready).
 */
export function investNote(
  invest: { unlocked: number; nextUnlock: { at: string; cents: number } | null },
  dailyPct: number,
): { full: string; short: string } {
  const next = invest.nextUnlock;
  if (next) {
    const full = `${dollarsExact(next.cents)} opens ${openDate(next.at)}`;
    return { full: invest.unlocked > 0 ? `${dollars(invest.unlocked)} ready · ${full}` : full, short: `${dollars(next.cents)} opens ${shortDate(next.at)}` };
  }
  if (invest.unlocked > 0) return { full: `${dollars(invest.unlocked)} ready`, short: `${dollars(invest.unlocked)} ready` };
  const grows = dailyPct > 0 ? `Grows ${dailyRate(dailyPct)}` : "Locked a while";
  return { full: grows, short: grows };
}

/**
 * Give at the wall screen: money just put in whose match is still waiting
 * out the Undo window shows doubled at once. "$1.25 + $1.25 from Mom & Dad"
 * while it waits; null when nothing is coming.
 */
export function giveComingLine(coming: { put: number; match: number } | null | undefined): string | null {
  if (!coming || coming.match <= 0) return null;
  return `${dollars(coming.put)} + ${dollars(coming.match)} from Mom & Dad`;
}

/**
 * What the "Nice!" sheet says about Give after a split or move: doubled at
 * 100% ("Mom & Dad doubled it! $1.25 + $1.25"), else the match ("$1.25 +
 * $0.62 from Mom & Dad"). Empty with no Give or no match.
 */
export function giveDoneLine(give: number, match: number, matchPct: number): string {
  if (give <= 0 || match <= 0) return "";
  if (matchPct === 100) return `Mom & Dad doubled it! ${dollars(give)} + ${dollars(match)} in Give.`;
  return `${dollars(give)} + ${dollars(match)} from Mom & Dad in Give.`;
}

// ── Growth and taxes (server: lib/walletBucketMath.ts, migration 0146) ────

/**
 * Invest's growth called out on the wall screen: "Growing 0.75% a day" with
 * money in it, "Grows 0.75% a day" while it's empty (short "0.75% a day"),
 * and what's left of the note (when locked money opens, what's ready)
 * beside it. Null parts are left out.
 */
export function investNoteParts(
  invest: { invested?: number; unlocked: number; nextUnlock: { at: string; cents: number } | null },
  dailyPct: number,
): { lead: { full: string; short: string } | null; rest: { full: string; short: string } | null } {
  const lead = dailyPct > 0 ? { full: `${(invest.invested ?? 0) > 0 ? "Growing" : "Grows"} ${dailyRate(dailyPct)}`, short: dailyRate(dailyPct) } : null;
  const note = investNote(invest, dailyPct);
  const rest = invest.nextUnlock || invest.unlocked > 0 ? note : lead ? null : note;
  return { lead, rest };
}

/** "$1.20 earned": what Invest has earned and still holds. Null with nothing earned. */
export function earnedLine(growth: number | null | undefined): string | null {
  return growth && growth > 0 ? `${dollars(growth)} earned` : null;
}

/** One opened Invest lot as the screen gets it: what's in it, its growth, and the tax it still owes (millionths of a cent). */
export interface OpenLot { cents: number; growth: number; carry: number }

const CARRY_UNITS = 1_000_000;

/** How much of `take` out of a lot holding `amount` (with `growth` of growth) is growth: its share, rounded down. */
export function growthShare(take: number, amount: number, growth: number): number {
  if (take <= 0 || amount <= 0 || growth <= 0) return 0;
  if (take >= amount) return Math.min(growth, amount);
  return Math.floor((growth * take) / amount);
}

/**
 * What moving `amount` of opened Invest money to Spend would pay at `pct`:
 * oldest lots first, each part's share of its lot's growth, whole cents of
 * tax with the lot's carried fraction. The server works it out the same way
 * (planInvestMove), again when a parent approves.
 */
export function taxPreview(open: OpenLot[], amount: number, pct: number): { growth: number; tax: number } {
  let left = amount;
  let growth = 0;
  let tax = 0;
  for (const lot of open) {
    if (left <= 0) break;
    if (lot.cents <= 0) continue;
    const take = Math.min(lot.cents, left);
    const share = growthShare(take, lot.cents, lot.growth);
    growth += share;
    if (share > 0 && pct > 0) tax += Math.floor((share * pct * (CARRY_UNITS / 100) + lot.carry) / CARRY_UNITS);
    left -= take;
  }
  return { growth, tax };
}

/**
 * The line where a kid picks Spend: "25% tax on the $0.40 it earned: $0.10 ·
 * $10.30 lands in Spend · Give is tax-free". Plainer when there's no tax.
 */
export function spendTaxLine(amount: number, preview: { growth: number; tax: number }, pct: number, giveTaxFree = true): string {
  if (amount <= 0) return "";
  const lands = `${dollars(amount - preview.tax)} lands in Spend`;
  if (pct <= 0) return lands;
  if (preview.growth <= 0) return `${lands} · no tax: it hasn't grown yet`;
  return `${pct}% tax on the ${dollars(preview.growth)} it earned: ${dollars(preview.tax)} · ${lands}${giveTaxFree ? " · Give is tax-free" : ""}`;
}

/**
 * The app's move dialog for opened Invest money, after switching between To
 * Spend and To Give: null keeps what was typed (it can still move), else the
 * amount box gets all that can move, or is emptied when nothing can, so it
 * never holds an amount that can't move. Also the amount it opens with.
 */
export function moveAmountAfterSwitch(typed: number | null, max: number): string | null {
  if (typed !== null && typed > 0 && typed <= max) return null;
  return max > 0 ? (max / 100).toFixed(2) : "";
}

/**
 * The move dialog's first line: how much can go where it's headed, or, when
 * all of Invest's opened money is in a kid's ask, why nothing can go to Give.
 */
export function moveIntro(to: "spend" | "give", invest: { unlocked: number; askable: number }, name: string): string {
  if (to === "spend") return `${dollarsExact(invest.unlocked)} is unlocked. What stays keeps earning.`;
  if (invest.askable <= 0) return `Nothing free to move yet: it's waiting for a parent's OK on ${name}'s ask.`;
  return `${dollarsExact(invest.askable)} is open and not asked for. What stays keeps earning.`;
}

/**
 * Spend's note on the wall screen: what the kid owes when Spend is below zero
 * (the yearly tax took it), else this year's tax so far, to keep in Spend.
 */
export function spendTaxNote(spend: number, taxesSoFar: number | null | undefined): { full: string; short: string } | null {
  if (spend < 0) return { full: `Owes ${dollars(-spend)} in taxes`, short: `Owes ${dollars(-spend)}` };
  if (taxesSoFar && taxesSoFar > 0) return { full: `Taxes so far: ${dollars(taxesSoFar)} · keep it in Spend`, short: `Taxes so far: ${dollars(taxesSoFar)}` };
  return null;
}
