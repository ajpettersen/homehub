/**
 * Spend, Invest and Give buckets for kids' wallets (migration 0131). Money is
 * a record only: nothing pays anyone.
 *
 * `wallet_transactions` is still the whole wallet. `wallet_bucket_entries`
 * says how much of it is in Spend, Invest and Give; the rest is To split. So
 * money that comes in the old ways (a paid chore approved, stars moved to the
 * wallet, a parent adding money) lands in To split untouched, and a kid (at
 * the wall screen or in the app) or a parent splits it.
 *
 * Rules kept here and in the database together:
 * - Every write runs in one transaction with the kid's family_members row
 *   locked, so two taps can't both pass the same balance check.
 * - Give only goes down by a donation a parent records (the entries' shape
 *   check and trigger refuse anything else, and Give can't go below zero).
 * - Invest money leaves only from unlocked lots, only to Spend, and a lot
 *   can't go below zero. Interest compounds daily per lot (migration 0137):
 *   each lot's days are counted in its own row (accrued_days, with the
 *   fraction of a cent carried in interest_carry), updated with the kid's row
 *   and the lot locked in the same transaction that pays, so a restart or two
 *   servers never pay a day twice; (lot, day) is also a unique index. One
 *   wallet row per kid per day carries all its lots' interest.
 * - Stars become money only at the household's value per star, never out of
 *   stars held by waiting reward asks.
 * - Taxes (migration 0146, lib/walletYearTax.ts): opened Invest money moved
 *   to Spend pays the household's tax on the growth in it (each move's
 *   growth is written on its entries, so growth is never counted twice; one
 *   tax entry per move, a database rule). Moving it to Give is tax-free and
 *   matched like any money put in Give.
 */
import { and, asc, desc, eq, gte, inArray, isNotNull, sql } from "drizzle-orm";
import {
  db,
  familyMembersTable,
  householdPointSettingsTable,
  pointTransactionsTable,
  walletBucketEntriesTable,
  walletBucketSettingsTable,
  walletInvestLotsTable,
  walletInvestRequestsTable,
  walletScreenSplitsTable,
  walletTransactionsTable,
} from "@workspace/db";
import {
  KIDS_BY_AGE,
  balanceOf,
  centsPerPoint,
  findChild,
  movePointsToWallet,
  pendingTotalOf,
  type Executor,
} from "./chorePoints";
import { cleanScreenText } from "./kidScreenRequests";
import {
  BUCKET_AMOUNT_MAX,
  BUCKET_DEFAULTS,
  accrualStart,
  accrueLot,
  afterMoves,
  checkSplit,
  creditCutoff,
  dailyPct,
  growthIn,
  investView,
  matchFor,
  planInvestMove,
  starsToConvert,
  type BucketSettings,
  type LotChange,
  type LotNow,
  type MovePart,
  type SplitInput,
  type TaxLot,
} from "./walletBucketMath";
import { historyTimeZone, taxReady, taxesSoFarFor, type TaxesSoFar } from "./walletYearTax";

export { historyTimeZone, taxReady };

/** Asks one kid may have waiting at once. */
export const MAX_PENDING_ASKS_PER_KID = 3;
/** Asks the wall screen may make per household in 24 hours. */
export const SCREEN_ASKS_PER_DAY = 20;
/** The longest "to whom" a donation can name. */
export const DONATION_TO_MAX = 60;

/** Missing table or column: migration 0131 hasn't been applied. */
export function bucketsMissing(err: unknown): boolean {
  const code = (err as { code?: string })?.code ?? (err as { cause?: { code?: string } })?.cause?.code;
  return code === "42P01" || code === "42703";
}

/** Whether migration 0131 is in (cheap: a catalog lookup). */
export async function bucketsReady(ex: Executor = db): Promise<boolean> {
  const result = await ex.execute(sql`SELECT to_regclass('wallet_bucket_entries') IS NOT NULL AS ready`);
  return (result.rows[0] as { ready?: boolean } | undefined)?.ready === true;
}

/**
 * Whether "Move from Spend" is switched on (migration 0132: the entry kinds
 * and wallet_screen_splits.source). Before it, the button is hidden and the
 * routes answer 503.
 */
export async function moveReady(ex: Executor = db): Promise<boolean> {
  try {
    const result = await ex.execute(sql`
      SELECT EXISTS (SELECT 1 FROM information_schema.columns
        WHERE table_schema = current_schema() AND table_name = 'wallet_screen_splits' AND column_name = 'source') AS ready`);
    return (result.rows[0] as { ready?: boolean } | undefined)?.ready === true;
  } catch {
    return false;
  }
}

// --- The wall screen's limit on moves out of Spend (migration 0132) -------
// A parent's choice in Kids → Wallet. "none" (the default, the owner's
// choice) lets any move through; "cap" allows at most limitCents moved out
// of Spend at the wall per kid in any 24 hours; "pin" asks for the wall
// screen's exit PIN once a kid's moves in 24 hours (this one included) pass
// limitCents. The app is never limited,
// and splits of To split never are. Columns are raw SQL only (see the schema).

export type WallMoveRule = { rule: "none" } | { rule: "cap" | "pin"; limitCents: number };
export const WALL_MOVE_NONE: WallMoveRule = { rule: "none" };
export const WALL_MOVE_LIMIT_MIN = 100;
export const WALL_MOVE_LIMIT_MAX = 100_000;

/** The household's rule; "none" with no row, or before 0132. */
export async function wallMoveRule(ex: Executor, householdId: number): Promise<WallMoveRule> {
  // Asks whether the columns exist first rather than catching the error, so
  // it's safe inside a transaction (an error would abort it).
  if (!(await wallMoveColumns(ex))) return WALL_MOVE_NONE;
  const rows = await ex.execute(sql`
    SELECT wall_move_rule AS rule, wall_move_limit_cents AS "limitCents"
    FROM wallet_bucket_settings WHERE household_id = ${householdId}`);
  const row = rows.rows[0] as { rule?: string; limitCents?: number | null } | undefined;
  if ((row?.rule === "cap" || row?.rule === "pin") && typeof row.limitCents === "number") {
    return { rule: row.rule, limitCents: row.limitCents };
  }
  return WALL_MOVE_NONE;
}

async function wallMoveColumns(ex: Executor): Promise<boolean> {
  const result = await ex.execute(sql`
    SELECT EXISTS (SELECT 1 FROM information_schema.columns
      WHERE table_schema = current_schema() AND table_name = 'wallet_bucket_settings' AND column_name = 'wall_move_rule') AS ready`);
  return (result.rows[0] as { ready?: boolean } | undefined)?.ready === true;
}

export function checkWallMoveRule(input: { rule?: unknown; limitCents?: unknown }):
  { ok: true; value: WallMoveRule } | { ok: false; error: string } {
  if (input.rule === "none") return { ok: true, value: WALL_MOVE_NONE };
  if (input.rule !== "cap" && input.rule !== "pin") return { ok: false, error: "Pick a choice." };
  const cents = Number(input.limitCents);
  if (!Number.isSafeInteger(cents) || cents < WALL_MOVE_LIMIT_MIN || cents > WALL_MOVE_LIMIT_MAX) {
    return { ok: false, error: "Pick an amount from $1 to $1,000." };
  }
  return { ok: true, value: { rule: input.rule, limitCents: cents } };
}

export async function saveWallMoveRule(ex: Executor, householdId: number, value: WallMoveRule, updatedBy: string) {
  const limit = value.rule === "none" ? null : value.limitCents;
  await ex.execute(sql`
    INSERT INTO wallet_bucket_settings (household_id, wall_move_rule, wall_move_limit_cents, updated_by, updated_at)
    VALUES (${householdId}, ${value.rule}, ${limit}, ${updatedBy}, now())
    ON CONFLICT (household_id) DO UPDATE SET wall_move_rule = EXCLUDED.wall_move_rule,
      wall_move_limit_cents = EXCLUDED.wall_move_limit_cents, updated_by = EXCLUDED.updated_by, updated_at = now()`);
}

export const WALL_MOVE_WINDOW_MS = 24 * 60 * 60 * 1000;

/**
 * The database's clock unless a time is given (tests). Wall rows' created_at
 * stays the database's own, which 0131's 30 s undo check also reads.
 */
function dbTime(at: Date | undefined) {
  return at ? sql`${at.toISOString()}::timestamptz` : sql`now()`;
}

/**
 * Cents moved at the wall in the 24 hours before `now` (like Give stars), out
 * of a kid's Spend, and out of their Invest into Give (migration 0146: Give
 * money is matched, so a parent's limit covers it too), leaving out undone moves.
 */
export async function movedAtWallRecently(ex: Executor, householdId: number, memberId: number, now?: Date): Promise<number> {
  const result = await ex.execute(sql`
    SELECT coalesce(-sum(e.amount_cents), 0)::bigint AS cents
    FROM wallet_screen_splits s
    JOIN wallet_bucket_entries e ON e.split_id = s.id AND e.kind IN ('from_spend', 'to_give')
    WHERE s.household_id = ${householdId} AND s.member_id = ${memberId}
      AND s.source IN ('spend', 'invest') AND s.undone_at IS NULL
      AND s.created_at > ${dbTime(now)} - make_interval(secs => ${WALL_MOVE_WINDOW_MS / 1000})`);
  return Number((result.rows[0] as { cents?: string | number } | undefined)?.cents ?? 0);
}

// --- Daily interest (migration 0137) ---------------------------------------
// The daily rate (wallet_bucket_settings.invest_daily_bp), each lot's days
// paid and carried fraction (wallet_invest_lots.accrued_days,
// interest_carry) and the 'daily_interest' entries are raw SQL only, like
// 0132's columns, so everything else keeps working before 0137. Before it,
// the rate reads as the default, saving a rate answers 503 and no interest
// is paid (the old "% per 30 days", invest_rate_pct, is no longer read).

