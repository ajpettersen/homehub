/**
 * Chore reward points: a per-kid ledger (`point_transactions`), the rewards
 * parents set up, and kids' requests for them. Points are not money. The one
 * bridge is a parent moving points into a kid's wallet when the household has
 * given points a value (`household_point_settings`): a 'wallet' spend here,
 * linked one-to-one to a 'points' credit in `wallet_transactions`. Money is a
 * record only; nothing is ever paid out.
 *
 * Rules the database and this module keep together:
 * - A chore completion earns its points once (unique chore + occurrence), and
 *   a parent can take that back once (unique `reverses_id`).
 * - A reward request is paid for once (unique `reward_request_id`).
 * - A kid's request, and spending on approval, never takes a balance below
 *   zero. Balance changes that spend run with the kid's family_members row
 *   locked, so two approvals can't both pass the same balance check.
 * - Only a parent can take points back or adjust them, and those may leave a
 *   balance negative on purpose (the parent decided it).
 */
import { and, asc, desc, eq, gt, gte, inArray, isNull, or, sql } from "drizzle-orm";
import {
  db,
  choresTable,
  familyMembersTable,
  householdPointSettingsTable,
  kidRewardGoalsTable,
  walletTransactionsTable,
  pointTransactionsTable,
  rewardRequestsTable,
  rewardsTable,
} from "@workspace/db";
import { kidJobForChore } from "./maintenanceKidJobs";
import { restartGrabWindowIfCopy } from "./choreGrabs";

type Db = typeof db;
type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];
export type Executor = Db | Tx;

export const CHORE_POINTS_MAX = 1000;
/** Most a point can be worth, in cents ($10). */
export const CENTS_PER_POINT_MAX = 1000;
/** Most points one move into a wallet can take. */
export const WALLET_MOVE_MAX = 100_000;

/** Kids oldest first (by birthday), then those with none by name. */
export const KIDS_BY_AGE = [
  sql`${familyMembersTable.birthDate} ASC NULLS LAST`,
  asc(familyMembersTable.name),
  asc(familyMembersTable.id),
];
export const REWARD_COST_MAX = 100_000;
/** The most a money reward can pay into the wallet ($1,000). */
export const REWARD_WALLET_CENTS_MAX = 100_000;
export const ADJUSTMENT_MAX = 100_000;
export const REWARD_TITLE_MAX = 60;
export const NOTE_MAX = 200;
/** Open requests one kid may have waiting at once. */
export const MAX_PENDING_PER_KID = 3;
/** Requests the wall screen may make per household in 24 hours. */
export const SCREEN_REQUESTS_PER_DAY = 20;

export function occurrenceKeyFor(completedAt: Date) {
  // Millisecond time survives a Postgres timestamp round-trip exactly.
  return String(completedAt.getTime());
}

/** A chore's points from a request body: undefined when absent. */
export function parseChorePoints(value: unknown): { ok: true; value: number | undefined } | { ok: false; error: string } {
  if (value === undefined) return { ok: true, value: undefined };
  const n = Number(value);
  if (value === null || value === "" || !Number.isInteger(n) || n < 0 || n > CHORE_POINTS_MAX) {
    return { ok: false, error: `Stars must be a whole number from 0 to ${CHORE_POINTS_MAX}` };
  }
  return { ok: true, value: n };
}

export function parseRewardFields(title: unknown, cost: unknown):
  { ok: true; title: string; cost: number } | { ok: false; error: string } {
  const cleanTitle = typeof title === "string" ? title.trim().replace(/\s+/g, " ") : "";
  if (!cleanTitle || cleanTitle.length > REWARD_TITLE_MAX) {
    return { ok: false, error: `Give the reward a name (up to ${REWARD_TITLE_MAX} characters)` };
  }
  const n = Number(cost);
  if (cost === null || cost === "" || !Number.isInteger(n) || n < 1 || n > REWARD_COST_MAX) {
    return { ok: false, error: `Cost must be a whole number of stars from 1 to ${REWARD_COST_MAX}` };
  }
  return { ok: true, title: cleanTitle, cost: n };
}

