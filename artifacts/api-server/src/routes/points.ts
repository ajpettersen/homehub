import { recordForAccount } from "../lib/householdActivity";
import { Router, type Response } from "express";
import { and, asc, eq } from "drizzle-orm";
import {
  db,
  familyMembersTable,
  rewardRequestsTable,
  rewardsTable,
  type PointTransaction,
} from "@workspace/db";
import {
  getApprovedHouseholdScope,
  requireApprovedLinkedAdult,
} from "../middlewares/requireApprovedHousehold";
import {
  ADJUSTMENT_MAX,
  CENTS_PER_POINT_MAX,
  NOTE_MAX,
  WALLET_MOVE_MAX,
  adjustPoints,
  canTakeBack,
  centsPerPoint,
  rewardGoals,
  setRewardGoal,
  movePointsToWallet,
  setCentsPerPoint,
  approveRewardRequest,
  childPointSummaries,
  declineRewardRequest,
  parseRewardFields,
  parseRewardWalletCents,
  pointHistory,
  redeemReward,
  updateReward,
  reversedIds,
  takeBackChorePoints,
  type DecideResult,
} from "../lib/chorePoints";

// Chore reward points in the signed-in app. Anyone in the household can look;
// only an approved parent account can change points, rewards or requests.
const router = Router();

function formatTransaction(row: PointTransaction, reversed: Set<number>) {
  return {
    id: String(row.id),
    memberId: String(row.memberId),
    points: row.points,
    type: row.type,
    description: row.description,
    createdAt: row.createdAt.toISOString(),
    canTakeBack: canTakeBack(row) && !reversed.has(row.id),
  };
}

function formatReward(row: typeof rewardsTable.$inferSelect) {
  return { id: String(row.id), title: row.title, cost: row.cost, walletCents: row.walletCents };
}

function formatRequest(row: typeof rewardRequestsTable.$inferSelect, memberName: string | null) {
  return {
    id: String(row.id),
    memberId: String(row.memberId),
    memberName: memberName ?? "",
    rewardId: row.rewardId === null ? null : String(row.rewardId),
    title: row.title,
    cost: row.cost,
    walletCents: row.walletCents,
    status: row.status,
    source: row.source,
    createdAt: row.createdAt.toISOString(),
    decidedAt: row.decidedAt?.toISOString() ?? null,
  };
}

function parseId(value: unknown) {
  const n = Number(value);
  return Number.isInteger(n) && n > 0 ? n : null;
}

function sendDecision(res: Response, result: DecideResult, memberName: string | null = null) {
  if (result.kind === "missing") {
    res.status(404).json({ error: "Not found" });
  } else if (result.kind === "notPending") {
    res.status(409).json({ error: `That request was already ${result.status}.` });
  } else if (result.kind === "notEnough") {
    res.status(409).json({
      error: `Not enough stars: ${result.available} available, ${result.cost} needed.`,
    });
  } else {
    res.json(formatRequest(result.request, memberName));
  }
}

/** What a failure logs: its name and code. A database error's message holds the values (titles, amounts, notes). */
function errorCode(err: unknown) {
  const error = err as { name?: string; code?: string; cause?: { code?: string } } | null;
  return { errorName: error?.name ?? "unknown", errorCode: error?.code ?? error?.cause?.code };
}

/** Activity for the money a reward paid into a kid's wallet (adults only, like every wallet item). */
async function recordRewardMoney(scope: Parameters<typeof recordForAccount>[0], request: typeof rewardRequestsTable.$inferSelect) {
  if (request.walletTransactionId === null || request.walletCents === null) return;
  await recordForAccount(scope, { kind: "wallet.added", subjectMemberId: request.memberId, count: request.walletCents, target: `Reward: ${request.title}` });
}

// Kids' points are family business: a cleaner account sees none.
function familyOnly(res: Response) {
  const scope = getApprovedHouseholdScope(res);
  return scope.role === "family" ? scope : null;
}