/** Whether migration 0137 is in. Asks the catalog, so it's safe inside a transaction. */
export async function dailyReady(ex: Executor = db): Promise<boolean> {
  try {
    const result = await ex.execute(sql`
      SELECT EXISTS (SELECT 1 FROM information_schema.columns
        WHERE table_schema = current_schema() AND table_name = 'wallet_invest_lots' AND column_name = 'accrued_days')
        AND EXISTS (SELECT 1 FROM information_schema.columns
        WHERE table_schema = current_schema() AND table_name = 'wallet_bucket_settings' AND column_name = 'invest_daily_bp') AS ready`);
    return (result.rows[0] as { ready?: boolean } | undefined)?.ready === true;
  } catch {
    return false;
  }
}

/** Before migration 0146 no tax is taken, so the rates read as 0. */
const NO_TAX = { investTaxPct: 0, incomeTaxPct: 0 };

export async function bucketSettings(ex: Executor, householdId: number): Promise<BucketSettings> {
  const [row] = await ex.select({
    investLockDays: walletBucketSettingsTable.investLockDays,
    giveMatchPct: walletBucketSettingsTable.giveMatchPct,
    starsEvery: walletBucketSettingsTable.starsEvery,
  }).from(walletBucketSettingsTable)
    .where(eq(walletBucketSettingsTable.householdId, householdId)).limit(1);
  const taxes = await taxReady(ex);
  if (!row) return { ...BUCKET_DEFAULTS, ...(taxes ? {} : NO_TAX) };
  let investDailyBp = BUCKET_DEFAULTS.investDailyBp;
  if (await dailyReady(ex)) {
    const daily = await ex.execute(sql`SELECT invest_daily_bp AS bp FROM wallet_bucket_settings WHERE household_id = ${householdId}`);
    const bp = (daily.rows[0] as { bp?: number | null } | undefined)?.bp;
    if (typeof bp === "number") investDailyBp = bp;
  }
  let tax = NO_TAX;
  if (taxes) {
    const rates = await ex.execute(sql`SELECT invest_tax_pct AS "investTaxPct", income_tax_pct AS "incomeTaxPct" FROM wallet_bucket_settings WHERE household_id = ${householdId}`);
    const found = rates.rows[0] as { investTaxPct?: number; incomeTaxPct?: number } | undefined;
    tax = {
      investTaxPct: typeof found?.investTaxPct === "number" ? found.investTaxPct : BUCKET_DEFAULTS.investTaxPct,
      incomeTaxPct: typeof found?.incomeTaxPct === "number" ? found.incomeTaxPct : BUCKET_DEFAULTS.incomeTaxPct,
    };
  }
  return { investDailyBp, investLockDays: row.investLockDays, giveMatchPct: row.giveMatchPct, starsEvery: row.starsEvery, ...tax };
}

/**
 * Saves the household's choices. The daily rate only with migration 0137,
 * the tax rates only with 0146 (the route answers 503 for either before
 * its migration); invest_rate_pct is never written again.
 */
export async function saveBucketSettings(ex: Executor, householdId: number, settings: BucketSettings, updatedBy: string) {
  const values = {
    investLockDays: settings.investLockDays, giveMatchPct: settings.giveMatchPct, starsEvery: settings.starsEvery,
    updatedBy, updatedAt: new Date(),
  };
  await ex.transaction(async tx => {
    await tx.insert(walletBucketSettingsTable)
      .values({ householdId, ...values })
      .onConflictDoUpdate({ target: walletBucketSettingsTable.householdId, set: values });
    if (await dailyReady(tx)) {
      await tx.execute(sql`UPDATE wallet_bucket_settings SET invest_daily_bp = ${settings.investDailyBp} WHERE household_id = ${householdId}`);
    }
    if (await taxReady(tx)) {
      await tx.execute(sql`UPDATE wallet_bucket_settings SET invest_tax_pct = ${settings.investTaxPct}, income_tax_pct = ${settings.incomeTaxPct}
        WHERE household_id = ${householdId}`);
    }
  });
}

/** The settings as the app and the wall screen read them: the rate in percent a day, the taxes in percent. */
export function settingsJson(settings: BucketSettings) {
  return {
    investDailyPct: dailyPct(settings.investDailyBp),
    investLockDays: settings.investLockDays,
    giveMatchPct: settings.giveMatchPct,
    starsEvery: settings.starsEvery,
    investTaxPct: settings.investTaxPct,
    incomeTaxPct: settings.incomeTaxPct,
  };
}

export interface Balances { total: number; spend: number; invest: number; give: number; toSplit: number }

/** Each kid's whole wallet and what's in each bucket; To split is the rest. */
export async function balancesFor(ex: Executor, householdId: number, memberIds: number[]): Promise<Map<number, Balances>> {
  const found = new Map<number, Balances>();
  if (!memberIds.length) return found;
  for (const id of memberIds) found.set(id, { total: 0, spend: 0, invest: 0, give: 0, toSplit: 0 });
  const [totals, buckets] = await Promise.all([
    ex.select({
      memberId: walletTransactionsTable.memberId,
      cents: sql<string>`coalesce(sum(${walletTransactionsTable.amountCents}), 0)`,
    }).from(walletTransactionsTable).where(and(
      eq(walletTransactionsTable.householdId, householdId),
      inArray(walletTransactionsTable.memberId, memberIds),
    )).groupBy(walletTransactionsTable.memberId),
    ex.select({
      memberId: walletBucketEntriesTable.memberId,
      bucket: walletBucketEntriesTable.bucket,
      cents: sql<string>`coalesce(sum(${walletBucketEntriesTable.amountCents}), 0)`,
    }).from(walletBucketEntriesTable).where(and(
      eq(walletBucketEntriesTable.householdId, householdId),
      inArray(walletBucketEntriesTable.memberId, memberIds),
    )).groupBy(walletBucketEntriesTable.memberId, walletBucketEntriesTable.bucket),
  ]);
  for (const row of totals) {
    const entry = found.get(row.memberId);
    if (entry) entry.total = Number(row.cents);
  }
  for (const row of buckets) {
    const entry = found.get(row.memberId);
    if (entry && (row.bucket === "spend" || row.bucket === "invest" || row.bucket === "give")) entry[row.bucket] = Number(row.cents);
  }
  for (const entry of found.values()) entry.toSplit = entry.total - entry.spend - entry.invest - entry.give;
  return found;
}

/** Every lot of these kids with what's in it now. */
export async function lotsFor(ex: Executor, householdId: number, memberIds: number[]): Promise<Array<LotNow & { memberId: number }>> {
  if (!memberIds.length) return [];
  const rows = await ex.select({
    id: walletInvestLotsTable.id,
    memberId: walletInvestLotsTable.memberId,
    depositedAt: walletInvestLotsTable.depositedAt,
    unlocksAt: walletInvestLotsTable.unlocksAt,
    amountCents: sql<string>`coalesce((SELECT sum(e.amount_cents) FROM wallet_bucket_entries e WHERE e.lot_id = "wallet_invest_lots"."id"), 0)`,
  }).from(walletInvestLotsTable).where(and(
    eq(walletInvestLotsTable.householdId, householdId),
    inArray(walletInvestLotsTable.memberId, memberIds),
  )).orderBy(asc(walletInvestLotsTable.depositedAt), asc(walletInvestLotsTable.id));
  return rows.map(row => ({ ...row, amountCents: Number(row.amountCents) }));
}

/**
 * Every lot of these kids as a move out of it sees it: what's in it, the
 * interest it earned, the growth already moved out and the tax fraction it
 * carries (both 0 before migration 0146, `ready`).
 */
export async function taxLotsFor(ex: Executor, householdId: number, memberIds: number[], ready: boolean): Promise<Array<TaxLot & { memberId: number }>> {
  if (!memberIds.length) return [];
  const ids = sql.join(memberIds.map(id => sql`${id}`), sql`, `);
  const result = await ex.execute(sql`
    SELECT l.id, l.member_id AS "memberId", l.deposited_at AS "depositedAt", l.unlocks_at AS "unlocksAt",
      coalesce(sum(e.amount_cents), 0)::bigint AS "amountCents",
      coalesce(sum(e.amount_cents) FILTER (WHERE e.kind IN ('interest', 'daily_interest')), 0)::bigint AS "interestCents",
      ${ready ? sql`coalesce(sum(e.growth_cents), 0)::bigint` : sql`0`} AS "growthOut",
      ${ready ? sql`l.tax_carry` : sql`0`} AS "taxCarry"
    FROM wallet_invest_lots l
    LEFT JOIN wallet_bucket_entries e ON e.lot_id = l.id
    WHERE l.household_id = ${householdId} AND l.member_id IN (${ids})
    GROUP BY l.id
    ORDER BY l.deposited_at, l.id`);
  const asDate = (value: unknown) => (value instanceof Date ? value : new Date(String(value)));
  return (result.rows as Array<Record<string, unknown>>).map(row => ({
    id: Number(row.id), memberId: Number(row.memberId), depositedAt: asDate(row.depositedAt), unlocksAt: asDate(row.unlocksAt),
    amountCents: Number(row.amountCents), interestCents: Number(row.interestCents),
    growthOut: Number(row.growthOut), taxCarry: Number(row.taxCarry),
  }));
}

/** Most opened lots the screens get to show a move's tax before it's made (oldest first). */
export const OPEN_LOTS_LISTED = 200;

async function pendingAsksOf(ex: Executor, householdId: number, memberId: number) {
  const [row] = await ex.select({
    total: sql<string>`coalesce(sum(${walletInvestRequestsTable.amountCents}), 0)`,
    count: sql<string>`count(*)`,
  }).from(walletInvestRequestsTable).where(and(
    eq(walletInvestRequestsTable.householdId, householdId),
    eq(walletInvestRequestsTable.memberId, memberId),
    eq(walletInvestRequestsTable.status, "pending"),
  ));
  return { total: Number(row?.total ?? 0), count: Number(row?.count ?? 0) };
}