/** What a reward pays into the wallet: undefined when absent, null when it isn't money. */
export function parseRewardWalletCents(value: unknown): { ok: true; value: number | null | undefined } | { ok: false; error: string } {
  if (value === undefined || value === null) return { ok: true, value };
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1 || value > REWARD_WALLET_CENTS_MAX) {
    return { ok: false, error: `The dollar amount must be from $0.01 to $${(REWARD_WALLET_CENTS_MAX / 100).toLocaleString("en-US")}` };
  }
  return { ok: true, value };
}

export async function findChild(ex: Executor, householdId: number, memberId: number, lock: boolean) {
  const query = ex.select({ id: familyMembersTable.id, name: familyMembersTable.name })
    .from(familyMembersTable)
    .where(and(
      eq(familyMembersTable.id, memberId),
      eq(familyMembersTable.householdId, householdId),
      eq(familyMembersTable.role, "child"),
    ))
    .limit(1);
  const [child] = lock ? await query.for("update") : await query;
  return child ?? null;
}

export async function balanceOf(ex: Executor, householdId: number, memberId: number) {
  const [row] = await ex.select({
    total: sql<string>`coalesce(sum(${pointTransactionsTable.points}), 0)`,
  }).from(pointTransactionsTable).where(and(
    eq(pointTransactionsTable.householdId, householdId),
    eq(pointTransactionsTable.memberId, memberId),
  ));
  return Number(row?.total ?? 0);
}

export async function pendingTotalOf(ex: Executor, householdId: number, memberId: number) {
  const [row] = await ex.select({
    total: sql<string>`coalesce(sum(${rewardRequestsTable.cost}), 0)`,
    count: sql<string>`count(*)`,
  }).from(rewardRequestsTable).where(and(
    eq(rewardRequestsTable.householdId, householdId),
    eq(rewardRequestsTable.memberId, memberId),
    eq(rewardRequestsTable.status, "pending"),
  ));
  return { total: Number(row?.total ?? 0), count: Number(row?.count ?? 0) };
}

/** Balance and points held by waiting requests, for every child in the household. */
export async function childPointSummaries(ex: Executor, householdId: number) {
  const children = await ex.select({
    id: familyMembersTable.id,
    name: familyMembersTable.name,
    color: familyMembersTable.color,
  }).from(familyMembersTable).where(and(
    eq(familyMembersTable.householdId, householdId),
    eq(familyMembersTable.role, "child"),
  )).orderBy(...KIDS_BY_AGE);
  if (!children.length) return [];
  const ids = children.map(child => child.id);
  const [balances, pending] = await Promise.all([
    ex.select({
      memberId: pointTransactionsTable.memberId,
      total: sql<string>`coalesce(sum(${pointTransactionsTable.points}), 0)`,
    }).from(pointTransactionsTable).where(and(
      eq(pointTransactionsTable.householdId, householdId),
      inArray(pointTransactionsTable.memberId, ids),
    )).groupBy(pointTransactionsTable.memberId),
    ex.select({
      memberId: rewardRequestsTable.memberId,
      total: sql<string>`coalesce(sum(${rewardRequestsTable.cost}), 0)`,
    }).from(rewardRequestsTable).where(and(
      eq(rewardRequestsTable.householdId, householdId),
      inArray(rewardRequestsTable.memberId, ids),
      eq(rewardRequestsTable.status, "pending"),
    )).groupBy(rewardRequestsTable.memberId),
  ]);
  const balanceBy = new Map(balances.map(row => [row.memberId, Number(row.total)]));
  const pendingBy = new Map(pending.map(row => [row.memberId, Number(row.total)]));
  return children.map(child => ({
    memberId: child.id,
    name: child.name,
    color: child.color,
    balance: balanceBy.get(child.id) ?? 0,
    pendingPoints: pendingBy.get(child.id) ?? 0,
  }));
}

