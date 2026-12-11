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
  NOTE_MAX,
  adjustPoints,
  approveRewardRequest,
  childPointSummaries,
  declineRewardRequest,
  parseRewardFields,
  pointHistory,
  redeemReward,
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
    canTakeBack: row.type === "chore" && !reversed.has(row.id),
  };
}

function formatReward(row: typeof rewardsTable.$inferSelect) {
  return { id: String(row.id), title: row.title, cost: row.cost };
}

function formatRequest(row: typeof rewardRequestsTable.$inferSelect, memberName: string | null) {
  return {
    id: String(row.id),
    memberId: String(row.memberId),
    memberName: memberName ?? "",
    rewardId: row.rewardId === null ? null : String(row.rewardId),
    title: row.title,
    cost: row.cost,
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
      error: `Not enough points: ${result.available} available, ${result.cost} needed.`,
    });
  } else {
    res.json(formatRequest(result.request, memberName));
  }
}

// Kids' points are family business: a cleaner account sees none.
function familyOnly(res: Response) {
  const scope = getApprovedHouseholdScope(res);
  return scope.role === "family" ? scope : null;
}

router.get("/points", async (req, res) => {
  const scope = familyOnly(res);
  if (!scope) {
    res.json({ kids: [], rewards: [], pendingRequests: [] });
    return;
  }
  try {
    const [kids, rewards, requests] = await Promise.all([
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
    ]);
    res.json({
      kids: kids.map(kid => ({ ...kid, memberId: String(kid.memberId) })),
      rewards: rewards.map(formatReward),
      pendingRequests: requests.map(row => formatRequest(row.request, row.memberName)),
    });
  } catch (err) {
    req.log.error({ err }, "Failed to load points");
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
    const reversed = await reversedIds(db, scope.householdId, rows.filter(row => row.type === "chore").map(row => row.id));
    res.json(rows.map(row => formatTransaction(row, reversed)));
  } catch (err) {
    req.log.error({ err }, "Failed to load point history");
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
    res.status(400).json({ error: `Points must be a whole number, not 0, up to ${ADJUSTMENT_MAX} either way` });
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
    res.status(201).json(formatTransaction(result.transaction, new Set()));
  } catch (err) {
    req.log.error({ err }, "Failed to adjust points");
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
      res.status(409).json({ error: "Those points were already taken back." });
      return;
    }
    res.json({ points: result.points, reopened: result.reopened });
  } catch (err) {
    req.log.error({ err }, "Failed to take back chore points");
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
  try {
    const [created] = await db.insert(rewardsTable).values({
      householdId: scope.householdId,
      title: parsed.title,
      cost: parsed.cost,
      createdBy: scope.clerkId,
    }).returning();
    res.status(201).json(formatReward(created));
  } catch (err) {
    req.log.error({ err }, "Failed to create reward");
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
  try {
    // Waiting requests keep the title and cost they were made with.
    const [updated] = await db.update(rewardsTable)
      .set({ title: parsed.title, cost: parsed.cost })
      .where(and(eq(rewardsTable.id, id), eq(rewardsTable.householdId, scope.householdId)))
      .returning();
    if (!updated) {
      res.status(404).json({ error: "Not found" });
      return;
    }
    res.json(formatReward(updated));
  } catch (err) {
    req.log.error({ err }, "Failed to update reward");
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
    req.log.error({ err }, "Failed to delete reward");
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
    sendDecision(res, result);
  } catch (err) {
    req.log.error({ err }, "Failed to redeem reward");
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
    sendDecision(res, await approveRewardRequest(db, {
      householdId: scope.householdId, requestId, decidedBy: scope.clerkId,
    }));
  } catch (err) {
    req.log.error({ err }, "Failed to approve reward request");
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
    req.log.error({ err }, "Failed to decline reward request");
    res.status(500).json({ error: "Internal server error" });
  }
});

export default router;