async function childrenOf(ex: Executor, householdId: number) {
  return ex.select({ id: familyMembersTable.id, name: familyMembersTable.name, color: familyMembersTable.color })
    .from(familyMembersTable)
    .where(and(eq(familyMembersTable.householdId, householdId), eq(familyMembersTable.role, "child")))
    .orderBy(...KIDS_BY_AGE);
}

/** One kid's buckets as the app and the wall screen show them. */
export interface KidBuckets {
  memberId: number;
  name: string;
  color: string;
  total: number;
  toSplit: number;
  spend: number;
  give: number;
  invest: {
    invested: number;
    unlocked: number;
    /** Unlocked money not already asked for. */
    askable: number;
    nextUnlock: { at: string; cents: number } | null;
    /** Each locked deposit (interest included), soonest to open first (at most LOCKED_LISTED). */
    locked: Array<{ at: string; cents: number }>;
    lockedCount: number;
    /** What the money in Invest has earned and still holds: its growth (the deposits are the rest). */
    growth: number;
    /**
     * The opened money a move would take next, oldest first, after the
     * waiting asks: each lot's cents, growth and carried tax fraction, so
     * a screen can show a move's tax before it's made (taxPreview on the
     * web; at most OPEN_LOTS_LISTED).
     */
    open: Array<{ cents: number; growth: number; carry: number }>;
  };
  /** Waiting asks to move Invest money to Spend. */
  askedCents: number;
  /** This year's yearly tax so far (lib/walletYearTax.ts); null before 2027 or migration 0146. */
  taxesSoFar: TaxesSoFar | null;
  /**
   * Money a kid just put in Give at the wall screen whose match is still
   * waiting out the Undo window (SCREEN_MATCH_DELAY_MS): what they put in and
   * the match coming. The screens show it doubled at once; null when none.
   */
  giveComing: { put: number; match: number } | null;
}

/**
 * The Give match still waiting out each kid's wall-screen Undo window: the
 * match of every split or move not yet matched or undone (and with no match
 * entry, however it got there), and the Give money that split or move put in.
 */
export async function giveComingFor(ex: Executor, householdId: number, memberIds: number[]): Promise<Map<number, { put: number; match: number }>> {
  const found = new Map<number, { put: number; match: number }>();
  if (!memberIds.length) return found;
  const result = await ex.execute(sql`
    SELECT s.member_id AS "memberId", sum(s.match_cents)::bigint AS match,
      coalesce(sum((SELECT sum(e.amount_cents) FROM wallet_bucket_entries e
        WHERE e.split_id = s.id AND e.bucket = 'give' AND e.kind IN ('split', 'spend_in', 'invest_in'))), 0)::bigint AS put
    FROM wallet_screen_splits s
    WHERE s.household_id = ${householdId} AND s.member_id IN (${sql.join(memberIds.map(id => sql`${id}`), sql`, `)})
      AND s.matched_at IS NULL AND s.undone_at IS NULL AND s.match_cents > 0
      AND NOT EXISTS (SELECT 1 FROM wallet_bucket_entries m WHERE m.split_id = s.id AND m.kind = 'match')
    GROUP BY s.member_id`);
  for (const row of result.rows as Array<{ memberId: number; match: string | number; put: string | number }>) {
    const match = Number(row.match);
    if (match > 0) found.set(Number(row.memberId), { put: Number(row.put), match });
  }
  return found;
}

/**
 * Every kid's buckets, oldest first. `timeZone` is the household's clock,
 * for this year's taxes so far.
 */
export async function kidsBuckets(ex: Executor, householdId: number, now = new Date(), timeZone = "UTC"): Promise<KidBuckets[]> {
  const kids = await childrenOf(ex, householdId);
  if (!kids.length) return [];
  const ids = kids.map(kid => kid.id);
  const ready = await taxReady(ex);
  const [balances, lots, coming, asks, settings, taxes] = await Promise.all([
    balancesFor(ex, householdId, ids),
    taxLotsFor(ex, householdId, ids, ready),
    giveComingFor(ex, householdId, ids),
    ex.select({
      memberId: walletInvestRequestsTable.memberId,
      amountCents: walletInvestRequestsTable.amountCents,
    }).from(walletInvestRequestsTable).where(and(
      eq(walletInvestRequestsTable.householdId, householdId),
      inArray(walletInvestRequestsTable.memberId, ids),
      eq(walletInvestRequestsTable.status, "pending"),
    )).orderBy(asc(walletInvestRequestsTable.createdAt), asc(walletInvestRequestsTable.id)),
    bucketSettings(ex, householdId),
    taxesSoFarFor(ex, householdId, ids, timeZone, now),
  ]);
  return kids.map(kid => {
    const balance = balances.get(kid.id)!;
    const kidLots = lots.filter(lot => lot.memberId === kid.id);
    const view = investView(kidLots, now);
    const waiting = asks.filter(row => row.memberId === kid.id).map(row => row.amountCents);
    const askedCents = waiting.reduce((sum, cents) => sum + cents, 0);
    // What a move would take next: the opened lots once the waiting asks have taken theirs.
    const open = afterMoves(kidLots, waiting, now, settings.investTaxPct)
      .filter(lot => lot.amountCents > 0 && lot.unlocksAt.getTime() <= now.getTime())
      .slice(0, OPEN_LOTS_LISTED)
      .map(lot => ({ cents: lot.amountCents, growth: growthIn(lot), carry: lot.taxCarry }));
    return {
      memberId: kid.id,
      name: kid.name,
      color: kid.color,
      total: balance.total,
      toSplit: balance.toSplit,
      spend: balance.spend,
      give: balance.give,
      invest: {
        invested: view.invested,
        unlocked: view.unlocked,
        askable: Math.max(0, view.unlocked - askedCents),
        nextUnlock: view.nextUnlock ? { at: view.nextUnlock.at.toISOString(), cents: view.nextUnlock.cents } : null,
        locked: view.locked.map(lot => ({ at: lot.at.toISOString(), cents: lot.cents })),
        lockedCount: view.lockedCount,
        growth: kidLots.reduce((sum, lot) => sum + growthIn(lot), 0),
        open,
      },
      askedCents,
      giveComing: coming.get(kid.id) ?? null,
      taxesSoFar: taxes.get(kid.id) ?? null,
    };
  });
}

/**
 * How long a split made at the wall screen can be undone from that screen
 * (its button shows 10 s; the rest is slack for a slow network), and when
 * its Give match is paid: only after that, so an Undo never has a match to
 * take back. The database allows an undo for 30 s at most.
 */
export const SPLIT_UNDO_MS = 15_000;
export const SCREEN_MATCH_DELAY_MS = 20_000;

export type SplitResult =
  | { kind: "ok"; split: SplitInput; match: number; total: number; splitId: number | null; matchPending: boolean }
  | { kind: "missing" }
  | { kind: "invalid"; error: string };

/**
 * Puts To split money in buckets. Invest becomes a new lot, locked for the
 * household's lock days; Give gets the parents' match on top.
 */
export async function splitMoney(
  ex: Executor,
  args: {
    householdId: number; memberId: number; split: Partial<Record<keyof SplitInput, unknown>>; createdBy: string;
    /** "screen": undoable for a few seconds, and the Give match waits until that has passed. */
    source?: "app" | "screen"; now?: Date;
  },
): Promise<SplitResult> {
  const now = args.now ?? new Date();
  return ex.transaction(async tx => {
    const child = await findChild(tx, args.householdId, args.memberId, true);
    if (!child) return { kind: "missing" } as const;
    const balance = (await balancesFor(tx, args.householdId, [child.id])).get(child.id)!;
    const checked = checkSplit(args.split, balance.toSplit);
    if (!checked.ok) return { kind: "invalid", error: checked.error } as const;
    const { split } = checked;
    const settings = await bucketSettings(tx, args.householdId);
    const matchCents = split.give > 0 ? matchFor(split.give, settings.giveMatchPct) : 0;
    let splitId: number | null = null;
    if (args.source === "screen") {
      const [newest] = await tx.select({ id: sql<number | null>`max(${walletTransactionsTable.id})` }).from(walletTransactionsTable)
        .where(and(eq(walletTransactionsTable.householdId, args.householdId), eq(walletTransactionsTable.memberId, child.id)));
      const [row] = await tx.insert(walletScreenSplitsTable).values({
        householdId: args.householdId, memberId: child.id, matchCents, lastWalletId: newest?.id ?? null,
        matchDueAt: new Date(now.getTime() + SCREEN_MATCH_DELAY_MS),
      }).returning({ id: walletScreenSplitsTable.id });
      splitId = row.id;
    }
    const base = { householdId: args.householdId, memberId: child.id, createdBy: args.createdBy };
    const parts = { ...base, splitId };
    if (split.spend > 0) {
      await tx.insert(walletBucketEntriesTable).values({ ...parts, bucket: "spend", amountCents: split.spend, kind: "split" });
    }
    if (split.invest > 0) {
      const [lot] = await tx.insert(walletInvestLotsTable).values({
        householdId: args.householdId,
        memberId: child.id,
        principalCents: split.invest,
        unlocksAt: sql`now() + make_interval(days => ${settings.investLockDays})`,
      }).returning({ id: walletInvestLotsTable.id });
      await tx.insert(walletBucketEntriesTable).values({ ...parts, bucket: "invest", amountCents: split.invest, kind: "split", lotId: lot.id });
    }
    if (split.give > 0) {
      await tx.insert(walletBucketEntriesTable).values({ ...parts, bucket: "give", amountCents: split.give, kind: "split" });
      // In the app the match is paid at once; a wall-screen split's waits
      // out its Undo window (settleScreenMatches).
      if (matchCents > 0 && splitId === null) await payMatch(tx, base, matchCents, null);
    }
    return { kind: "ok", split, match: matchCents, total: checked.total, splitId, matchPending: splitId !== null && matchCents > 0 } as const;
  });
}