/**
 * What each kid earned in the last seven days from chores and routines, for
 * the wall screen's family news: only kids with something. A completion taken
 * back isn't in it, and nothing spent, lost or adjusted is.
 */
export async function starsEarnedLately(ex: Executor, householdId: number): Promise<Array<{ memberId: string; earned: number }>> {
  const rows = await ex.select({
    memberId: pointTransactionsTable.memberId,
    total: sql<string>`sum(${pointTransactionsTable.points})`,
  }).from(pointTransactionsTable).innerJoin(familyMembersTable, eq(familyMembersTable.id, pointTransactionsTable.memberId)).where(and(
    eq(pointTransactionsTable.householdId, householdId),
    eq(familyMembersTable.householdId, householdId),
    eq(familyMembersTable.role, "child"),
    inArray(pointTransactionsTable.type, ["chore", "routine"]),
    sql`${pointTransactionsTable.createdAt} > now() - interval '7 days'`,
    sql`NOT EXISTS (SELECT 1 FROM point_transactions undo WHERE undo.reverses_id = ${pointTransactionsTable.id})`,
  )).groupBy(pointTransactionsTable.memberId);
  return rows.map(row => ({ memberId: String(row.memberId), earned: Number(row.total) }));
}

/**
 * Credits a completed chore's points to its assignee, if the assignee is a
 * child of this household and the chore is worth anything. Safe to call
 * again for the same completion: it then credits nothing. Returns the points
 * credited by this call.
 */
export async function awardChorePoints(
  ex: Executor,
  args: { householdId: number; chore: typeof choresTable.$inferSelect; createdBy: string },
) {
  const { chore, householdId } = args;
  if (!chore.completedAt || chore.points <= 0 || chore.assigneeId === null) return 0;
  const child = await findChild(ex, householdId, chore.assigneeId, false);
  if (!child) return 0;
  const inserted = await ex.insert(pointTransactionsTable).values({
    householdId,
    memberId: child.id,
    points: chore.points,
    type: "chore",
    description: chore.title,
    choreId: chore.id,
    occurrenceKey: occurrenceKeyFor(chore.completedAt),
    createdBy: args.createdBy,
  }).onConflictDoNothing().returning({ id: pointTransactionsTable.id });
  return inserted.length ? chore.points : 0;
}

/** Who gave stars at the wall screen (lib/kioskStars.ts), as `createdBy`. */
export const WALL_SCREEN_BY = "wall-screen";

/**
 * Rows a parent can take back once: chore points, stars given at the wall
 * screen, and what dropping or running out of an up-for-grabs chore cost
 * (lib/choreGrabs.ts; taking that back gives the stars back).
 */
export function canTakeBack(row: { type: string; createdBy: string; points: number }): boolean {
  return row.type === "chore" || row.type === "grab_cost" || (row.type === "adjustment" && row.createdBy === WALL_SCREEN_BY && row.points > 0);
}
function canTakeBackWhere() {
  return or(
    eq(pointTransactionsTable.type, "chore"),
    eq(pointTransactionsTable.type, "grab_cost"),
    and(
      eq(pointTransactionsTable.type, "adjustment"),
      eq(pointTransactionsTable.createdBy, WALL_SCREEN_BY),
      gt(pointTransactionsTable.points, 0),
    ),
  );
}

/**
 * A parent takes back the points from one chore completion, or from stars
 * given at the wall screen (recorded as 'chore_undo' all the same) ("that wasn't
 * really done"). If that completion is still the chore's current one and the
 * chore isn't paid, the chore reopens too (a kid's up-for-grabs copy then gets
 * a fresh 24 hours, unless it's the screen's own Undo). Taking back a
 * 'grab_cost' gives those stars back (a positive 'chore_undo'). Taking back
 * twice does nothing more the second time.
 */