router.get("/points", async (req, res) => {
  const scope = familyOnly(res);
  if (!scope) {
    res.json({ kids: [], rewards: [], pendingRequests: [], centsPerPoint: null });
    return;
  }
  try {
    const [kids, rewards, requests, cents, goals] = await Promise.all([
      childPointSummaries(db, scope.householdId),
      db.select().from(rewardsTable)
        .where(eq(rewardsTable.householdId, scope.householdId))
        .orderBy(asc(rewardsTable.cost), asc(rewardsTable.id)),
      db.select({ request: rewardRequestsTable, memberName: familyMembersTable.name })
        .from(rewardRequestsTable)
        .leftJoin(familyMembersTable, eq(rewardRequestsTable.memberId, familyMembersTable.id))
        .where(and(
          eq(rewardRequestsTable.householdId, scope.householdId),
          eq(rewardRequestsTable.status, "pending"),
        ))
        .orderBy(asc(rewardRequestsTable.createdAt)),
      centsPerPoint(db, scope.householdId),
      rewardGoals(db, scope.householdId),
    ]);
    res.json({
      centsPerPoint: cents,
      kids: kids.map(kid => ({ ...kid, memberId: String(kid.memberId), goal: goals.get(kid.memberId) ?? null })),
      rewards: rewards.map(formatReward),
      pendingRequests: requests.map(row => formatRequest(row.request, row.memberName)),
    });
  } catch (err) {
    req.log.error(errorCode(err), "Failed to load points");
    res.status(500).json({ error: "Internal server error" });
  }
});

router.get("/points/:memberId/history", async (req, res) => {
  const scope = familyOnly(res);
  if (!scope) {
    res.json([]);
    return;
  }
  const memberId = parseId(req.params.memberId);
  if (!memberId) {
    res.status(400).json({ error: "Invalid memberId" });
    return;
  }
  try {
    const rows = await pointHistory(db, scope.householdId, memberId);
    const reversed = await reversedIds(db, scope.householdId, rows.filter(canTakeBack).map(row => row.id));
    res.json(rows.map(row => formatTransaction(row, reversed)));
  } catch (err) {
    req.log.error(errorCode(err), "Failed to load point history");
    res.status(500).json({ error: "Internal server error" });
  }
});

// The reward a kid is saving for, from the household's rewards (null clears
// it). Set in the app; the wall screen only shows it. Asking for the reward
// is still an ordinary request a parent approves.
router.put("/points/:memberId/goal", async (req, res) => {
  const scope = requireApprovedLinkedAdult(res);
  if (!scope) return;
  const memberId = parseId(req.params.memberId);
  const raw = req.body?.rewardId;
  const rewardId = raw === null ? null : parseId(raw);
  if (!memberId || (raw !== null && !rewardId)) {
    res.status(400).json({ error: "Pick a reward" });
    return;
  }
  try {
    const result = await setRewardGoal(db, { householdId: scope.householdId, memberId, rewardId, by: scope.clerkId });
    if (result.kind === "missing") {
      res.status(404).json({ error: "That kid or reward isn't in this household." });
      return;
    }
    res.json({ goal: result.goal });
  } catch (err) {
    req.log.error(errorCode(err), "Failed to set reward goal");
    res.status(500).json({ error: "Internal server error" });
  }
});

router.post("/points/:memberId/adjust", async (req, res) => {
  const scope = requireApprovedLinkedAdult(res);
  if (!scope) return;
  const memberId = parseId(req.params.memberId);
  const points = Number(req.body?.points);
  const note = typeof req.body?.note === "string" ? req.body.note.trim().replace(/\s+/g, " ") : "";
  if (!memberId) {
    res.status(400).json({ error: "Invalid memberId" });
    return;
  }
  if (!Number.isInteger(points) || points === 0 || Math.abs(points) > ADJUSTMENT_MAX) {
    res.status(400).json({ error: `Stars must be a whole number, not 0, up to ${ADJUSTMENT_MAX} either way` });
    return;
  }
  if (!note || note.length > NOTE_MAX) {
    res.status(400).json({ error: `Add a short note (up to ${NOTE_MAX} characters)` });
    return;
  }
  try {
    const result = await adjustPoints(db, {
      householdId: scope.householdId, memberId, points, note, createdBy: scope.clerkId,
    });
    if (result.kind === "missing") {
      res.status(404).json({ error: "Child not found" });
      return;
    }
    await recordForAccount(scope, {
      kind: points > 0 ? "points.given" : "points.taken",
      subjectMemberId: memberId,
      count: Math.abs(points),
      target: note,
    });
    res.status(201).json(formatTransaction(result.transaction, new Set()));
  } catch (err) {
    req.log.error(errorCode(err), "Failed to adjust points");
    res.status(500).json({ error: "Internal server error" });
  }
});