async function payMatch(tx: Executor, base: { householdId: number; memberId: number; createdBy: string }, cents: number, splitId: number | null) {
  const [wallet] = await tx.insert(walletTransactionsTable).values({
    ...base, amountCents: cents, type: "match", description: "Give match from Mom & Dad",
  }).returning({ id: walletTransactionsTable.id });
  await tx.insert(walletBucketEntriesTable).values({
    ...base, bucket: "give", amountCents: cents, kind: "match", walletTransactionId: wallet.id, splitId,
  });
}

export interface SpendMove { invest: number; give: number }

export type MoveFromSpendResult =
  | { kind: "ok"; move: SpendMove; match: number; total: number; splitId: number | null; matchPending: boolean }
  | { kind: "missing" }
  | { kind: "invalid"; error: string }
  | WallRefusal;

/** Why a wall-screen move over the parent's limit didn't go through (lib/kioskMoneyMove.ts). */
export type WallRefusal =
  | { kind: "over_cap" }
  | { kind: "needs_pin" }
  | { kind: "pin_not_set" }
  | { kind: "pin_locked" }
  | { kind: "pin_wrong" };

/** Whole cents, not negative, at least one, together no more than `spend`. */
export function checkSpendMove(input: Partial<Record<keyof SpendMove, unknown>>, spend: number):
  { ok: true; move: SpendMove; total: number } | { ok: false; error: string } {
  const read = (value: unknown) => value === undefined || value === null || value === "" ? 0 : Number(value);
  const move = { invest: read(input.invest), give: read(input.give) };
  if (!Number.isSafeInteger(move.invest) || !Number.isSafeInteger(move.give) || move.invest < 0 || move.give < 0) {
    return { ok: false, error: "Amounts must be whole cents." };
  }
  const total = move.invest + move.give;
  if (total <= 0) return { ok: false, error: "Pick how much to move." };
  if (total > spend) return { ok: false, error: `Only $${(Math.max(0, spend) / 100).toFixed(2)} is in Spend.` };
  return { ok: true, move, total };
}

/**
 * Moves money already in Spend into Invest (a new lot, locked like any
 * deposit) and/or Give (matched like a split: at once in the app, after the
 * Undo window at the wall screen). Never more than Spend holds; money in
 * Give then leaves only as a donation. Needs migration 0132 (moveReady).
 */
export async function moveFromSpend(
  ex: Executor,
  args: {
    householdId: number; memberId: number; move: Partial<Record<keyof SpendMove, unknown>>; createdBy: string;
    source?: "app" | "screen"; now?: Date;
    /**
     * The wall screen's limit (cents a kid, over the last 24 hours, this
     * move included). Over it, `whenOver` decides: a refusal, or null to go
     * on (the right PIN). Never set for the app.
     */
    wallLimit?: { cents: number; whenOver: () => Promise<WallRefusal | null> };
  },
): Promise<MoveFromSpendResult> {
  const now = args.now ?? new Date();
  return ex.transaction(async tx => {
    const child = await findChild(tx, args.householdId, args.memberId, true);
    if (!child) return { kind: "missing" } as const;
    const balance = (await balancesFor(tx, args.householdId, [child.id])).get(child.id)!;
    const checked = checkSpendMove(args.move, balance.spend);
    if (!checked.ok) return { kind: "invalid", error: checked.error } as const;
    const { move } = checked;
    if (args.wallLimit) {
      // The kid's row is locked (findChild), so two moves at once can't both slip under it.
      const moved = await movedAtWallRecently(tx, args.householdId, child.id, args.now);
      if (moved + checked.total > args.wallLimit.cents) {
        const refused = await args.wallLimit.whenOver();
        if (refused) return refused;
      }
    }
    const settings = await bucketSettings(tx, args.householdId);
    const matchCents = move.give > 0 ? matchFor(move.give, settings.giveMatchPct) : 0;
    let splitId: number | null = null;
    if (args.source === "screen") {
      // Plain SQL: "source" exists only with migration 0132 (see the schema).
      const result = await tx.execute(sql`
        INSERT INTO wallet_screen_splits (household_id, member_id, match_cents, match_due_at, last_wallet_id, source, created_at)
        VALUES (${args.householdId}, ${child.id}, ${matchCents}, ${new Date(now.getTime() + SCREEN_MATCH_DELAY_MS).toISOString()}::timestamptz,
          (SELECT max(id) FROM wallet_transactions WHERE household_id = ${args.householdId} AND member_id = ${child.id}), 'spend',
          ${dbTime(args.now)})
        RETURNING id`);
      splitId = Number((result.rows[0] as { id: number }).id);
    }
    const base = { householdId: args.householdId, memberId: child.id, createdBy: args.createdBy };
    const parts = { ...base, splitId };
    await tx.insert(walletBucketEntriesTable).values({ ...parts, bucket: "spend", amountCents: -checked.total, kind: "from_spend" });
    if (move.invest > 0) {
      const [lot] = await tx.insert(walletInvestLotsTable).values({
        householdId: args.householdId,
        memberId: child.id,
        principalCents: move.invest,
        unlocksAt: sql`now() + make_interval(days => ${settings.investLockDays})`,
      }).returning({ id: walletInvestLotsTable.id });
      await tx.insert(walletBucketEntriesTable).values({ ...parts, bucket: "invest", amountCents: move.invest, kind: "spend_in", lotId: lot.id });
    }
    if (move.give > 0) {
      await tx.insert(walletBucketEntriesTable).values({ ...parts, bucket: "give", amountCents: move.give, kind: "spend_in" });
      if (matchCents > 0 && splitId === null) await payMatch(tx, base, matchCents, null);
    }
    return { kind: "ok", move, match: matchCents, total: checked.total, splitId, matchPending: splitId !== null && matchCents > 0 } as const;
  });
}

export type UndoSplitResult =
  | { kind: "ok"; memberId: number; total: number; fromSpend: boolean; fromInvest: boolean }
  | { kind: "missing" }
  | { kind: "changed" };

/**
 * Takes back a split (or a move from Spend, or from Invest into Give) this
 * screen made moments ago (the route checks the screen and the 15 s,
 * lib/kioskMoneyUndo.ts): the money goes back to To split (or Spend, or
 * each Invest lot it came from, with its growth). Only once, only before its match is paid, and only while it is
 * still the last thing that happened to the kid's buckets and nothing has
 * been taken from the wallet since (no spending, donating or moving the
 * money it put in). The database checks the same (0131's trigger).
 */
export async function undoScreenSplit(
  ex: Executor,
  args: { householdId: number; splitId: number; createdBy: string },
): Promise<UndoSplitResult> {
  return ex.transaction(async tx => {
    const [found] = await tx.select({ memberId: walletScreenSplitsTable.memberId }).from(walletScreenSplitsTable)
      .where(and(eq(walletScreenSplitsTable.id, args.splitId), eq(walletScreenSplitsTable.householdId, args.householdId))).limit(1);
    if (!found) return { kind: "missing" } as const;
    // The kid's row first (every bucket writer locks it), then the split.
    const child = await findChild(tx, args.householdId, found.memberId, true);
    if (!child) return { kind: "missing" } as const;
    const [row] = await tx.select().from(walletScreenSplitsTable)
      .where(eq(walletScreenSplitsTable.id, args.splitId)).limit(1).for("update");
    if (!row || row.undoneAt || row.matchedAt) return { kind: "changed" } as const;
    const ready = await taxReady(tx);
    // A move from Invest's parts carry their growth (raw SQL: migration 0146's column).
    const partRows = await tx.execute(sql`
      SELECT id, bucket, amount_cents AS "amountCents", lot_id AS "lotId", kind,
        ${ready ? sql`growth_cents` : sql`NULL::integer`} AS growth
      FROM wallet_bucket_entries
      WHERE split_id = ${row.id} AND kind IN ('split', 'from_spend', 'spend_in', 'to_give', 'invest_in')
      ORDER BY id`);
    const parts = (partRows.rows as Array<{ id: number; bucket: string; amountCents: number; lotId: number | null; kind: string; growth: number | null }>)
      .map(part => ({ ...part, id: Number(part.id), amountCents: Number(part.amountCents), lotId: part.lotId === null ? null : Number(part.lotId) }));
    if (!parts.length) return { kind: "changed" } as const;
    const fromSpend = parts.some(part => part.bucket === "spend" && part.amountCents < 0);
    const fromInvest = parts.some(part => part.kind === "to_give");
    const lastPart = Math.max(...parts.map(part => part.id));
    const [later] = await tx.execute(sql`
      SELECT (EXISTS (SELECT 1 FROM wallet_bucket_entries
                WHERE household_id = ${args.householdId} AND member_id = ${child.id} AND id > ${lastPart}
                  -- Interest landing meanwhile doesn't count: it only adds, and
                  -- never to a lot under a day old (this split's lot).
                  AND kind NOT IN ('interest', 'daily_interest'))
           OR EXISTS (SELECT 1 FROM wallet_transactions
                WHERE household_id = ${args.householdId} AND member_id = ${child.id} AND amount_cents < 0
                  AND id > ${row.lastWalletId ?? 0})) AS changed`).then(result => result.rows);
    if ((later as { changed?: boolean } | undefined)?.changed) return { kind: "changed" } as const;
    const base = { householdId: args.householdId, memberId: child.id, createdBy: args.createdBy, splitId: row.id };
    for (const part of parts) {
      if (part.kind === "to_give") {
        // Back into its lot, its growth with it (so it's growth again, taxed if it later moves to Spend).
        await tx.execute(sql`
          INSERT INTO wallet_bucket_entries (household_id, member_id, bucket, amount_cents, kind, lot_id, split_id, growth_cents, created_by)
          VALUES (${args.householdId}, ${child.id}, 'invest', ${-part.amountCents}, 'undo', ${part.lotId}, ${row.id},
            ${part.growth === null ? null : -Number(part.growth)}, ${args.createdBy})`);
        continue;
      }
      await tx.insert(walletBucketEntriesTable).values({
        ...base, bucket: part.bucket, amountCents: -part.amountCents, kind: "undo", lotId: part.lotId,
      });
    }
    await tx.update(walletScreenSplitsTable).set({ undoneAt: sql`now()` }).where(eq(walletScreenSplitsTable.id, row.id));
    // What was moved: everything that went into a bucket (a move from Spend
    // also took it out of Spend, which the undo puts back).
    const total = parts.reduce((sum, part) => sum + Math.max(0, part.amountCents), 0);
    return { kind: "ok", memberId: child.id, total, fromSpend, fromInvest } as const;
  });
}