export async function takeBackChorePoints(
  ex: Executor,
  args: { householdId: number; transactionId: number; createdBy: string },
) {
  return ex.transaction(async tx => {
    const [original] = await tx.select().from(pointTransactionsTable).where(and(
      eq(pointTransactionsTable.id, args.transactionId),
      eq(pointTransactionsTable.householdId, args.householdId),
      canTakeBackWhere(),
    )).limit(1).for("update");
    if (!original) return { kind: "missing" } as const;
    const inserted = await tx.insert(pointTransactionsTable).values({
      householdId: original.householdId,
      memberId: original.memberId,
      points: -original.points,
      type: "chore_undo",
      description: original.description,
      choreId: original.choreId,
      occurrenceKey: original.occurrenceKey,
      reversesId: original.id,
      createdBy: args.createdBy,
    }).onConflictDoNothing().returning({ id: pointTransactionsTable.id });
    if (!inserted.length) return { kind: "already" } as const;

    let reopened = false;
    // Only a chore's own stars reopen it: a 'grab_cost' row's chore id is the posting (lib/choreGrabs.ts),
    // which must never be touched (its key, "grab:<copy id>", wouldn't match a check-off anyway).
    if (original.type === "chore" && original.choreId !== null && original.occurrenceKey !== null) {
      const [chore] = await tx.select().from(choresTable)
        .where(eq(choresTable.id, original.choreId)).limit(1).for("update");
      if (
        chore &&
        chore.rewardCents === 0 &&
        chore.status === "approved" &&
        chore.completedAt &&
        occurrenceKeyFor(chore.completedAt) === original.occurrenceKey &&
        // A kids' maintenance job marked its task done when it was approved, and the next job is out already.
        !await kidJobForChore(tx, chore.id)
      ) {
        await tx.update(choresTable).set({
          status: "open",
          completedAt: null,
          completedBy: null,
          completionNote: null,
        }).where(eq(choresTable.id, chore.id));
        reopened = true;
        // A parent said it wasn't really done: the kid gets a fresh 24 hours. The screen's own Undo
        // (seconds after the check-off) leaves the copy's 24 hours as they were.
        if (args.createdBy !== WALL_SCREEN_BY) await restartGrabWindowIfCopy(tx, chore, original.householdId);
      }
    }
    return { kind: "ok", points: original.points, reopened } as const;
  });
}

export async function adjustPoints(
  ex: Executor,
  args: { householdId: number; memberId: number; points: number; note: string; createdBy: string },
) {
  const child = await findChild(ex, args.householdId, args.memberId, false);
  if (!child) return { kind: "missing" } as const;
  const [row] = await ex.insert(pointTransactionsTable).values({
    householdId: args.householdId,
    memberId: child.id,
    points: args.points,
    type: "adjustment",
    description: args.note,
    createdBy: args.createdBy,
  }).returning();
  return { kind: "ok", transaction: row } as const;
}

export type RequestRewardResult =
  | { kind: "ok"; request: typeof rewardRequestsTable.$inferSelect; already: boolean }
  | { kind: "missing" }
  | { kind: "notEnough"; available: number; cost: number }
  | { kind: "tooManyPending" }
  | { kind: "dailyLimit" };

/**
 * A kid asks for a reward. Spends nothing. Refused unless the kid's balance,
 * less what their other waiting requests would spend, covers it, so approving
 * every waiting request can't take the balance below zero.
 */
