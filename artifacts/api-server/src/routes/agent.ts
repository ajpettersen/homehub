/**
 * Routes only the owner's assistant calls, with its API key
 * (lib/agentAuth.ts): the endpoint list (/agent/docs) and what changed since
 * a time (/agent/changes). Everything else it uses is the app's own routes.
 */
import { Router } from "express";
import { and, eq, inArray } from "drizzle-orm";
import { db, familyMembersTable, todoItemsTable, todoListsTable, workoutsTable } from "@workspace/db";
import { getApprovedHouseholdScope } from "../middlewares/requireApprovedHousehold";
import { requireAgentKey } from "../lib/agentAuth";
import { AGENT_DOCS } from "../lib/agentDocs";
import {
  AgentSyncNeedsMigration,
  CHANGES_DEFAULT_LIMIT,
  CHANGES_MAX_DAYS,
  CHANGES_MAX_LIMIT,
  decodeCursor,
  encodeCursor,
  listChanges,
  loadDeletions,
  parseSince,
  pruneDeletions,
} from "../lib/agentSync";
import { formatWorkout } from "./workouts";
import { fetchFormattedTask } from "./maintenance";

const router = Router();

router.get("/agent/docs", requireAgentKey, (_req, res) => {
  res.setHeader("Cache-Control", "no-store");
  res.json(AGENT_DOCS);
});

router.get("/agent/changes", requireAgentKey, async (req, res) => {
  const since = parseSince(req.query.since);
  if (since === "missing" || since === "bad") {
    res.status(400).json({ error: "since must be an ISO time with a zone, like 2026-12-14T08:00:00Z" });
    return;
  }
  if (since === "too_old") {
    res.status(400).json({ error: `since can be at most ${CHANGES_MAX_DAYS} days ago. For a full copy, read the list endpoints instead.` });
    return;
  }
  const cursor = decodeCursor(req.query.cursor);
  if (cursor === "bad") {
    res.status(400).json({ error: "cursor isn't one this endpoint gave out" });
    return;
  }
  const rawLimit = req.query.limit === undefined ? CHANGES_DEFAULT_LIMIT : Number(req.query.limit);
  if (!Number.isInteger(rawLimit) || rawLimit < 1 || rawLimit > CHANGES_MAX_LIMIT) {
    res.status(400).json({ error: `limit must be 1 to ${CHANGES_MAX_LIMIT}` });
    return;
  }
  const timeZone = typeof req.query.timezone === "string" ? req.query.timezone : "UTC";
  try {
    Intl.DateTimeFormat(undefined, { timeZone });
  } catch {
    res.status(400).json({ error: "Invalid timezone" });
    return;
  }

  try {
    const scope = getApprovedHouseholdScope(res);
    const syncedAt = new Date();
    void pruneDeletions(scope.householdId);
    const page = await listChanges({
      householdId: scope.householdId,
      propertyIds: scope.propertyIds,
      since,
      cursor,
      limit: rawLimit,
    });
    const idsOf = (kind: string) => page.rows.filter(row => row.kind === kind).map(row => row.id);
    const changedAt = new Map(page.rows.map(row => [`${row.kind}:${row.id}`, row.changedAt]));

    // Each row read fresh. One deleted since the page was listed is left
    // out; its deletion shows on a later page.
    const workoutIds = idsOf("workout");
    const workoutRows = workoutIds.length
      ? await db.select({ workout: workoutsTable }).from(workoutsTable)
        .innerJoin(familyMembersTable, eq(workoutsTable.memberId, familyMembersTable.id))
        .where(and(inArray(workoutsTable.id, workoutIds), eq(familyMembersTable.householdId, scope.householdId)))
      : [];
    const workouts = await Promise.all(workoutRows.map(async ({ workout }) => ({
      ...(await formatWorkout(workout, true)),
      updatedAt: changedAt.get(`workout:${workout.id}`),
    })));

    const maintenanceTasks = (await Promise.all(idsOf("maintenance_task").map(async id => {
      const task = await fetchFormattedTask(id, timeZone);
      return task ? { ...task, updatedAt: changedAt.get(`maintenance_task:${id}`) } : null;
    }))).filter(task => task !== null);

    const listIds = idsOf("todo_list");
    const lists = listIds.length
      ? await db.select().from(todoListsTable)
        .where(and(inArray(todoListsTable.id, listIds), eq(todoListsTable.householdId, scope.householdId)))
      : [];
    const todoLists = lists.map(list => ({
      id: String(list.id),
      name: list.name,
      assigneeId: list.assigneeId ? String(list.assigneeId) : null,
      propertyId: list.propertyId ? String(list.propertyId) : null,
      createdAt: list.createdAt.toISOString(),
      updatedAt: changedAt.get(`todo_list:${list.id}`),
    }));

    const itemIds = idsOf("todo_item");
    const items = itemIds.length
      ? await db.select({ item: todoItemsTable }).from(todoItemsTable)
        .innerJoin(todoListsTable, eq(todoItemsTable.listId, todoListsTable.id))
        .where(and(inArray(todoItemsTable.id, itemIds), eq(todoListsTable.householdId, scope.householdId)))
      : [];
    const todoItems = items.map(({ item }) => ({
      id: String(item.id),
      listId: String(item.listId),
      content: item.content,
      completed: item.completed,
      dueDate: item.dueDate ?? null,
      assigneeId: item.assigneeId ? String(item.assigneeId) : null,
      createdAt: item.createdAt.toISOString(),
      updatedAt: changedAt.get(`todo_item:${item.id}`),
    }));

    const deleted = (await loadDeletions(scope.householdId, idsOf("deleted"))).map(row => ({
      kind: row.kind,
      id: String(row.recordId),
      externalId: row.externalId,
      deletedAt: row.deletedAt,
    }));

    const last = page.rows[page.rows.length - 1];
    res.setHeader("Cache-Control", "no-store");
    res.json({
      since: since.toISOString(),
      syncedAt: syncedAt.toISOString(),
      // Ask again from here when nextCursor is null. A minute's overlap
      // catches writes that were still committing; dedupe by kind and id.
      nextSince: new Date(syncedAt.valueOf() - 60_000).toISOString(),
      nextCursor: page.hasMore && last ? encodeCursor(last) : null,
      workouts,
      maintenanceTasks,
      todoLists,
      todoItems,
      deleted,
    });
  } catch (err) {
    if (err instanceof AgentSyncNeedsMigration) {
      res.status(503).json({ error: "Changes aren't set up on this server yet. Try again after the next update." });
      return;
    }
    req.log.error({ errName: (err as Error)?.name }, "Failed to list changes for the API key");
    res.status(500).json({ error: "Internal server error" });
  }
});

export default router;