export interface MatchPaid { householdId: number; memberId: number; cents: number }

/**
 * Pays the Give match of wall-screen splits whose Undo window has passed
 * (and weren't undone). Exactly once: the split row is locked and marked in
 * the same transaction, and the match entry is unique per split. Safe on two
 * servers and after a restart (the wallet job picks up whatever is due).
 */
export async function settleScreenMatches(ex: Executor = db, now = new Date(), householdId?: number, log?: JobLog): Promise<MatchPaid[]> {
  const due = await ex.select({
    id: walletScreenSplitsTable.id,
    householdId: walletScreenSplitsTable.householdId,
    memberId: walletScreenSplitsTable.memberId,
  }).from(walletScreenSplitsTable).where(and(
    sql`${walletScreenSplitsTable.matchedAt} IS NULL AND ${walletScreenSplitsTable.undoneAt} IS NULL AND ${walletScreenSplitsTable.matchCents} > 0`,
    sql`${walletScreenSplitsTable.matchDueAt} <= ${now.toISOString()}::timestamptz`,
    ...(householdId === undefined ? [] : [eq(walletScreenSplitsTable.householdId, householdId)]),
  )).orderBy(asc(walletScreenSplitsTable.id)).limit(500);
  const paid: MatchPaid[] = [];
  for (const item of due) {
    try {
      const cents = await ex.transaction(async tx => {
        const child = await findChild(tx, item.householdId, item.memberId, true);
        if (!child) return 0;
        const [row] = await tx.select().from(walletScreenSplitsTable)
          .where(eq(walletScreenSplitsTable.id, item.id)).limit(1).for("update");
        if (!row || row.matchedAt || row.undoneAt || row.matchCents <= 0) return 0;
        await payMatch(tx, { householdId: row.householdId, memberId: row.memberId, createdBy: "match" }, row.matchCents, row.id);
        await tx.update(walletScreenSplitsTable).set({ matchedAt: sql`now()` }).where(eq(walletScreenSplitsTable.id, row.id));
        return row.matchCents;
      });
      if (cents > 0) paid.push({ householdId: item.householdId, memberId: item.memberId, cents });
    } catch (err) {
      if (bucketsMissing(err)) throw err;
      log?.warn({ reason: (err as Error)?.name ?? "unknown", householdId: item.householdId, memberId: item.memberId, splitId: item.id }, "Give match failed for a split");
    }
  }
  return paid;
}

export type AskResult =
  | { kind: "ok"; id: number; amountCents: number }
  | { kind: "missing" }
  | { kind: "notEnough"; askable: number }
  | { kind: "tooManyPending" }
  | { kind: "dailyLimit" };

/**
 * A kid asks to move unlocked Invest money to Spend. Moves nothing: a parent
 * approves or declines it in the app. Refused unless the unlocked money, less
 * the kid's other waiting asks, covers it.
 */
export async function askToSpend(
  ex: Executor,
  args: { householdId: number; memberId: number; amountCents: number; source: "screen" | "app"; now?: Date },
): Promise<AskResult> {
  const now = args.now ?? new Date();
  return ex.transaction(async tx => {
    const child = await findChild(tx, args.householdId, args.memberId, true);
    if (!child) return { kind: "missing" } as const;
    const pending = await pendingAsksOf(tx, args.householdId, child.id);
    if (pending.count >= MAX_PENDING_ASKS_PER_KID) return { kind: "tooManyPending" } as const;
    if (args.source === "screen") {
      const [recent] = await tx.select({ count: sql<string>`count(*)` }).from(walletInvestRequestsTable).where(and(
        eq(walletInvestRequestsTable.householdId, args.householdId),
        eq(walletInvestRequestsTable.source, "screen"),
        gte(walletInvestRequestsTable.createdAt, new Date(now.getTime() - 24 * 60 * 60 * 1000)),
      ));
      if (Number(recent?.count ?? 0) >= SCREEN_ASKS_PER_DAY) return { kind: "dailyLimit" } as const;
    }
    const view = investView(await lotsFor(tx, args.householdId, [child.id]), now);
    const askable = Math.max(0, view.unlocked - pending.total);
    if (args.amountCents > askable) return { kind: "notEnough", askable } as const;
    const [request] = await tx.insert(walletInvestRequestsTable).values({
      householdId: args.householdId,
      memberId: child.id,
      amountCents: args.amountCents,
      source: args.source,
    }).returning({ id: walletInvestRequestsTable.id });
    return { kind: "ok", id: request.id, amountCents: args.amountCents } as const;
  });
}

/**
 * Writes the lot side of a move out of Invest: one entry per lot (to_spend
 * or to_give), with its growth once migration 0146 is in (`ready`), and
 * each lot's carried tax fraction moved on.
 */
async function takeOutOfLots(tx: Executor, base: { householdId: number; memberId: number; createdBy: string },
  parts: MovePart[], kind: "to_spend" | "to_give", ready: boolean, splitId: number | null = null) {
  for (const part of parts) {
    if (!ready) {
      await tx.insert(walletBucketEntriesTable).values({ ...base, bucket: "invest", amountCents: -part.cents, kind, lotId: part.lotId, splitId });
      continue;
    }
    // Plain SQL: growth_cents and tax_carry are raw-SQL columns (migration 0146).
    await tx.execute(sql`
      INSERT INTO wallet_bucket_entries (household_id, member_id, bucket, amount_cents, kind, lot_id, split_id, growth_cents, created_by)
      VALUES (${base.householdId}, ${base.memberId}, 'invest', ${-part.cents}, ${kind}, ${part.lotId}, ${splitId}, ${part.growth}, ${base.createdBy})`);
    if (kind === "to_spend") {
      await tx.execute(sql`UPDATE wallet_invest_lots SET tax_carry = ${part.carry} WHERE id = ${part.lotId} AND tax_carry <> ${part.carry}`);
    }
  }
}

export interface InvestMoved { cents: number; growth: number; tax: number }

/**
 * Moves `cents` of unlocked Invest money (oldest lots first) to Spend, inside
 * the caller's locked transaction. With migration 0146 the move pays the
 * household's tax on the growth in it: a wallet 'tax' row and its Spend
 * entry, tied to the move's ask (`requestId`, which every move has once
 * 0146 is in), at most once per ask (a unique index). Null when the
 * unlocked lots don't cover it.
 */
async function moveUnlocked(tx: Executor, args: {
  householdId: number; memberId: number; cents: number; createdBy: string; requestId?: number; now: Date; ready: boolean;
}): Promise<InvestMoved | null> {
  const settings = await bucketSettings(tx, args.householdId);
  const lots = await taxLotsFor(tx, args.householdId, [args.memberId], args.ready);
  const plan = planInvestMove(lots, args.cents, args.now, args.ready ? settings.investTaxPct : 0);
  if (!plan) return null;
  const base = { householdId: args.householdId, memberId: args.memberId, createdBy: args.createdBy };
  await takeOutOfLots(tx, base, plan.parts, "to_spend", args.ready);
  await tx.insert(walletBucketEntriesTable).values({
    ...base, bucket: "spend", amountCents: args.cents, kind: "from_invest", investRequestId: args.requestId ?? null,
  });
  const tax = args.ready && args.requestId !== undefined ? plan.tax : 0;
  if (tax > 0) {
    const [wallet] = await tx.insert(walletTransactionsTable).values({
      ...base, amountCents: -tax, type: "tax", description: "Tax on growth",
    }).returning({ id: walletTransactionsTable.id });
    await tx.insert(walletBucketEntriesTable).values({
      ...base, bucket: "spend", amountCents: -tax, kind: "tax", walletTransactionId: wallet.id, investRequestId: args.requestId!,
    });
  }
  return { cents: args.cents, growth: plan.growth, tax };
}

export type MoveResult =
  | { kind: "ok"; cents: number; growth: number; tax: number }
  | { kind: "missing" }
  | { kind: "notEnough"; unlocked: number };

/**
 * A parent moves unlocked Invest money to Spend directly. With migration
 * 0146 it's recorded as an ask the parent made and approved at once, so its
 * tax is tied to it like a kid's approved ask.
 */
export async function moveInvestToSpend(
  ex: Executor,
  args: { householdId: number; memberId: number; cents: number; createdBy: string; now?: Date },
): Promise<MoveResult> {
  const now = args.now ?? new Date();
  return ex.transaction(async tx => {
    const child = await findChild(tx, args.householdId, args.memberId, true);
    if (!child) return { kind: "missing" } as const;
    const ready = await taxReady(tx);
    const view = investView(await lotsFor(tx, args.householdId, [child.id]), now);
    if (args.cents > view.unlocked) return { kind: "notEnough", unlocked: view.unlocked } as const;
    let requestId: number | undefined;
    if (ready) {
      const [request] = await tx.insert(walletInvestRequestsTable).values({
        householdId: args.householdId, memberId: child.id, amountCents: args.cents, source: "app",
        status: "approved", decidedAt: now, decidedBy: args.createdBy,
      }).returning({ id: walletInvestRequestsTable.id });
      requestId = request.id;
    }
    const moved = await moveUnlocked(tx, { ...args, memberId: child.id, now, ready, requestId });
    // Can't happen (checked above with the kid's row locked); the transaction rolls back the ask row if it does.
    if (!moved) throw new Error("Invest lots changed during a move");
    return { kind: "ok", cents: args.cents, growth: moved.growth, tax: moved.tax } as const;
  });
}