export async function requestReward(
  ex: Executor,
  args: { householdId: number; memberId: number; rewardId: number; source: "screen" | "app" },
): Promise<RequestRewardResult> {
  return ex.transaction(async tx => {
    const child = await findChild(tx, args.householdId, args.memberId, true);
    if (!child) return { kind: "missing" };
    const [reward] = await tx.select().from(rewardsTable).where(and(
      eq(rewardsTable.id, args.rewardId),
      eq(rewardsTable.householdId, args.householdId),
    )).limit(1);
    if (!reward) return { kind: "missing" };

    const [existing] = await tx.select().from(rewardRequestsTable).where(and(
      eq(rewardRequestsTable.memberId, child.id),
      eq(rewardRequestsTable.rewardId, reward.id),
      eq(rewardRequestsTable.status, "pending"),
    )).limit(1);
    if (existing) return { kind: "ok", request: existing, already: true };

    const pending = await pendingTotalOf(tx, args.householdId, child.id);
    if (pending.count >= MAX_PENDING_PER_KID) return { kind: "tooManyPending" };
    if (args.source === "screen") {
      const [recent] = await tx.select({ count: sql<string>`count(*)` }).from(rewardRequestsTable).where(and(
        eq(rewardRequestsTable.householdId, args.householdId),
        eq(rewardRequestsTable.source, "screen"),
        gte(rewardRequestsTable.createdAt, new Date(Date.now() - 24 * 60 * 60 * 1000)),
      ));
      if (Number(recent?.count ?? 0) >= SCREEN_REQUESTS_PER_DAY) return { kind: "dailyLimit" };
    }
    const available = (await balanceOf(tx, args.householdId, child.id)) - pending.total;
    if (available < reward.cost) return { kind: "notEnough", available: Math.max(0, available), cost: reward.cost };

    const [request] = await tx.insert(rewardRequestsTable).values({
      householdId: args.householdId,
      memberId: child.id,
      rewardId: reward.id,
      title: reward.title,
      cost: reward.cost,
      walletCents: reward.walletCents,
      status: "pending",
      source: args.source,
    }).returning();
    return { kind: "ok", request, already: false };
  });
}

export type DecideResult =
  // `already`: it was approved before, so nothing was spent or paid this time.
  | { kind: "ok"; request: typeof rewardRequestsTable.$inferSelect; already?: boolean }
  | { kind: "missing" }
  | { kind: "notPending"; status: string }
  | { kind: "notEnough"; available: number; cost: number };

/**
 * A money reward's dollars go into the kid's wallet as "points" money (stars
 * turned into money, so it counts as earned) and land in To split. Runs in
 * the transaction that spends the stars, with the kid's row locked. Returns
 * the wallet row, or null for a reward that isn't money.
 */
async function payRewardMoney(
  tx: Executor,
  args: { householdId: number; memberId: number; title: string; walletCents: number | null; createdBy: string },
): Promise<number | null> {
  if (!args.walletCents) return null;
  const [wallet] = await tx.insert(walletTransactionsTable).values({
    householdId: args.householdId,
    memberId: args.memberId,
    amountCents: args.walletCents,
    type: "points",
    description: `Reward: ${args.title}`,
    createdBy: args.createdBy,
  }).returning({ id: walletTransactionsTable.id });
  return wallet.id;
}

/** A parent approves a waiting request: the points are spent now, once, and a money reward is paid. */
export async function approveRewardRequest(
  ex: Executor,
  args: { householdId: number; requestId: number; decidedBy: string },
): Promise<DecideResult> {
  return ex.transaction(async tx => {
    const [request] = await tx.select().from(rewardRequestsTable).where(and(
      eq(rewardRequestsTable.id, args.requestId),
      eq(rewardRequestsTable.householdId, args.householdId),
    )).limit(1).for("update");
    if (!request) return { kind: "missing" };
    if (request.status === "approved") return { kind: "ok", request, already: true };
    if (request.status !== "pending") return { kind: "notPending", status: request.status };
    const child = await findChild(tx, args.householdId, request.memberId, true);
    if (!child) return { kind: "missing" };
    const balance = await balanceOf(tx, args.householdId, child.id);
    if (balance < request.cost) return { kind: "notEnough", available: Math.max(0, balance), cost: request.cost };
    await tx.insert(pointTransactionsTable).values({
      householdId: args.householdId,
      memberId: child.id,
      points: -request.cost,
      type: "reward",
      description: request.title,
      rewardRequestId: request.id,
      createdBy: args.decidedBy,
    }).onConflictDoNothing();
    const [updated] = await tx.update(rewardRequestsTable).set({
      status: "approved",
      decidedAt: new Date(),
      decidedBy: args.decidedBy,
      walletTransactionId: await payRewardMoney(tx, { householdId: args.householdId, memberId: child.id, title: request.title, walletCents: request.walletCents, createdBy: args.decidedBy }),
    }).where(eq(rewardRequestsTable.id, request.id)).returning();
    return { kind: "ok", request: updated };
  });
}

