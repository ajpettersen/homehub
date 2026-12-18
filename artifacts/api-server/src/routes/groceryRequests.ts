import { recordForAccount } from "../lib/householdActivity";
import { Router } from "express";
import { and, asc, eq } from "drizzle-orm";
import { db, familyMembersTable, groceryRequestsTable } from "@workspace/db";
import { getApprovedHouseholdScope, requireApprovedLinkedAdult } from "../middlewares/requireApprovedHousehold";
import { approveGroceryRequest, declineGroceryRequest } from "../lib/kidScreenRequests";
import { groceryItemKey } from "../lib/groceryItemKey";
import { groceryAskerSources } from "../lib/voiceAskerMarks";

// Grocery requests kids made at the wall screen. Anyone in the family can see
// what's waiting; only a parent approves one onto a real list or declines it.
const router = Router();

function parseId(value: unknown) {
  const id = Number(value);
  return Number.isInteger(id) && id > 0 ? id : null;
}

router.get("/grocery-requests", async (req, res) => {
  const scope = getApprovedHouseholdScope(res);
  if (scope.role !== "family") {
    res.json([]);
    return;
  }
  try {
    const rows = await db.select({ request: groceryRequestsTable, memberName: familyMembersTable.name })
      .from(groceryRequestsTable)
      .leftJoin(familyMembersTable, eq(groceryRequestsTable.memberId, familyMembersTable.id))
      .where(and(
        eq(groceryRequestsTable.householdId, scope.householdId),
        eq(groceryRequestsTable.status, "pending"),
      ))
      .orderBy(asc(groceryRequestsTable.createdAt))
      .limit(100);
    // How a voice ask's asker was known (migration 0135; empty before it): Kitchen shows a guess as "(by voice)".
    const sources = await groceryAskerSources(scope.householdId, rows.map(({ request }) => request.id));
    res.json(rows.map(({ request, memberName }) => ({
      id: String(request.id),
      // No member: said at the wall screen without a name (migration 0116).
      memberId: request.memberId === null ? "" : String(request.memberId),
      memberName: request.memberId === null ? "Wall screen" : memberName ?? "",
      ...(request.memberId !== null && sources.get(request.id) ? { askerSource: sources.get(request.id) } : {}),
      text: request.text,
      // Asks with the same key are one item: the app shows them as one row.
      itemKey: groceryItemKey(request.text),
      createdAt: request.createdAt.toISOString(),
    })));
  } catch (err) {
    req.log.error({ err }, "Failed to list grocery requests");
    res.status(500).json({ error: "Internal server error" });
  }
});

router.post("/grocery-requests/:id/approve", async (req, res) => {
  const scope = requireApprovedLinkedAdult(res);
  if (!scope) return;
  const id = parseId(req.params.id);
  const listId = parseId(req.body?.listId);
  if (!id || !listId) {
    res.status(400).json({ error: "Pick a grocery list" });
    return;
  }
  try {
    const [adult] = await db.select({ name: familyMembersTable.name }).from(familyMembersTable)
      .where(eq(familyMembersTable.id, scope.linkedFamilyMemberId!)).limit(1);
    const result = await approveGroceryRequest({
      householdId: scope.householdId,
      propertyIds: scope.propertyIds,
      requestId: id,
      listId,
      decidedBy: scope.clerkId,
      addedBy: adult?.name ?? "Parent",
    });
    if (result.kind === "missing") {
      res.status(404).json({ error: "Not found" });
      return;
    }
    if (result.kind === "notPending") {
      res.status(409).json({ error: "Someone already decided that one" });
      return;
    }
    if (result.kind === "noList") {
      res.status(400).json({ error: "That grocery list isn't available" });
      return;
    }
    await recordForAccount(scope, { kind: "grocery.added", target: result.request.text, groupKey: `list:${result.request.listId}` });
    res.json({ id: String(result.request.id), status: result.request.status, alsoApproved: result.alsoApproved });
  } catch (err) {
    req.log.error({ err }, "Failed to approve grocery request");
    res.status(500).json({ error: "Internal server error" });
  }
});

router.post("/grocery-requests/:id/decline", async (req, res) => {
  const scope = requireApprovedLinkedAdult(res);
  if (!scope) return;
  const id = parseId(req.params.id);
  if (!id) {
    res.status(400).json({ error: "Invalid id" });
    return;
  }
  try {
    const result = await declineGroceryRequest({ householdId: scope.householdId, requestId: id, decidedBy: scope.clerkId });
    if (result.kind !== "ok") {
      res.status(409).json({ error: "Someone already decided that one" });
      return;
    }
    res.json({ id: String(result.request.id), status: result.request.status });
  } catch (err) {
    req.log.error({ err }, "Failed to decline grocery request");
    res.status(500).json({ error: "Internal server error" });
  }
});

export default router;