export type InvestToGiveResult =
  | { kind: "ok"; cents: number; growth: number; match: number; splitId: number | null; matchPending: boolean }
  | { kind: "missing" }
  | { kind: "notReady" }
  | { kind: "invalid"; error: string }
  | { kind: "notEnough"; movable: number }
  | WallRefusal;

/**
 * Moves opened Invest money (oldest lots first) into Give: tax-free, and
 * matched by the parents like any money put in Give (at once in the app;
 * at the wall screen once its 15 s Undo has passed, shown at once as
 * `giveComing`). No parent says yes first. Waiting asks keep their money:
 * only what's opened and not asked for moves. Each lot's part carries its
 * growth (never taxed, never counted again). Needs migration 0146.
 */
export async function moveInvestToGive(
  ex: Executor,
  args: {
    householdId: number; memberId: number; cents: unknown; createdBy: string;
    source?: "app" | "screen"; now?: Date;
    /** The wall screen's limit, as for moves out of Spend (moveFromSpend). Never set for the app. */
    wallLimit?: { cents: number; whenOver: () => Promise<WallRefusal | null> };
  },
): Promise<InvestToGiveResult> {
  const now = args.now ?? new Date();
  const cents = Number(args.cents);
  if (!Number.isSafeInteger(cents) || cents <= 0 || cents > BUCKET_AMOUNT_MAX) return { kind: "invalid", error: "Pick how much to move." };
  return ex.transaction(async tx => {
    const child = await findChild(tx, args.householdId, args.memberId, true);
    if (!child) return { kind: "missing" } as const;
    if (!(await taxReady(tx)) || !(await moveReady(tx))) return { kind: "notReady" } as const;
    const lots = await taxLotsFor(tx, args.householdId, [child.id], true);
    const pending = await pendingAsksOf(tx, args.householdId, child.id);
    const movable = Math.max(0, investView(lots, now).unlocked - pending.total);
    if (cents > movable) return { kind: "notEnough", movable } as const;
    if (args.wallLimit) {
      const moved = await movedAtWallRecently(tx, args.householdId, child.id, args.now);
      if (moved + cents > args.wallLimit.cents) {
        const refused = await args.wallLimit.whenOver();
        if (refused) return refused;
      }
    }
    const plan = planInvestMove(lots, cents, now, 0);
    if (!plan) return { kind: "notEnough", movable } as const;
    const settings = await bucketSettings(tx, args.householdId);
    const matchCents = matchFor(cents, settings.giveMatchPct);
    let splitId: number | null = null;
    if (args.source === "screen") {
      const result = await tx.execute(sql`
        INSERT INTO wallet_screen_splits (household_id, member_id, match_cents, match_due_at, last_wallet_id, source, created_at)
        VALUES (${args.householdId}, ${child.id}, ${matchCents}, ${new Date(now.getTime() + SCREEN_MATCH_DELAY_MS).toISOString()}::timestamptz,
          (SELECT max(id) FROM wallet_transactions WHERE household_id = ${args.householdId} AND member_id = ${child.id}), 'invest',
          ${dbTime(args.now)})
        RETURNING id`);
      splitId = Number((result.rows[0] as { id: number }).id);
    }
    const base = { householdId: args.householdId, memberId: child.id, createdBy: args.createdBy };
    await takeOutOfLots(tx, base, plan.parts, "to_give", true, splitId);
    await tx.insert(walletBucketEntriesTable).values({ ...base, bucket: "give", amountCents: cents, kind: "invest_in", splitId });
    if (matchCents > 0 && splitId === null) await payMatch(tx, base, matchCents, null);
    return { kind: "ok", cents, growth: plan.growth, match: matchCents, splitId, matchPending: splitId !== null && matchCents > 0 } as const;
  });
}

export type DecideAskResult =
  | { kind: "ok"; memberId: number; amountCents: number; status: "approved" | "declined"; tax: number; growth: number }
  | { kind: "missing" }
  | { kind: "notPending"; status: string }
  | { kind: "notEnough"; unlocked: number };

/** A parent approves (moves the money) or declines a kid's ask. Approving re-checks the unlocked money. */
export async function decideInvestAsk(
  ex: Executor,
  args: { householdId: number; requestId: number; approve: boolean; decidedBy: string; now?: Date },
): Promise<DecideAskResult> {
  const now = args.now ?? new Date();
  return ex.transaction(async tx => {
    const [peek] = await tx.select({ memberId: walletInvestRequestsTable.memberId }).from(walletInvestRequestsTable).where(and(
      eq(walletInvestRequestsTable.id, args.requestId),
      eq(walletInvestRequestsTable.householdId, args.householdId),
    )).limit(1);
    if (!peek) return { kind: "missing" } as const;
    // The kid's row first, then the ask: the same order every writer uses.
    const child = await findChild(tx, args.householdId, peek.memberId, true);
    if (!child) return { kind: "missing" } as const;
    const [request] = await tx.select().from(walletInvestRequestsTable)
      .where(eq(walletInvestRequestsTable.id, args.requestId)).limit(1).for("update");
    if (!request) return { kind: "missing" } as const;
    if (request.status !== "pending") return { kind: "notPending", status: request.status } as const;
    let moved: InvestMoved | null = null;
    if (args.approve) {
      // The tax is worked out now, from the lots as they are (what the ask
      // showed was an estimate: interest may have landed, the rate changed,
      // or another move taken the oldest lots since).
      moved = await moveUnlocked(tx, {
        householdId: args.householdId, memberId: child.id, cents: request.amountCents,
        createdBy: args.decidedBy, requestId: request.id, now, ready: await taxReady(tx),
      });
      if (!moved) {
        const view = investView(await lotsFor(tx, args.householdId, [child.id]), now);
        return { kind: "notEnough", unlocked: view.unlocked } as const;
      }
    }
    const status = args.approve ? "approved" as const : "declined" as const;
    await tx.update(walletInvestRequestsTable)
      .set({ status, decidedAt: now, decidedBy: args.decidedBy })
      .where(eq(walletInvestRequestsTable.id, request.id));
    return { kind: "ok", memberId: child.id, amountCents: request.amountCents, status, tax: moved?.tax ?? 0, growth: moved?.growth ?? 0 } as const;
  });
}

export type DonateResult =
  | { kind: "ok"; cents: number; to: string }
  | { kind: "missing" }
  | { kind: "invalid"; error: string }
  | { kind: "notEnough"; give: number };

/**
 * A parent records a donation out of Give: the only way money leaves it.
 * `to` is plain words ("Food shelf"); it's kept as the entry's description
 * and never logged.
 */
export async function donateFromGive(
  ex: Executor,
  args: { householdId: number; memberId: number; cents: number; to: unknown; createdBy: string },
): Promise<DonateResult> {
  const to = cleanScreenText(args.to, DONATION_TO_MAX);
  if (!to) return { kind: "invalid", error: `Say who it went to in plain words (up to ${DONATION_TO_MAX} characters).` };
  return ex.transaction(async tx => {
    const child = await findChild(tx, args.householdId, args.memberId, true);
    if (!child) return { kind: "missing" } as const;
    const balance = (await balancesFor(tx, args.householdId, [child.id])).get(child.id)!;
    if (args.cents > balance.give) return { kind: "notEnough", give: balance.give } as const;
    const base = { householdId: args.householdId, memberId: child.id, createdBy: args.createdBy };
    const [wallet] = await tx.insert(walletTransactionsTable).values({
      ...base, amountCents: -args.cents, type: "donation", description: `Donated to ${to}`,
    }).returning({ id: walletTransactionsTable.id });
    await tx.insert(walletBucketEntriesTable).values({
      ...base, bucket: "give", amountCents: -args.cents, kind: "donation", walletTransactionId: wallet.id,
    });
    return { kind: "ok", cents: args.cents, to } as const;
  });
}

export type ManualResult =
  | { kind: "ok"; row: typeof walletTransactionsTable.$inferSelect }
  | { kind: "missing" }
  | { kind: "notEnough"; available: number };

/**
 * A parent adds or takes money (Kids → Wallet → Add / Take). In To split it's
 * just the wallet row; in Spend it's also a linked entry. Taking money out
 * (a manual debit) can't take more than the bucket holds; an adjustment can,
 * on purpose. Never Invest or Give.
 */
export async function recordManual(
  ex: Executor,
  args: {
    householdId: number; memberId: number; amountCents: number;
    type: "manual_credit" | "manual_debit" | "adjustment"; description: string;
    bucket: "split" | "spend"; createdBy: string;
  },
): Promise<ManualResult> {
  return ex.transaction(async tx => {
    const child = await findChild(tx, args.householdId, args.memberId, true);
    if (!child) return { kind: "missing" } as const;
    // Any money taken (a debit, or a negative adjustment) must be there:
    // To split and Spend never go below zero, so the buckets always add up.
    if (args.amountCents < 0) {
      const balance = (await balancesFor(tx, args.householdId, [child.id])).get(child.id)!;
      const available = args.bucket === "spend" ? balance.spend : balance.toSplit;
      if (-args.amountCents > available) return { kind: "notEnough", available: Math.max(0, available) } as const;
    }
    const base = { householdId: args.householdId, memberId: child.id, createdBy: args.createdBy };
    const [row] = await tx.insert(walletTransactionsTable).values({
      ...base, amountCents: args.amountCents, type: args.type, description: args.description,
      choreId: null, occurrenceKey: null,
    }).returning();
    if (args.bucket === "spend") {
      await tx.insert(walletBucketEntriesTable).values({
        ...base, bucket: "spend", amountCents: args.amountCents, kind: "manual", walletTransactionId: row.id,
      });
    }
    return { kind: "ok", row } as const;
  });
}

/**
 * Waiting asks to move Invest money to Spend, for the app, each with the tax
 * it would pay if approved now (`taxCents`, on `growthCents` of growth),
 * worked out as if the waiting asks were approved oldest first. Approving
 * works it out again from the lots then.
 */