export async function declineRewardRequest(
  ex: Executor,
  args: { householdId: number; requestId: number; decidedBy: string },
): Promise<DecideResult> {
  const [updated] = await ex.update(rewardRequestsTable).set({
    status: "declined",
    decidedAt: new Date(),
    decidedBy: args.decidedBy,
  }).where(and(
    eq(rewardRequestsTable.id, args.requestId),
    eq(rewardRequestsTable.householdId, args.householdId),
    eq(rewardRequestsTable.status, "pending"),
  )).returning();
  if (updated) return { kind: "ok", request: updated };
  const [existing] = await ex.select({ status: rewardRequestsTable.status }).from(rewardRequestsTable).where(and(
    eq(rewardRequestsTable.id, args.requestId),
    eq(rewardRequestsTable.householdId, args.householdId),
  )).limit(1);
  return existing ? { kind: "notPending", status: existing.status } : { kind: "missing" };
}

/**
 * A parent edits a reward. Waiting requests keep the title, cost and dollars
 * they were asked with, except that one asked for before the reward was money
 * takes the new amount: otherwise approving it would spend the stars and pay
 * nothing. `walletCents` undefined leaves the amount as it is.
 */
export async function updateReward(
  ex: Executor,
  args: { householdId: number; rewardId: number; title: string; cost: number; walletCents: number | null | undefined },
): Promise<typeof rewardsTable.$inferSelect | null> {
  return ex.transaction(async tx => {
    const [updated] = await tx.update(rewardsTable)
      .set({ title: args.title, cost: args.cost, ...(args.walletCents === undefined ? {} : { walletCents: args.walletCents }) })
      .where(and(eq(rewardsTable.id, args.rewardId), eq(rewardsTable.householdId, args.householdId)))
      .returning();
    if (!updated) return null;
    if (args.walletCents) {
      await tx.update(rewardRequestsTable).set({ walletCents: args.walletCents }).where(and(
        eq(rewardRequestsTable.householdId, args.householdId),
        eq(rewardRequestsTable.rewardId, updated.id),
        eq(rewardRequestsTable.status, "pending"),
        isNull(rewardRequestsTable.walletCents),
      ));
    }
    return updated;
  });
}

/** A parent gives a reward straight away, spending the points now. */
export async function redeemReward(
  ex: Executor,
  args: { householdId: number; memberId: number; rewardId: number; decidedBy: string },
): Promise<DecideResult> {
  return ex.transaction(async tx => {
    const child = await findChild(tx, args.householdId, args.memberId, true);
    if (!child) return { kind: "missing" };
    const [reward] = await tx.select().from(rewardsTable).where(and(
      eq(rewardsTable.id, args.rewardId),
      eq(rewardsTable.householdId, args.householdId),
    )).limit(1);
    if (!reward) return { kind: "missing" };
    const balance = await balanceOf(tx, args.householdId, child.id);
    if (balance < reward.cost) return { kind: "notEnough", available: Math.max(0, balance), cost: reward.cost };
    const now = new Date();
    const [request] = await tx.insert(rewardRequestsTable).values({
      householdId: args.householdId,
      memberId: child.id,
      rewardId: reward.id,
      title: reward.title,
      cost: reward.cost,
      walletCents: reward.walletCents,
      walletTransactionId: await payRewardMoney(tx, { householdId: args.householdId, memberId: child.id, title: reward.title, walletCents: reward.walletCents, createdBy: args.decidedBy }),
      status: "approved",
      source: "app",
      decidedAt: now,
      decidedBy: args.decidedBy,
    }).returning();
    await tx.insert(pointTransactionsTable).values({
      householdId: args.householdId,
      memberId: child.id,
      points: -reward.cost,
      type: "reward",
      description: reward.title,
      rewardRequestId: request.id,
      createdBy: args.decidedBy,
    });
    return { kind: "ok", request };
  });
}

