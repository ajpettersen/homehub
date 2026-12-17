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