// What a point is worth, so a parent can move points into a kid's wallet.
// null turns that off. Money stays a record only.
router.put("/points/value", async (req, res) => {
  const scope = requireApprovedLinkedAdult(res);
  if (!scope) return;
  const raw = req.body?.centsPerPoint;
  const cents = raw === null ? null : Number(raw);
  if (cents !== null && (!Number.isInteger(cents) || cents < 1 || cents > CENTS_PER_POINT_MAX)) {
    res.status(400).json({ error: `A star can be worth 1 to ${CENTS_PER_POINT_MAX} cents, or nothing` });
    return;
  }
  try {
    await setCentsPerPoint(db, scope.householdId, cents, scope.clerkId);
    res.json({ centsPerPoint: cents });
  } catch (err) {
    req.log.error(errorCode(err), "Failed to set point value");
    res.status(500).json({ error: "Internal server error" });
  }
});

router.post("/points/:memberId/to-wallet", async (req, res) => {
  const scope = requireApprovedLinkedAdult(res);
  if (!scope) return;
  const memberId = parseId(req.params.memberId);
  const points = Number(req.body?.points);
  if (!memberId) {
    res.status(400).json({ error: "Invalid memberId" });
    return;
  }
  if (!Number.isInteger(points) || points < 1 || points > WALLET_MOVE_MAX) {
    res.status(400).json({ error: `Move 1 to ${WALLET_MOVE_MAX} stars` });
    return;
  }
  try {
    const result = await movePointsToWallet(db, {
      householdId: scope.householdId, memberId, points, createdBy: scope.clerkId,
    });
    switch (result.kind) {
      case "missing":
        res.status(404).json({ error: "Child not found" });
        return;
      case "noValue":
        res.status(409).json({ error: "Give stars a dollar value first" });
        return;
      case "notEnough":
        res.status(409).json({ error: `Only ${result.available} stars can move right now` });
        return;
      default:
        await recordForAccount(scope, { kind: "wallet.added", subjectMemberId: memberId, count: result.cents, target: `${result.points} points` });
        res.status(201).json({ points: result.points, amountCents: result.cents });
    }
  } catch (err) {
    req.log.error(errorCode(err), "Failed to move points to wallet");
    res.status(500).json({ error: "Internal server error" });
  }
});

router.post("/points/transactions/:id/take-back", async (req, res) => {
  const scope = requireApprovedLinkedAdult(res);
  if (!scope) return;
  const id = parseId(req.params.id);
  if (!id) {
    res.status(400).json({ error: "Invalid id" });
    return;
  }
  try {
    const result = await takeBackChorePoints(db, {
      householdId: scope.householdId, transactionId: id, createdBy: scope.clerkId,
    });
    if (result.kind === "missing") {
      res.status(404).json({ error: "Not found" });
      return;
    }
    if (result.kind === "already") {
      res.status(409).json({ error: "Those stars were already taken back." });
      return;
    }
    res.json({ points: result.points, reopened: result.reopened });
  } catch (err) {
    req.log.error(errorCode(err), "Failed to take back chore points");
    res.status(500).json({ error: "Internal server error" });
  }
});

router.post("/rewards", async (req, res) => {
  const scope = requireApprovedLinkedAdult(res);
  if (!scope) return;
  const parsed = parseRewardFields(req.body?.title, req.body?.cost);
  if (!parsed.ok) {
    res.status(400).json({ error: parsed.error });
    return;
  }
  const money = parseRewardWalletCents(req.body?.walletCents);
  if (!money.ok) {
    res.status(400).json({ error: money.error });
    return;
  }
  try {
    const [created] = await db.insert(rewardsTable).values({
      householdId: scope.householdId,
      title: parsed.title,
      cost: parsed.cost,
      walletCents: money.value ?? null,
      createdBy: scope.clerkId,
    }).returning();
    res.status(201).json(formatReward(created));
  } catch (err) {
    req.log.error(errorCode(err), "Failed to create reward");
    res.status(500).json({ error: "Internal server error" });
  }
});