export async function pendingAsks(ex: Executor, householdId: number, now = new Date()) {
  const asks = await waitingAsks(ex, householdId);
  if (!asks.length) return [];
  const ready = await taxReady(ex);
  const [settings, lots] = await Promise.all([
    bucketSettings(ex, householdId),
    taxLotsFor(ex, householdId, [...new Set(asks.map(ask => ask.memberId))], ready),
  ]);
  const byKid = new Map<number, TaxLot[]>();
  for (const lot of lots) byKid.set(lot.memberId, [...(byKid.get(lot.memberId) ?? []), lot]);
  // Oldest first per kid, as the asks would be approved.
  const ordered = [...asks].sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime() || a.id - b.id);
  const estimates = new Map<number, { taxCents: number; growthCents: number }>();
  for (const ask of ordered) {
    const kidLots = byKid.get(ask.memberId) ?? [];
    const plan = planInvestMove(kidLots, ask.amountCents, now, settings.investTaxPct);
    estimates.set(ask.id, { taxCents: plan?.tax ?? 0, growthCents: plan?.growth ?? 0 });
    byKid.set(ask.memberId, afterMoves(kidLots, [ask.amountCents], now, settings.investTaxPct));
  }
  return asks.map(ask => ({ ...ask, ...(estimates.get(ask.id) ?? { taxCents: 0, growthCents: 0 }) }));
}

async function waitingAsks(ex: Executor, householdId: number) {
  return ex.select({
    id: walletInvestRequestsTable.id,
    memberId: walletInvestRequestsTable.memberId,
    memberName: familyMembersTable.name,
    amountCents: walletInvestRequestsTable.amountCents,
    source: walletInvestRequestsTable.source,
    createdAt: walletInvestRequestsTable.createdAt,
  }).from(walletInvestRequestsTable)
    .innerJoin(familyMembersTable, and(
      eq(familyMembersTable.id, walletInvestRequestsTable.memberId),
      eq(familyMembersTable.householdId, walletInvestRequestsTable.householdId),
    ))
    .where(and(eq(walletInvestRequestsTable.householdId, householdId), eq(walletInvestRequestsTable.status, "pending")))
    .orderBy(asc(walletInvestRequestsTable.createdAt))
    .limit(50);
}

export interface HistoryLine {
  id: string; at: string; cents: number; bucket: "split" | "spend" | "invest" | "give"; text: string;
  /** A week's interest folded into one line: when its first day's interest came (`at` is the last). */
  from?: string;
}

const ENTRY_TEXT: Record<string, string> = {
  opening: "Wallet before buckets",
  split: "Split from To split",
  match: "Matched by Mom & Dad",
  interest: "Interest",
  daily_interest: "Interest",
  from_invest: "Moved from Invest",
  to_spend: "Moved to Spend",
  undo: "Undone at the wall screen",
  from_spend: "Moved out of Spend",
  spend_in: "Moved from Spend",
  // Migration 0146.
  to_give: "Moved to Give",
  invest_in: "Moved from Invest",
  tax: "Tax on growth",
};

/** Interest kinds: the old 30-day marks and the daily interest (migration 0137). */
const INTEREST_KINDS = ["interest", "daily_interest"];

/**
 * One kid's recent money, newest first: what came in (To split) and what
 * moved between buckets. Interest comes every day, so it's folded into one
 * line per week (Monday to Sunday on `timeZone`'s calendar) rather than
 * filling the list; the ledger keeps every day.
 */
export async function kidHistory(ex: Executor, householdId: number, memberId: number, limit = 20, timeZone = "UTC"): Promise<HistoryLine[]> {
  const zone = await historyTimeZone(ex, timeZone);
  const [wallet, entries, weeks] = await Promise.all([
    ex.select({
      id: walletTransactionsTable.id,
      at: walletTransactionsTable.createdAt,
      cents: walletTransactionsTable.amountCents,
      type: walletTransactionsTable.type,
      description: walletTransactionsTable.description,
      linked: sql<boolean>`EXISTS (SELECT 1 FROM wallet_bucket_entries e WHERE e.wallet_transaction_id = "wallet_transactions"."id")`,
    }).from(walletTransactionsTable).where(and(
      eq(walletTransactionsTable.householdId, householdId),
      eq(walletTransactionsTable.memberId, memberId),
      // Interest is shown from its bucket entries (by the week, below).
      sql`${walletTransactionsTable.type} <> 'interest'`,
    )).orderBy(desc(walletTransactionsTable.createdAt), desc(walletTransactionsTable.id)).limit(limit),
    ex.select({
      id: walletBucketEntriesTable.id,
      at: walletBucketEntriesTable.createdAt,
      cents: walletBucketEntriesTable.amountCents,
      bucket: walletBucketEntriesTable.bucket,
      kind: walletBucketEntriesTable.kind,
      requestId: walletBucketEntriesTable.investRequestId,
      description: walletTransactionsTable.description,
    }).from(walletBucketEntriesTable)
      .leftJoin(walletTransactionsTable, eq(walletTransactionsTable.id, walletBucketEntriesTable.walletTransactionId))
      .where(and(
        eq(walletBucketEntriesTable.householdId, householdId),
        eq(walletBucketEntriesTable.memberId, memberId),
        sql`${walletBucketEntriesTable.kind} NOT IN ('interest', 'daily_interest')`,
      )).orderBy(desc(walletBucketEntriesTable.createdAt), desc(walletBucketEntriesTable.id)).limit(limit),
    ex.execute(sql`
      SELECT to_char(date_trunc('week', created_at AT TIME ZONE ${zone}), 'YYYY-MM-DD') AS week,
        sum(amount_cents)::bigint AS cents, min(created_at) AS "fromAt", max(created_at) AS "lastAt"
      FROM wallet_bucket_entries
      WHERE household_id = ${householdId} AND member_id = ${memberId}
        AND kind IN (${sql.join(INTEREST_KINDS.map(kind => sql`${kind}`), sql`, `)})
      GROUP BY 1 ORDER BY 1 DESC LIMIT ${limit}`),
  ]);
  const iso = (value: unknown) => (value instanceof Date ? value : new Date(String(value))).toISOString();
  const money = (cents: number) => `$${(cents / 100).toFixed(2)}`;
  // A move to Spend and its tax on growth are one line: "Moved $10.40 from
  // Invest · tax on growth $0.10", for what landed ($10.30). (The tax entry
  // is written after its move, so when the move is listed, so is its tax.)
  const moves = new Set(entries.filter(row => row.kind === "from_invest" && row.requestId !== null).map(row => row.requestId));
  const taxOf = new Map(entries.filter(row => row.kind === "tax" && moves.has(row.requestId)).map(row => [row.requestId, -row.cents]));
  const lines: HistoryLine[] = [
    ...wallet.filter(row => !row.linked).map(row => ({
      id: `w${row.id}`, at: row.at.toISOString(), cents: row.cents, bucket: "split" as const, text: row.description,
    })),
    ...entries.filter(row => !(row.kind === "tax" && taxOf.has(row.requestId))).map(row => {
      const tax = row.kind === "from_invest" ? taxOf.get(row.requestId) ?? 0 : 0;
      return {
        id: `e${row.id}`, at: row.at.toISOString(), cents: row.cents - tax,
        bucket: row.bucket as HistoryLine["bucket"],
        text: tax > 0 ? `Moved ${money(row.cents)} from Invest · tax on growth ${money(tax)}`
          : row.kind === "donation" || row.kind === "manual" || row.kind === "year_tax" ? (row.description ?? "") : (ENTRY_TEXT[row.kind] ?? ""),
      };
    }),
    ...(weeks.rows as Array<{ week: string; cents: string | number; fromAt: unknown; lastAt: unknown }>).map(row => ({
      id: `i${row.week}`, at: iso(row.lastAt), cents: Number(row.cents), bucket: "invest" as const,
      text: "Interest", from: iso(row.fromAt),
    })),
  ];
  return lines.sort((a, b) => b.at.localeCompare(a.at) || b.id.localeCompare(a.id)).slice(0, limit);
}

// ── The job: interest, then stars into money ─────────────────────────────────

/** Where the job reports a lot or kid it couldn't do: an error's name and ids only. */
export interface JobLog { warn: (data: object, message: string) => void }

export interface InterestPaid { householdId: number; memberId: number; cents: number; lots: number }

/**
 * No interest is paid on a lot holding more than this ($1,000,000): far past
 * any real allowance, and it keeps every amount well inside a 32-bit integer.
 */
export const INTEREST_CEILING_CENTS = 100_000_000;

/** Lots one job run looks at (the next run, 10 minutes later, takes the rest). */
const LOTS_PER_RUN = 2_000;

/** A lot's daily-interest start in SQL: accrualStart (lib/walletBucketMath.ts), in whole hours like its JS twin. */
const LOT_START = sql`(l.deposited_at + make_interval(hours => l.paid_marks * 720))`;

/**
 * Pays Invest interest for every lot day that ended by the last midnight
 * (UTC), compounding daily (accrueLot), catching up days a stopped server
 * missed (at most MAX_DAYS_PER_RUN a lot per run). Each kid is one
 * transaction with their row and their lots locked: one wallet row for the
 * kid's interest, one entry per lot that earned a whole cent (so interest
 * stays in its lot and unlocks with it), and each lot's days and carried
 * fraction moved on. Two servers or a restart never pay a day twice. Before
 * migration 0137 it pays nothing.
 */
