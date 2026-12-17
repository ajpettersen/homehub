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
 *   can't go below zero. Interest is one entry per lot per 30-day mark
 *   (unique index), so a restart or two servers never pay twice.
 * - Stars become money only at the household's value per star, never out of
 *   stars held by waiting reward asks.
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
  BUCKET_DEFAULTS,
  MAX_MARKS_PER_RUN,
  checkSplit,
  interestFor,
  investView,
  markAt,
  marksDue,
  matchFor,
  starsToConvert,
  takeFromLots,
  type BucketSettings,
  type LotNow,
  type SplitInput,
} from "./walletBucketMath";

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

/** Cents moved out of a kid's Spend at the wall in the 24 hours before `now` (like Give stars), leaving out undone moves. */
export async function movedAtWallRecently(ex: Executor, householdId: number, memberId: number, now?: Date): Promise<number> {
  const result = await ex.execute(sql`
    SELECT coalesce(-sum(e.amount_cents), 0)::bigint AS cents
    FROM wallet_screen_splits s
    JOIN wallet_bucket_entries e ON e.split_id = s.id AND e.kind = 'from_spend'
    WHERE s.household_id = ${householdId} AND s.member_id = ${memberId}
      AND s.source = 'spend' AND s.undone_at IS NULL
      AND s.created_at > ${dbTime(now)} - make_interval(secs => ${WALL_MOVE_WINDOW_MS / 1000})`);
  return Number((result.rows[0] as { cents?: string | number } | undefined)?.cents ?? 0);
}

export async function bucketSettings(ex: Executor, householdId: number): Promise<BucketSettings> {
  const [row] = await ex.select().from(walletBucketSettingsTable)
    .where(eq(walletBucketSettingsTable.householdId, householdId)).limit(1);
  if (!row) return { ...BUCKET_DEFAULTS };
  return {
    investRatePct: row.investRatePct,
    investLockDays: row.investLockDays,
    giveMatchPct: row.giveMatchPct,
    starsEvery: row.starsEvery,
  };
}

export async function saveBucketSettings(ex: Executor, householdId: number, settings: BucketSettings, updatedBy: string) {
  const values = { ...settings, updatedBy, updatedAt: new Date() };
  await ex.insert(walletBucketSettingsTable)
    .values({ householdId, ...values })
    .onConflictDoUpdate({ target: walletBucketSettingsTable.householdId, set: values });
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
    nextInterestAt: string | null;
  };
  /** Waiting asks to move Invest money to Spend. */
  askedCents: number;
}