router.put("/rewards/:id", async (req, res) => {
  const scope = requireApprovedLinkedAdult(res);
  if (!scope) return;
  const id = parseId(req.params.id);
  const parsed = parseRewardFields(req.body?.title, req.body?.cost);
  if (!id) {
    res.status(400).json({ error: "Invalid id" });
    return;
  }
  if (!parsed.ok) {
    res.status(400).json({ error: parsed.error });
    return;
  }
  const money = parseRewardWalletCents(req.body?.walletCents);
  if (!money.ok) {
    res.status(400).json({ error: money.error });
    return;
  }
  try {
    // Leaving walletCents out keeps what the reward already pays.
    const updated = await updateReward(db, {
      householdId: scope.householdId, rewardId: id, title: parsed.title, cost: parsed.cost, walletCents: money.value,
    });
    if (!updated) {
      res.status(404).json({ error: "Not found" });
      return;
    }
    res.json(formatReward(updated));
  } catch (err) {
    req.log.error(errorCode(err), "Failed to update reward");
    res.status(500).json({ error: "Internal server error" });
  }
});

router.delete("/rewards/:id", async (req, res) => {
  const scope = requireApprovedLinkedAdult(res);
  if (!scope) return;
  const id = parseId(req.params.id);
  if (!id) {
    res.status(400).json({ error: "Invalid id" });
    return;
  }
  try {
    // History keeps its own copy of the title; waiting requests stay to be decided.
    const deleted = await db.delete(rewardsTable)
      .where(and(eq(rewardsTable.id, id), eq(rewardsTable.householdId, scope.householdId)))
      .returning({ id: rewardsTable.id });
    if (!deleted.length) {
      res.status(404).json({ error: "Not found" });
      return;
    }
    res.status(204).send();
  } catch (err) {
    req.log.error(errorCode(err), "Failed to delete reward");
    res.status(500).json({ error: "Internal server error" });
  }
});

router.post("/rewards/:id/redeem", async (req, res) => {
  const scope = requireApprovedLinkedAdult(res);
  if (!scope) return;
  const rewardId = parseId(req.params.id);
  const memberId = parseId(req.body?.memberId);
  if (!rewardId || !memberId) {
    res.status(400).json({ error: "Invalid reward or child" });
    return;
  }
  try {
    const result = await redeemReward(db, {
      householdId: scope.householdId, memberId, rewardId, decidedBy: scope.clerkId,
    });
    if (result.kind === "ok") await recordRewardMoney(scope, result.request);
    sendDecision(res, result);
  } catch (err) {
    req.log.error(errorCode(err), "Failed to redeem reward");
    res.status(500).json({ error: "Internal server error" });
  }
});

router.post("/reward-requests/:id/approve", async (req, res) => {
  const scope = requireApprovedLinkedAdult(res);
  if (!scope) return;
  const requestId = parseId(req.params.id);
  if (!requestId) {
    res.status(400).json({ error: "Invalid id" });
    return;
  }
  try {
    const decided = await approveRewardRequest(db, {
      householdId: scope.householdId, requestId, decidedBy: scope.clerkId,
    });
    if (decided.kind === "ok" && !decided.already) {
      await recordForAccount(scope, { kind: "reward.approved", subjectMemberId: decided.request.memberId, target: decided.request.title });
      await recordRewardMoney(scope, decided.request);
    }
    sendDecision(res, decided);
  } catch (err) {
    req.log.error(errorCode(err), "Failed to approve reward request");
    res.status(500).json({ error: "Internal server error" });
  }
});

router.post("/reward-requests/:id/decline", async (req, res) => {
  const scope = requireApprovedLinkedAdult(res);
  if (!scope) return;
  const requestId = parseId(req.params.id);
  if (!requestId) {
    res.status(400).json({ error: "Invalid id" });
    return;
  }
  try {
    sendDecision(res, await declineRewardRequest(db, {
      householdId: scope.householdId, requestId, decidedBy: scope.clerkId,
    }));
  } catch (err) {
    req.log.error(errorCode(err), "Failed to decline reward request");
    res.status(500).json({ error: "Internal server error" });
  }
});

export default router;