export async function payInterestDue(ex: Executor = db, now = new Date(), log?: JobLog): Promise<InterestPaid[]> {
  if (!(await dailyReady(ex))) return [];
  const until = creditCutoff(now);
  // A lot is due when a day has ended since the last one paid and it held
  // money at some point since then (still does, or changed after it).
  const due = await ex.execute(sql`
    SELECT l.id, l.household_id AS "householdId", l.member_id AS "memberId"
    FROM wallet_invest_lots l
    WHERE ${LOT_START} + make_interval(hours => (l.accrued_days + 1) * 24) <= ${until.toISOString()}::timestamptz
      AND (coalesce((SELECT sum(e.amount_cents) FROM wallet_bucket_entries e WHERE e.lot_id = l.id), 0) > 0
        OR EXISTS (SELECT 1 FROM wallet_bucket_entries e WHERE e.lot_id = l.id AND e.kind NOT IN ('interest', 'daily_interest')
          AND e.created_at > ${LOT_START} + make_interval(hours => l.accrued_days * 24)))
    ORDER BY l.household_id, l.member_id, l.id
    LIMIT ${LOTS_PER_RUN}`);
  const kids = new Map<string, { householdId: number; memberId: number; lotIds: number[] }>();
  for (const row of due.rows as Array<{ id: number; householdId: number; memberId: number }>) {
    const key = `${row.householdId}:${row.memberId}`;
    const kid = kids.get(key) ?? { householdId: Number(row.householdId), memberId: Number(row.memberId), lotIds: [] };
    kid.lotIds.push(Number(row.id));
    kids.set(key, kid);
  }
  const paid: InterestPaid[] = [];
  for (const kid of kids.values()) {
    // One kid's failure never stops the others (or other households).
    try {
      const result = await payKidInterest(ex, kid, until);
      if (result.cents > 0) paid.push({ householdId: kid.householdId, memberId: kid.memberId, cents: result.cents, lots: result.lots });
    } catch (err) {
      if (bucketsMissing(err)) throw err;
      log?.warn({ reason: (err as Error)?.name ?? "unknown", householdId: kid.householdId, memberId: kid.memberId, lots: kid.lotIds.length }, "Interest failed for a kid");
    }
  }
  return paid;
}

async function payKidInterest(
  ex: Executor,
  kid: { householdId: number; memberId: number; lotIds: number[] },
  until: Date,
): Promise<{ cents: number; lots: number }> {
  return ex.transaction(async tx => {
    // The kid's row first (every bucket writer locks it), then the lots.
    await tx.select({ id: familyMembersTable.id }).from(familyMembersTable).where(and(
      eq(familyMembersTable.id, kid.memberId),
      eq(familyMembersTable.householdId, kid.householdId),
    )).for("update");
    const ids = sql.join(kid.lotIds.map(id => sql`${id}`), sql`, `);
    const lotRows = await tx.execute(sql`
      SELECT id, deposited_at AS "depositedAt", paid_marks AS "paidMarks",
        accrued_days AS "accruedDays", interest_carry AS carry
      FROM wallet_invest_lots
      WHERE id IN (${ids}) AND household_id = ${kid.householdId} AND member_id = ${kid.memberId}
      ORDER BY id FOR UPDATE`);
    const lots = (lotRows.rows as Array<{ id: number; depositedAt: unknown; paidMarks: number; accruedDays: number; carry: number }>)
      .map(row => ({
        id: Number(row.id), depositedAt: toDate(row.depositedAt),
        paidMarks: Number(row.paidMarks), accruedDays: Number(row.accruedDays), carry: Number(row.carry),
      }));
    if (!lots.length) return { cents: 0, lots: 0 };
    const entryRows = await tx.select({
      lotId: walletBucketEntriesTable.lotId,
      kind: walletBucketEntriesTable.kind,
      cents: walletBucketEntriesTable.amountCents,
      at: walletBucketEntriesTable.createdAt,
    }).from(walletBucketEntriesTable).where(inArray(walletBucketEntriesTable.lotId, lots.map(lot => lot.id)));
    const { investDailyBp } = await bucketSettings(tx, kid.householdId);
    const results = lots.map(lot => {
      const mine = entryRows.filter(row => row.lotId === lot.id);
      const changes: LotChange[] = mine.filter(row => !INTEREST_KINDS.includes(row.kind)).map(row => ({ cents: row.cents, at: row.at }));
      // Interest already in the lot is all for earlier days (old marks, or days up to accruedDays).
      const interestCents = mine.filter(row => INTEREST_KINDS.includes(row.kind)).reduce((sum, row) => sum + row.cents, 0);
      const accrued = accrueLot({
        start: accrualStart(lot), accruedDays: lot.accruedDays, carry: lot.carry, bp: investDailyBp,
        changes, interestCents, until, ceiling: INTEREST_CEILING_CENTS,
      });
      return { lot, ...accrued };
    }).filter(result => result.days > result.lot.accruedDays);
    const total = results.reduce((sum, result) => sum + result.cents, 0);
    const base = { householdId: kid.householdId, memberId: kid.memberId, createdBy: "interest" };
    if (total > 0) {
      const [wallet] = await tx.insert(walletTransactionsTable).values({
        ...base, amountCents: total, type: "interest", description: `Interest (${dailyPct(investDailyBp)}% a day)`,
      }).returning({ id: walletTransactionsTable.id });
      for (const result of results) {
        if (result.cents <= 0) continue;
        // `mark` is the lot's last day this entry pays: unique per lot, so a day is never paid twice.
        await tx.insert(walletBucketEntriesTable).values({
          ...base, bucket: "invest", amountCents: result.cents, kind: "daily_interest", lotId: result.lot.id,
          mark: result.days, walletTransactionId: wallet.id,
        });
      }
    }
    for (const result of results) {
      await tx.execute(sql`UPDATE wallet_invest_lots SET accrued_days = ${result.days}, interest_carry = ${result.carry} WHERE id = ${result.lot.id}`);
    }
    return { cents: total, lots: results.filter(result => result.cents > 0).length };
  });
}

function toDate(value: unknown): Date {
  return value instanceof Date ? value : new Date(String(value));
}

export interface StarsConverted { householdId: number; memberId: number; points: number; cents: number }

/**
 * Stars from a chore checked off this recently aren't turned into money yet:
 * the wall screen can still Undo that chore (kioskChoreUndo's 15 s window),
 * and the Undo takes the stars back, which would leave stars negative with
 * the money kept. A little longer than the window, for clock slack.
 */
export const RECENT_CHORE_STARS_MS = 20_000;

/** Chore stars earned after `since`: not yet safe to turn into money. */
async function recentChoreStars(ex: Executor, householdId: number, memberId: number, since: Date): Promise<number> {
  const [row] = await ex.select({
    total: sql<string>`coalesce(sum(${pointTransactionsTable.points}), 0)`,
  }).from(pointTransactionsTable).where(and(
    eq(pointTransactionsTable.householdId, householdId),
    eq(pointTransactionsTable.memberId, memberId),
    eq(pointTransactionsTable.type, "chore"),
    sql`${pointTransactionsTable.createdAt} > ${since.toISOString()}::timestamptz`,
  ));
  return Number(row?.total ?? 0);
}

/**
 * Turns stars into money at the level a parent set (every N stars), for one
 * household or every household that set one. Only the stars a kid could
 * spend (balance less waiting reward asks), only whole steps of N, only when
 * stars have a dollar value. The kid's row is locked while it's worked out,
 * so two runs can't both convert the same stars.
 */
export async function convertStarsAuto(ex: Executor = db, householdId?: number, now = new Date(), log?: JobLog): Promise<StarsConverted[]> {
  const households = await ex.select({
    householdId: walletBucketSettingsTable.householdId,
    every: walletBucketSettingsTable.starsEvery,
  }).from(walletBucketSettingsTable)
    .innerJoin(householdPointSettingsTable, eq(householdPointSettingsTable.householdId, walletBucketSettingsTable.householdId))
    .where(and(
      isNotNull(walletBucketSettingsTable.starsEvery),
      isNotNull(householdPointSettingsTable.centsPerPoint),
      ...(householdId === undefined ? [] : [eq(walletBucketSettingsTable.householdId, householdId)]),
    ));
  const done: StarsConverted[] = [];
  for (const household of households) {
    const kids = await childrenOf(ex, household.householdId);
    for (const kid of kids) {
      // One kid's failure never stops the others (or other households).
      try {
        const moved = await ex.transaction(async tx => {
          const child = await findChild(tx, household.householdId, kid.id, true);
          if (!child) return null;
          // Re-read inside the lock: the setting may have changed meanwhile.
          const settings = await bucketSettings(tx, household.householdId);
          if (!(await centsPerPoint(tx, household.householdId))) return null;
          const available = (await balanceOf(tx, household.householdId, child.id))
            - (await pendingTotalOf(tx, household.householdId, child.id)).total
            - (await recentChoreStars(tx, household.householdId, child.id, new Date(now.getTime() - RECENT_CHORE_STARS_MS)));
          const points = starsToConvert(available, settings.starsEvery);
          if (!points) return null;
          const result = await movePointsToWallet(tx, { householdId: household.householdId, memberId: child.id, points, createdBy: "auto-stars" });
          return result.kind === "ok" ? { points: result.points, cents: result.cents } : null;
        });
        if (moved) done.push({ householdId: household.householdId, memberId: kid.id, ...moved });
      } catch (err) {
        if (bucketsMissing(err)) throw err;
        log?.warn({ reason: (err as Error)?.name ?? "unknown", householdId: household.householdId, memberId: kid.id }, "Stars into money failed for a kid");
      }
    }
  }
  return done;
}

/**
 * Whether the wall screen shows Kids → Money: buckets are switched on
 * (migration 0131) and the household uses wallets (a kid has wallet history,
 * or stars have a dollar value). Never throws.
 */
export async function moneyShown(householdId: number, ex: Executor = db): Promise<boolean> {
  try {
    if (!(await bucketsReady(ex))) return false;
    const result = await ex.execute(sql`
      SELECT EXISTS (SELECT 1 FROM wallet_transactions WHERE household_id = ${householdId})
        OR EXISTS (SELECT 1 FROM household_point_settings WHERE household_id = ${householdId} AND cents_per_point IS NOT NULL) AS shown`);
    return (result.rows[0] as { shown?: boolean } | undefined)?.shown === true;
  } catch {
    return false;
  }
}