export interface RewardGoal { rewardId: string; title: string; cost: number }

/** Each kid's reward goal (what they're saving for), by member id. */
export async function rewardGoals(ex: Executor, householdId: number): Promise<Map<number, RewardGoal>> {
  const rows = await ex.select({
    memberId: kidRewardGoalsTable.memberId,
    rewardId: rewardsTable.id,
    title: rewardsTable.title,
    cost: rewardsTable.cost,
  }).from(kidRewardGoalsTable)
    .innerJoin(rewardsTable, and(eq(rewardsTable.id, kidRewardGoalsTable.rewardId), eq(rewardsTable.householdId, householdId)))
    .where(eq(kidRewardGoalsTable.householdId, householdId));
  return new Map(rows.map(row => [row.memberId, { rewardId: String(row.rewardId), title: row.title, cost: row.cost }]));
}

/**
 * Sets (or with `rewardId` null, clears) the reward a kid is saving for.
 * Only a kid of this household, and only one of this household's rewards.
 */
export async function setRewardGoal(
  ex: Executor,
  args: { householdId: number; memberId: number; rewardId: number | null; by: string },
): Promise<{ kind: "ok"; goal: RewardGoal | null } | { kind: "missing" }> {
  const child = await findChild(ex, args.householdId, args.memberId, false);
  if (!child) return { kind: "missing" };
  if (args.rewardId === null) {
    await ex.delete(kidRewardGoalsTable).where(and(
      eq(kidRewardGoalsTable.memberId, child.id),
      eq(kidRewardGoalsTable.householdId, args.householdId),
    ));
    return { kind: "ok", goal: null };
  }
  const [reward] = await ex.select().from(rewardsTable).where(and(
    eq(rewardsTable.id, args.rewardId),
    eq(rewardsTable.householdId, args.householdId),
  )).limit(1);
  if (!reward) return { kind: "missing" };
  await ex.insert(kidRewardGoalsTable).values({ memberId: child.id, householdId: args.householdId, rewardId: reward.id, setBy: args.by })
    .onConflictDoUpdate({ target: kidRewardGoalsTable.memberId, set: { rewardId: reward.id, setBy: args.by, setAt: new Date() } });
  return { kind: "ok", goal: { rewardId: String(reward.id), title: reward.title, cost: reward.cost } };
}

/**
 * What the wall screen shows: each kid's balance and what they could still
 * ask for (balance less waiting requests), what they're saving for, and the
 * household's rewards.
 */
export async function kioskPoints(householdId: number) {
  // Balances are the points bar itself; rewards and goals are extras, so one of
  // them failing (a missing table, a slow query) never takes the bar down.
  const [kids, rewards, goals] = await Promise.all([
    childPointSummaries(db, householdId),
    db.select({ id: rewardsTable.id, title: rewardsTable.title, cost: rewardsTable.cost })
      .from(rewardsTable)
      .where(eq(rewardsTable.householdId, householdId))
      .orderBy(rewardsTable.cost, rewardsTable.id)
      .limit(50)
      .catch(err => { console.warn("Wall screen rewards didn't load", (err as Error)?.name); return []; }),
    rewardGoals(db, householdId)
      .catch(err => { console.warn("Wall screen reward goals didn't load", (err as Error)?.name); return new Map<number, RewardGoal>(); }),
  ]);
  return {
    kids: kids.map(kid => ({
      memberId: String(kid.memberId),
      name: kid.name,
      color: kid.color,
      balance: kid.balance,
      available: Math.max(0, kid.balance - kid.pendingPoints),
      waiting: kid.pendingPoints > 0,
      goal: goals.get(kid.memberId) ?? null,
    })),
    rewards: rewards.map(reward => ({ id: String(reward.id), title: reward.title, cost: reward.cost })),
  };
}