/** Every kid's buckets, oldest first. */
export async function kidsBuckets(ex: Executor, householdId: number, now = new Date()): Promise<KidBuckets[]> {
  const kids = await childrenOf(ex, householdId);
  if (!kids.length) return [];
  const ids = kids.map(kid => kid.id);
  const [balances, lots, asks] = await Promise.all([
    balancesFor(ex, householdId, ids),
    lotsFor(ex, householdId, ids),
    ex.select({
      memberId: walletInvestRequestsTable.memberId,
      total: sql<string>`coalesce(sum(${walletInvestRequestsTable.amountCents}), 0)`,
    }).from(walletInvestRequestsTable).where(and(
      eq(walletInvestRequestsTable.householdId, householdId),
      inArray(walletInvestRequestsTable.memberId, ids),
      eq(walletInvestRequestsTable.status, "pending"),
    )).groupBy(walletInvestRequestsTable.memberId),
  ]);
  const asked = new Map(asks.map(row => [row.memberId, Number(row.total)]));
  return kids.map(kid => {
    const balance = balances.get(kid.id)!;
    const view = investView(lots.filter(lot => lot.memberId === kid.id), now);
    const askedCents = asked.get(kid.id) ?? 0;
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
        nextInterestAt: view.nextInterestAt?.toISOString() ?? null,
      },
      askedCents,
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
  | { kind: "ok"; memberId: number; total: number; fromSpend: boolean }
  | { kind: "missing" }
  | { kind: "changed" };

/**
 * Takes back a split (or a move from Spend) this screen made moments ago
 * (the route checks the screen and the 15 s, lib/kioskMoneyUndo.ts): the
 * money goes back to To split (or Spend). Only once, only before its match is paid, and only while it is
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
    const parts = await tx.select({
      id: walletBucketEntriesTable.id, bucket: walletBucketEntriesTable.bucket,
      amountCents: walletBucketEntriesTable.amountCents, lotId: walletBucketEntriesTable.lotId,
    }).from(walletBucketEntriesTable)
      .where(and(eq(walletBucketEntriesTable.splitId, row.id), inArray(walletBucketEntriesTable.kind, ["split", "from_spend", "spend_in"])));
    if (!parts.length) return { kind: "changed" } as const;
    const fromSpend = parts.some(part => part.bucket === "spend" && part.amountCents < 0);
    const lastPart = Math.max(...parts.map(part => part.id));
    const [later] = await tx.execute(sql`
      SELECT (EXISTS (SELECT 1 FROM wallet_bucket_entries
                WHERE household_id = ${args.householdId} AND member_id = ${child.id} AND id > ${lastPart})
           OR EXISTS (SELECT 1 FROM wallet_transactions
                WHERE household_id = ${args.householdId} AND member_id = ${child.id} AND amount_cents < 0
                  AND id > ${row.lastWalletId ?? 0})) AS changed`).then(result => result.rows);
    if ((later as { changed?: boolean } | undefined)?.changed) return { kind: "changed" } as const;
    const base = { householdId: args.householdId, memberId: child.id, createdBy: args.createdBy, splitId: row.id };
    for (const part of parts) {
      await tx.insert(walletBucketEntriesTable).values({
        ...base, bucket: part.bucket, amountCents: -part.amountCents, kind: "undo", lotId: part.lotId,
      });
    }
    await tx.update(walletScreenSplitsTable).set({ undoneAt: sql`now()` }).where(eq(walletScreenSplitsTable.id, row.id));
    // What was moved: everything that went into a bucket (a move from Spend
    // also took it out of Spend, which the undo puts back).
    const total = parts.reduce((sum, part) => sum + Math.max(0, part.amountCents), 0);
    return { kind: "ok", memberId: child.id, total, fromSpend } as const;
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

/** Moves `cents` of unlocked Invest money (oldest lots first) to Spend, inside the caller's locked transaction. */
async function moveUnlocked(tx: Executor, args: {
  householdId: number; memberId: number; cents: number; createdBy: string; requestId?: number; now: Date;
}): Promise<boolean> {
  const lots = await lotsFor(tx, args.householdId, [args.memberId]);
  const parts = takeFromLots(lots, args.cents, args.now);
  if (!parts) return false;
  const base = { householdId: args.householdId, memberId: args.memberId, createdBy: args.createdBy };
  for (const part of parts) {
    await tx.insert(walletBucketEntriesTable).values({ ...base, bucket: "invest", amountCents: -part.cents, kind: "to_spend", lotId: part.lotId });
  }
  await tx.insert(walletBucketEntriesTable).values({
    ...base, bucket: "spend", amountCents: args.cents, kind: "from_invest", investRequestId: args.requestId ?? null,
  });
  return true;
}

export type MoveResult = { kind: "ok"; cents: number } | { kind: "missing" } | { kind: "notEnough"; unlocked: number };

/** A parent moves unlocked Invest money to Spend directly. */
export async function moveInvestToSpend(
  ex: Executor,
  args: { householdId: number; memberId: number; cents: number; createdBy: string; now?: Date },
): Promise<MoveResult> {
  const now = args.now ?? new Date();
  return ex.transaction(async tx => {
    const child = await findChild(tx, args.householdId, args.memberId, true);
    if (!child) return { kind: "missing" } as const;
    const moved = await moveUnlocked(tx, { ...args, memberId: child.id, now });
    if (!moved) {
      const view = investView(await lotsFor(tx, args.householdId, [child.id]), now);
      return { kind: "notEnough", unlocked: view.unlocked } as const;
    }
    return { kind: "ok", cents: args.cents } as const;
  });
}

export type DecideAskResult =
  | { kind: "ok"; memberId: number; amountCents: number; status: "approved" | "declined" }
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
    if (args.approve) {
      const moved = await moveUnlocked(tx, {
        householdId: args.householdId, memberId: child.id, cents: request.amountCents,
        createdBy: args.decidedBy, requestId: request.id, now,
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
    return { kind: "ok", memberId: child.id, amountCents: request.amountCents, status } as const;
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

/** Waiting asks to move Invest money to Spend, for the app. */
export async function pendingAsks(ex: Executor, householdId: number) {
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

export interface HistoryLine { id: string; at: string; cents: number; bucket: "split" | "spend" | "invest" | "give"; text: string }

const ENTRY_TEXT: Record<string, string> = {
  opening: "Wallet before buckets",
  split: "Split from To split",
  match: "Matched by Mom & Dad",
  interest: "Interest",
  from_invest: "Moved from Invest",
  to_spend: "Moved to Spend",
  undo: "Undone at the wall screen",
  from_spend: "Moved out of Spend",
  spend_in: "Moved from Spend",
};

/** One kid's recent money, newest first: what came in (To split) and what moved between buckets. */
export async function kidHistory(ex: Executor, householdId: number, memberId: number, limit = 20): Promise<HistoryLine[]> {
  const [wallet, entries] = await Promise.all([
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
    )).orderBy(desc(walletTransactionsTable.createdAt), desc(walletTransactionsTable.id)).limit(limit),
    ex.select({
      id: walletBucketEntriesTable.id,
      at: walletBucketEntriesTable.createdAt,
      cents: walletBucketEntriesTable.amountCents,
      bucket: walletBucketEntriesTable.bucket,
      kind: walletBucketEntriesTable.kind,
      description: walletTransactionsTable.description,
    }).from(walletBucketEntriesTable)
      .leftJoin(walletTransactionsTable, eq(walletTransactionsTable.id, walletBucketEntriesTable.walletTransactionId))
      .where(and(
        eq(walletBucketEntriesTable.householdId, householdId),
        eq(walletBucketEntriesTable.memberId, memberId),
      )).orderBy(desc(walletBucketEntriesTable.createdAt), desc(walletBucketEntriesTable.id)).limit(limit),
  ]);
  const lines: HistoryLine[] = [
    ...wallet.filter(row => !row.linked).map(row => ({
      id: `w${row.id}`, at: row.at.toISOString(), cents: row.cents, bucket: "split" as const, text: row.description,
    })),
    ...entries.map(row => ({
      id: `e${row.id}`, at: row.at.toISOString(), cents: row.cents,
      bucket: row.bucket as HistoryLine["bucket"],
      text: row.kind === "donation" || row.kind === "manual" ? (row.description ?? "") : (ENTRY_TEXT[row.kind] ?? ""),
    })),
  ];
  return lines.sort((a, b) => b.at.localeCompare(a.at) || b.id.localeCompare(a.id)).slice(0, limit);
}

// ── The job: interest, then stars into money ─────────────────────────────────

export interface InterestPaid { householdId: number; memberId: number; cents: number }

/**
 * Pays every lot's interest for 30-day marks that have passed, oldest mark
 * first, catching up marks a stopped server missed. Each lot is paid in its
 * own transaction with the kid's row and the lot locked; the unique
 * (lot, mark) index is the backstop against paying twice.
 */
/** Where the job reports a lot or kid it couldn't do: an error's name and ids only. */
export interface JobLog { warn: (data: object, message: string) => void }

/**
 * No interest is paid on a lot holding more than this ($1,000,000): far past
 * any real allowance, and it keeps every amount well inside a 32-bit integer.
 */
export const INTEREST_CEILING_CENTS = 100_000_000;

export async function payInterestDue(ex: Executor = db, now = new Date(), log?: JobLog): Promise<InterestPaid[]> {
  const due = await ex.select({
    id: walletInvestLotsTable.id,
    householdId: walletInvestLotsTable.householdId,
    memberId: walletInvestLotsTable.memberId,
  }).from(walletInvestLotsTable)
    .where(sql`${walletInvestLotsTable.depositedAt} + make_interval(days => (${walletInvestLotsTable.paidMarks} + 1) * 30) <= ${now.toISOString()}::timestamptz`)
    .orderBy(asc(walletInvestLotsTable.id))
    .limit(500);
  const paid: InterestPaid[] = [];
  for (const lot of due) {
    // One lot's failure never stops the others (or other households).
    try {
      const cents = await payLot(ex, lot, now);
      if (cents > 0) paid.push({ householdId: lot.householdId, memberId: lot.memberId, cents });
    } catch (err) {
      if (bucketsMissing(err)) throw err;
      log?.warn({ reason: (err as Error)?.name ?? "unknown", householdId: lot.householdId, memberId: lot.memberId, lotId: lot.id }, "Interest failed for a lot");
    }
  }
  return paid;
}

async function payLot(ex: Executor, lot: { id: number; householdId: number; memberId: number }, now: Date): Promise<number> {
  return ex.transaction(async tx => {
    // The kid's row first (every bucket writer locks it), then the lot.
    await tx.select({ id: familyMembersTable.id }).from(familyMembersTable).where(and(
      eq(familyMembersTable.id, lot.memberId),
      eq(familyMembersTable.householdId, lot.householdId),
    )).for("update");
    const [row] = await tx.select().from(walletInvestLotsTable)
      .where(eq(walletInvestLotsTable.id, lot.id)).limit(1).for("update");
    if (!row) return 0;
    const upTo = Math.min(marksDue(row.depositedAt, now), row.paidMarks + MAX_MARKS_PER_RUN);
    if (upTo <= row.paidMarks) return 0;
    const { investRatePct } = await bucketSettings(tx, row.householdId);
    let total = 0;
    for (let mark = row.paidMarks + 1; mark <= upTo; mark += 1) {
      const at = markAt(row.depositedAt, mark);
      // What was in the lot at that mark: everything put in or taken out by
      // then, plus the interest of earlier marks (paid late or not).
      const [amount] = await tx.select({
        cents: sql<string>`coalesce(sum(${walletBucketEntriesTable.amountCents}), 0)`,
      }).from(walletBucketEntriesTable).where(and(
        eq(walletBucketEntriesTable.lotId, row.id),
        sql`((${walletBucketEntriesTable.kind} = 'interest' AND ${walletBucketEntriesTable.mark} < ${mark})
          OR (${walletBucketEntriesTable.kind} <> 'interest' AND ${walletBucketEntriesTable.createdAt} <= ${at.toISOString()}::timestamptz))`,
      ));
      const inLot = Number(amount?.cents ?? 0);
      if (inLot > INTEREST_CEILING_CENTS) continue;
      const cents = interestFor(inLot, investRatePct);
      if (cents <= 0) continue;
      const base = { householdId: row.householdId, memberId: row.memberId, createdBy: "interest" };
      const [wallet] = await tx.insert(walletTransactionsTable).values({
        ...base, amountCents: cents, type: "interest", description: `Interest (${investRatePct}% for 30 days)`,
      }).returning({ id: walletTransactionsTable.id });
      await tx.insert(walletBucketEntriesTable).values({
        ...base, bucket: "invest", amountCents: cents, kind: "interest", lotId: row.id, mark, walletTransactionId: wallet.id,
      });
      total += cents;
    }
    await tx.update(walletInvestLotsTable).set({ paidMarks: upTo }).where(eq(walletInvestLotsTable.id, row.id));
    return total;
  });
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