export async function pointHistory(ex: Executor, householdId: number, memberId: number, limit = 50) {
  return ex.select().from(pointTransactionsTable).where(and(
    eq(pointTransactionsTable.householdId, householdId),
    eq(pointTransactionsTable.memberId, memberId),
  )).orderBy(desc(pointTransactionsTable.createdAt), desc(pointTransactionsTable.id)).limit(limit);
}

/** Ids of chore rows already taken back, so the app can hide their Take back button. */
export async function reversedIds(ex: Executor, householdId: number, ids: number[]) {
  if (!ids.length) return new Set<number>();
  const rows = await ex.select({ reversesId: pointTransactionsTable.reversesId })
    .from(pointTransactionsTable)
    .where(and(
      eq(pointTransactionsTable.householdId, householdId),
      inArray(pointTransactionsTable.reversesId, ids),
    ));
  return new Set(rows.map(row => row.reversesId!));
}

/** What a point is worth in the household, in cents; null = no money value. */
export async function centsPerPoint(ex: Executor, householdId: number): Promise<number | null> {
  const [row] = await ex.select({ cents: householdPointSettingsTable.centsPerPoint })
    .from(householdPointSettingsTable)
    .where(eq(householdPointSettingsTable.householdId, householdId))
    .limit(1);
  return row?.cents ?? null;
}

export async function setCentsPerPoint(ex: Executor, householdId: number, cents: number | null, updatedBy: string) {
  await ex.insert(householdPointSettingsTable)
    .values({ householdId, centsPerPoint: cents, updatedBy })
    .onConflictDoUpdate({
      target: householdPointSettingsTable.householdId,
      set: { centsPerPoint: cents, updatedBy, updatedAt: new Date() },
    });
}

export type MoveToWalletResult =
  | { kind: "ok"; points: number; cents: number; walletTransactionId: number }
  | { kind: "missing" }
  | { kind: "noValue" }
  | { kind: "notEnough"; available: number };

/**
 * A parent moves `points` of a kid's points into their wallet, at the
 * household's value per point. Refused unless the kid's balance, less points
 * held by waiting reward requests, covers it, so it never leaves a request
 * unpayable. Runs with the kid's row locked, like reward approvals.
 */
export async function movePointsToWallet(
  ex: Executor,
  args: { householdId: number; memberId: number; points: number; createdBy: string },
): Promise<MoveToWalletResult> {
  return ex.transaction(async tx => {
    const child = await findChild(tx, args.householdId, args.memberId, true);
    if (!child) return { kind: "missing" } as const;
    const cents = await centsPerPoint(tx, args.householdId);
    if (!cents) return { kind: "noValue" } as const;
    const balance = await balanceOf(tx, args.householdId, child.id);
    const pending = await pendingTotalOf(tx, args.householdId, child.id);
    const available = balance - pending.total;
    if (args.points > available) return { kind: "notEnough", available: Math.max(0, available) } as const;
    const amountCents = args.points * cents;
    const dollars = (amountCents / 100).toFixed(2);
    const [wallet] = await tx.insert(walletTransactionsTable).values({
      householdId: args.householdId,
      memberId: child.id,
      amountCents,
      type: "points",
      description: `${args.points} stars moved to wallet`,
      createdBy: args.createdBy,
    }).returning({ id: walletTransactionsTable.id });
    await tx.insert(pointTransactionsTable).values({
      householdId: args.householdId,
      memberId: child.id,
      points: -args.points,
      type: "wallet",
      description: "Moved to wallet ($" + dollars + ")",
      walletTransactionId: wallet.id,
      createdBy: args.createdBy,
    });
    return { kind: "ok", points: args.points, cents: amountCents, walletTransactionId: wallet.id } as const;
  });
}
