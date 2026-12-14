import { Router } from "express";
import { db } from "@workspace/db";
import { maintenanceTasksTable, propertiesTable, familyMembersTable } from "@workspace/db";
import { and, eq, inArray, sql } from "drizzle-orm";
import { getApprovedHouseholdScope } from "../middlewares/requireApprovedHousehold";
import {
  canonicalizeMaintenanceTitle,
  parseIncludeCompletedQuery,
} from "../lib/maintenanceCanonicalization";
import {
  getMaintenanceCatalogItem,
  inferMaintenanceCatalogKey,
} from "../lib/maintenanceCatalog";
import {
  addMaintenanceDays,
  dateInMaintenanceTimeZone,
  getNextAnchoredMaintenanceDate,
  isDateOnly,
  resolveMaintenanceTimeZone,
} from "../lib/maintenanceDates";
import { cleanSupplyCount, recordSupplyCount } from "../lib/maintenanceSupplies";
import { recordForAccount } from "../lib/householdActivity";
import {
  AgentSyncNeedsMigration,
  EXTERNAL_ID_FORBIDDEN,
  EXTERNAL_ID_RULE,
  ExternalIdTaken,
  mayWriteExternalIds,
  cleanExternalId,
  externalIdsFor,
  findByExternalId,
  setExternalId,
} from "../lib/agentSync";

const router = Router();

function isValidFrequencyDays(value: unknown): value is number {
  return typeof value === "number" &&
    Number.isFinite(value) &&
    Number.isInteger(value) &&
    value >= 1 &&
    value <= 3650;
}

/**
 * Validates an optional assignee id: it must be a family member of the scope's
 * household. Returns { ok: true, value } (null when unassigned) or an error status.
 */
async function resolveAssigneeId(
  rawAssigneeId: unknown,
  householdId: number,
): Promise<{ ok: true; value: number | null } | { ok: false; status: 400 | 403 }> {
  if (rawAssigneeId === undefined || rawAssigneeId === null || rawAssigneeId === "") {
    return { ok: true, value: null };
  }
  const assigneeId = Number(rawAssigneeId);
  if (!Number.isInteger(assigneeId)) {
    return { ok: false, status: 400 };
  }
  const [member] = await db
    .select({ id: familyMembersTable.id })
    .from(familyMembersTable)
    .where(and(
      eq(familyMembersTable.id, assigneeId),
      eq(familyMembersTable.householdId, householdId),
    ))
    .limit(1);
  if (!member) {
    return { ok: false, status: 403 };
  }
  return { ok: true, value: assigneeId };
}

/** Answers for an external id problem; false when the error is something else. */
function externalIdError(res: any, err: unknown): boolean {
  if (err instanceof ExternalIdTaken) {
    res.status(409).json({ error: "That externalId is already used by another maintenance task" });
    return true;
  }
  if (err instanceof AgentSyncNeedsMigration) {
    res.status(503).json({ error: "External ids aren't set up on this server yet. Try again after the next update." });
    return true;
  }
  return false;
}

/** Re-reads one task with its property and assignee joined, formatted for the API. */
export async function fetchFormattedTask(id: number, timeZone = "UTC") {
  const rows = await db
    .select({
      task: maintenanceTasksTable,
      propertyName: propertiesTable.name,
      assigneeName: familyMembersTable.name,
      assigneeColor: familyMembersTable.color,
    })
    .from(maintenanceTasksTable)
    .leftJoin(propertiesTable, eq(maintenanceTasksTable.propertyId, propertiesTable.id))
    .leftJoin(familyMembersTable, eq(maintenanceTasksTable.assigneeId, familyMembersTable.id))
    .where(eq(maintenanceTasksTable.id, id));
  if (!rows.length) return null;
  const externalIds = await externalIdsFor("maintenance_task", [id]);
  return formatTask(rows[0].task, rows[0].propertyName ?? "", rows[0].assigneeName, rows[0].assigneeColor, timeZone, externalIds.get(id) ?? null);
}

function formatTask(
  task: typeof maintenanceTasksTable.$inferSelect,
  propertyName: string,
  assigneeName: string | null = null,
  assigneeColor: string | null = null,
  timeZone = "UTC",
  externalId: string | null = null,
) {
  const today = dateInMaintenanceTimeZone(timeZone);
  const sevenDaysStr = addMaintenanceDays(today, 7);
  // nextDueDate is the authoritative first occurrence as well as subsequent
  // occurrences. Do not turn a future client-supplied start date into today.
  const effectiveNextDueDate = task.nextDueDate;

  const isOverdue = effectiveNextDueDate < today;
  const isDueSoon = !isOverdue && effectiveNextDueDate <= sevenDaysStr;

  return {
    id: String(task.id),
    title: task.title,
    canonicalKey: task.canonicalKey ?? null,
    description: task.description ?? null,
    propertyId: String(task.propertyId),
    propertyName,
    category: task.category,
    assigneeId: task.assigneeId ? String(task.assigneeId) : null,
    assigneeName: task.assigneeId ? assigneeName : null,
    assigneeColor: task.assigneeId ? assigneeColor : null,
    frequencyDays: task.frequencyDays ?? null,
    scheduleType: task.scheduleType,
    isCompleted: task.isCompleted,
    isCleanerTask: task.isCleanerTask,
    startDate: task.startDate ?? null,
    lastCompletedAt: task.lastCompletedAt?.toISOString() ?? null,
    lastCompletedBy: task.lastCompletedBy ?? null,
    nextDueDate: effectiveNextDueDate,
    isOverdue,
    isDueSoon,
    externalId,
  };
}

router.get("/maintenance-tasks", async (req, res) => {
  try {
    const scope = getApprovedHouseholdScope(res);
    const { propertyId, includeCompleted, timezone } = req.query;
    const timeZone = resolveMaintenanceTimeZone(timezone);
    if (!timeZone) {
      res.status(400).json({ error: "Invalid timezone" });
      return;
    }
    const completedQuery = parseIncludeCompletedQuery(includeCompleted);
    if (!completedQuery.ok) {
      res.status(400).json({ error: "includeCompleted must be true or false" });
      return;
    }
    if (scope.propertyIds.length === 0) {
      res.json([]);
      return;
    }

    // ?externalId= looks one task up by the assistant's own id (0 or 1 results).
    let onlyTaskId: number | null = null;
    if (req.query.externalId !== undefined) {
      const externalId = cleanExternalId(req.query.externalId);
      if (typeof externalId !== "string") {
        res.status(400).json({ error: EXTERNAL_ID_RULE });
        return;
      }
      onlyTaskId = await findByExternalId(scope.householdId, "maintenance_task", externalId);
      if (onlyTaskId === null) {
        res.json([]);
        return;
      }
    }

    let scopedPropertyIds = scope.propertyIds;
    if (propertyId !== undefined) {
      const requested = Number(propertyId);
      if (!Number.isInteger(requested)) {
        res.status(400).json({ error: "Invalid propertyId" });
        return;
      }
      if (!scope.propertyIds.includes(requested)) {
        res.status(403).json({ error: "Unauthorized property" });
        return;
      }
      scopedPropertyIds = [requested];
    }

    const rows = await db
      .select({
        task: maintenanceTasksTable,
        propertyName: propertiesTable.name,
        assigneeName: familyMembersTable.name,
        assigneeColor: familyMembersTable.color,
      })
      .from(maintenanceTasksTable)
      .leftJoin(propertiesTable, eq(maintenanceTasksTable.propertyId, propertiesTable.id))
      .leftJoin(familyMembersTable, eq(maintenanceTasksTable.assigneeId, familyMembersTable.id))
      .where(and(
        inArray(maintenanceTasksTable.propertyId, scopedPropertyIds),
        ...(onlyTaskId !== null ? [eq(maintenanceTasksTable.id, onlyTaskId)] : []),
      ))
      .orderBy(maintenanceTasksTable.nextDueDate);

    // Looking one up by external id finds it even when it's a finished one-off.
    const filtered = completedQuery.includeCompleted || onlyTaskId !== null
      ? rows
      : rows.filter(({ task }) => !(task.scheduleType === "one-time" && task.isCompleted));

    const externalIds = await externalIdsFor("maintenance_task", filtered.map(r => r.task.id));
    res.json(filtered.map((r) => formatTask(r.task, r.propertyName ?? "", r.assigneeName, r.assigneeColor, timeZone, externalIds.get(r.task.id) ?? null)));
  } catch (err) {
    if (externalIdError(res, err)) return;
    req.log.error({ err }, "Failed to get maintenance tasks");
    res.status(500).json({ error: "Internal server error" });
  }
});

router.get("/maintenance-tasks/by-external-id/:externalId", async (req, res) => {
  try {
    const scope = getApprovedHouseholdScope(res);
    const externalId = cleanExternalId(req.params.externalId);
    if (typeof externalId !== "string") {
      res.status(400).json({ error: EXTERNAL_ID_RULE });
      return;
    }
    const timeZone = resolveMaintenanceTimeZone(req.query.timezone);
    if (!timeZone) {
      res.status(400).json({ error: "Invalid timezone" });
      return;
    }
    const taskId = await findByExternalId(scope.householdId, "maintenance_task", externalId);
    const [task] = taskId === null || scope.propertyIds.length === 0 ? [] : await db
      .select({ id: maintenanceTasksTable.id })
      .from(maintenanceTasksTable)
      .where(and(eq(maintenanceTasksTable.id, taskId), inArray(maintenanceTasksTable.propertyId, scope.propertyIds)))
      .limit(1);
    if (!task) {
      res.status(404).json({ error: "Not found" });
      return;
    }
    res.json(await fetchFormattedTask(task.id, timeZone));
  } catch (err) {
    if (externalIdError(res, err)) return;
    req.log.error({ err }, "Failed to find a maintenance task by external id");
    res.status(500).json({ error: "Internal server error" });
  }
});

router.post("/maintenance-tasks", async (req, res) => {
  try {
    const scope = getApprovedHouseholdScope(res);
    const { title, description, propertyId, category, assigneeId, frequencyDays, scheduleType, startDate, nextDueDate, isCleanerTask, canonicalKey, timezone } = req.body;
    const timeZone = resolveMaintenanceTimeZone(timezone);
    if (!timeZone) {
      res.status(400).json({ error: "Invalid timezone" });
      return;
    }
    const effectiveScheduleType = scheduleType ?? "recurring";
    const externalId = cleanExternalId(req.body?.externalId);
    if (externalId === false) {
      res.status(400).json({ error: EXTERNAL_ID_RULE });
      return;
    }
    if (externalId !== undefined && !mayWriteExternalIds(req, scope)) {
      res.status(403).json({ error: EXTERNAL_ID_FORBIDDEN });
      return;
    }
    if (!title || typeof title !== "string" || !propertyId || !category) {
      res.status(400).json({ error: "title, propertyId, and category are required" });
      return;
    }

    const propertyIdNum = Number(propertyId);
    if (!Number.isInteger(propertyIdNum)) {
      res.status(400).json({ error: "Invalid propertyId" });
      return;
    }
    if (!scope.propertyIds.includes(propertyIdNum)) {
      res.status(403).json({ error: "Unauthorized property" });
      return;
    }

    if (effectiveScheduleType !== "recurring" && effectiveScheduleType !== "one-time") {
      res.status(400).json({ error: "scheduleType must be recurring or one-time" });
      return;
    }

    const freq = effectiveScheduleType === "recurring" ? frequencyDays : null;
    if (effectiveScheduleType === "recurring" && !isValidFrequencyDays(freq)) {
      res.status(400).json({ error: "A recurring task needs a repeat interval from 1 to 3650 days" });
      return;
    }
    if (effectiveScheduleType === "one-time" && !nextDueDate) {
      res.status(400).json({ error: "A one-time task needs a due date" });
      return;
    }

    const assignee = await resolveAssigneeId(assigneeId, scope.householdId);
    if (!assignee.ok) {
      res.status(assignee.status).json({
        error: assignee.status === 400 ? "Invalid assigneeId" : "Assignee not accessible",
      });
      return;
    }

    if (startDate !== undefined && startDate !== null && !isDateOnly(startDate)) {
      res.status(400).json({ error: "startDate must be a calendar date" });
      return;
    }
    const inferredKey = inferMaintenanceCatalogKey(title);
    const catalogItem = canonicalKey === undefined || canonicalKey === null || canonicalKey === ""
      ? (inferredKey ? getMaintenanceCatalogItem(inferredKey) : undefined)
      : getMaintenanceCatalogItem(canonicalKey);
    if (canonicalKey !== undefined && canonicalKey !== null && canonicalKey !== "" && !catalogItem) {
      res.status(400).json({ error: "Invalid canonicalKey" });
      return;
    }
    if (catalogItem && effectiveScheduleType !== "recurring") {
      res.status(400).json({ error: "canonicalKey is only valid for recurring tasks" });
      return;
    }

    const resolvedNextDueDate = effectiveScheduleType === "recurring"
      ? (startDate ?? dateInMaintenanceTimeZone(timeZone))
      : nextDueDate;

    // Catalog identity owns its persisted defaults. This prevents a caller
    // (including an AI client) from redefining what a controlled key means.
    const persistedTitle = catalogItem?.title ?? title;
    const persistedCategory = catalogItem?.category ?? category;
    const persistedFrequency = catalogItem ? catalogItem.frequencyDays : freq;
    const canonicalTitle = canonicalizeMaintenanceTitle(persistedTitle);
    if (!canonicalTitle) {
      res.status(400).json({ error: "title is required" });
      return;
    }
    const task = await db.transaction(async (tx) => {
      // Serialize title checks for this property so concurrent retries cannot
      // create equivalent maintenance tasks.
      await tx.execute(sql`SELECT pg_advisory_xact_lock(${propertyIdNum})`);
      const existing = await tx
        .select({ title: maintenanceTasksTable.title, canonicalKey: maintenanceTasksTable.canonicalKey, scheduleType: maintenanceTasksTable.scheduleType })
        .from(maintenanceTasksTable)
        .where(eq(maintenanceTasksTable.propertyId, propertyIdNum));
       if (existing.some(candidate =>
         canonicalizeMaintenanceTitle(candidate.title) === canonicalTitle ||
         (catalogItem && candidate.scheduleType === "recurring" &&
           (candidate.canonicalKey === catalogItem.key || inferMaintenanceCatalogKey(candidate.title) === catalogItem.key))
       )) {
        return null;
      }
      const [created] = await tx
        .insert(maintenanceTasksTable)
        .values({
          title: persistedTitle,
          canonicalKey: catalogItem?.key ?? null,
          description: description ?? null,
          propertyId: propertyIdNum,
          category: persistedCategory,
          assigneeId: assignee.value,
          frequencyDays: persistedFrequency,
          scheduleType: effectiveScheduleType,
          isCompleted: false,
          isCleanerTask: isCleanerTask === true,
          startDate: effectiveScheduleType === "recurring" ? startDate ?? null : null,
          nextDueDate: resolvedNextDueDate,
        })
        .returning();
      if (externalId) await setExternalId(tx, scope.householdId, "maintenance_task", created.id, externalId);
      return created;
    });
    if (!task) {
      res.status(409).json({ error: "A maintenance task with that title already exists for this property" });
      return;
    }

    res.status(201).json(await fetchFormattedTask(task.id));
  } catch (err) {
    if (externalIdError(res, err)) return;
    req.log.error({ err }, "Failed to create maintenance task");
    res.status(500).json({ error: "Internal server error" });
  }
});

router.put("/maintenance-tasks/:id", async (req, res) => {
  try {
    const scope = getApprovedHouseholdScope(res);
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) {
      res.status(400).json({ error: "Invalid id" });
      return;
    }
    if (scope.propertyIds.length === 0) {
      res.status(404).json({ error: "Not found" });
      return;
    }
    const { title, description, propertyId, category, assigneeId, frequencyDays, scheduleType, startDate, nextDueDate, isCleanerTask, timezone } = req.body;
    const timeZone = resolveMaintenanceTimeZone(timezone);
    if (!timeZone) {
      res.status(400).json({ error: "Invalid timezone" });
      return;
    }
    const externalId = cleanExternalId(req.body?.externalId);
    if (externalId === false) {
      res.status(400).json({ error: EXTERNAL_ID_RULE });
      return;
    }
    if (externalId !== undefined && !mayWriteExternalIds(req, scope)) {
      res.status(403).json({ error: EXTERNAL_ID_FORBIDDEN });
      return;
    }

    const [existing] = await db
      .select()
      .from(maintenanceTasksTable)
      .where(and(
        eq(maintenanceTasksTable.id, id),
        inArray(maintenanceTasksTable.propertyId, scope.propertyIds),
      ))
      .limit(1);
    if (!existing) {
      res.status(404).json({ error: "Not found" });
      return;
    }

    // A property change, if supplied, must target an authorized property.
    let propertyIdNum: number | undefined;
    if (propertyId !== undefined) {
      propertyIdNum = Number(propertyId);
      if (!Number.isInteger(propertyIdNum)) {
        res.status(400).json({ error: "Invalid propertyId" });
        return;
      }
      if (!scope.propertyIds.includes(propertyIdNum)) {
        res.status(403).json({ error: "Unauthorized property" });
        return;
      }
    }

    const effectiveScheduleType = scheduleType ?? existing.scheduleType;
    if (effectiveScheduleType !== "recurring" && effectiveScheduleType !== "one-time") {
      res.status(400).json({ error: "scheduleType must be recurring or one-time" });
      return;
    }

    // An assignee change, if supplied, must reference a member of this household.
    let resolvedAssigneeId: number | null | undefined;
    if (assigneeId !== undefined) {
      const assignee = await resolveAssigneeId(assigneeId, scope.householdId);
      if (!assignee.ok) {
        res.status(assignee.status).json({
          error: assignee.status === 400 ? "Invalid assigneeId" : "Assignee not accessible",
        });
        return;
      }
      resolvedAssigneeId = assignee.value;
    }

    let effectiveFrequencyDays: number | null = null;
    if (effectiveScheduleType === "recurring") {
      // Omitted frequency keeps the established recurrence interval. Supplied
      // values are intentionally not coerced from strings or other values.
      const candidateFrequency = frequencyDays !== undefined ? frequencyDays : existing.frequencyDays;
      if (!isValidFrequencyDays(candidateFrequency)) {
        res.status(400).json({ error: "A recurring task needs a repeat interval from 1 to 3650 days" });
        return;
      }
      effectiveFrequencyDays = candidateFrequency;
    }

    const effectiveStartDate = effectiveScheduleType === "recurring"
      ? (startDate !== undefined ? startDate : existing.startDate)
      : null;
    let resolvedNextDueDate = nextDueDate;
    if (
      effectiveScheduleType === "recurring" &&
      nextDueDate === undefined &&
      (startDate !== undefined || frequencyDays !== undefined || scheduleType === "recurring")
    ) {
      if (effectiveStartDate) {
        const comparisonDate = dateInMaintenanceTimeZone(timeZone);
        resolvedNextDueDate = getNextAnchoredMaintenanceDate(
          effectiveStartDate,
          effectiveFrequencyDays!,
          comparisonDate,
        );
      }
    }
    if (effectiveScheduleType === "one-time" && !resolvedNextDueDate) {
      resolvedNextDueDate = existing.nextDueDate;
    }

    const changes = {
      ...(title !== undefined && { title }),
      ...(description !== undefined && { description: description ?? null }),
      ...(propertyIdNum !== undefined && { propertyId: propertyIdNum }),
      ...(category !== undefined && { category }),
      ...(resolvedAssigneeId !== undefined && { assigneeId: resolvedAssigneeId }),
      frequencyDays: effectiveFrequencyDays,
      scheduleType: effectiveScheduleType,
      startDate: effectiveStartDate ?? null,
      ...(resolvedNextDueDate !== undefined && { nextDueDate: resolvedNextDueDate }),
      ...(scheduleType !== undefined && { isCompleted: false }),
      ...(isCleanerTask !== undefined && { isCleanerTask: Boolean(isCleanerTask) }),
    };
    await db.transaction(async (tx) => {
      await tx
        .update(maintenanceTasksTable)
        .set(changes)
        .where(and(
          eq(maintenanceTasksTable.id, id),
          inArray(maintenanceTasksTable.propertyId, scope.propertyIds),
        ));
      if (externalId !== undefined) await setExternalId(tx, scope.householdId, "maintenance_task", id, externalId);
    });

    const formatted = await fetchFormattedTask(id);
    if (!formatted) {
      res.status(404).json({ error: "Not found" });
      return;
    }
    res.json(formatted);
  } catch (err) {
    if (externalIdError(res, err)) return;
    req.log.error({ err }, "Failed to update maintenance task");
    res.status(500).json({ error: "Internal server error" });
  }
});

router.delete("/maintenance-tasks/:id", async (req, res) => {
  try {
    const scope = getApprovedHouseholdScope(res);
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) {
      res.status(400).json({ error: "Invalid id" });
      return;
    }
    if (scope.propertyIds.length === 0) {
      res.status(404).json({ error: "Not found" });
      return;
    }

    const deleted = await db
      .delete(maintenanceTasksTable)
      .where(and(
        eq(maintenanceTasksTable.id, id),
        inArray(maintenanceTasksTable.propertyId, scope.propertyIds),
      ))
      .returning({ id: maintenanceTasksTable.id });

    if (deleted.length === 0) {
      res.status(404).json({ error: "Not found" });
      return;
    }
    res.status(204).send();
  } catch (err) {
    req.log.error({ err }, "Failed to delete maintenance task");
    res.status(500).json({ error: "Internal server error" });
  }
});

router.post("/maintenance-tasks/:id/complete", async (req, res) => {
  try {
    const scope = getApprovedHouseholdScope(res);
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) {
      res.status(400).json({ error: "Invalid id" });
      return;
    }
    if (scope.propertyIds.length === 0) {
      res.status(404).json({ error: "Not found" });
      return;
    }
    const { completedBy, completedOn, timezone, supplyCount: rawSupplyCount } = req.body ?? {};
    const timeZone = resolveMaintenanceTimeZone(timezone);
    if (!timeZone) {
      res.status(400).json({ error: "Invalid timezone" });
      return;
    }
    // "How many now?" from the done dialog (Maintenance → Supplies). Absent or
    // null means Skip: the supply's count is left alone.
    const supplyCount = cleanSupplyCount(rawSupplyCount);
    if (supplyCount === "bad") {
      res.status(400).json({ error: "How many are left should be a whole number from 0 to 9999." });
      return;
    }
    if (completedOn !== undefined && completedOn !== null && !isDateOnly(completedOn)) {
      res.status(400).json({ error: "completedOn must be a calendar date" });
      return;
    }
    const completionDate = completedOn ?? dateInMaintenanceTimeZone(timeZone);
    // Noon UTC represents this calendar day without parsing date-only text in
    // the server's local timezone; recurrence math stays entirely date-only.
    const completedAt = new Date(`${completionDate}T12:00:00Z`);

    const [existing] = await db
      .select()
      .from(maintenanceTasksTable)
      .where(and(
        eq(maintenanceTasksTable.id, id),
        inArray(maintenanceTasksTable.propertyId, scope.propertyIds),
      ))
      .limit(1);

    if (!existing) {
      res.status(404).json({ error: "Not found" });
      return;
    }

    if (existing.scheduleType === "one-time") {
      await db
        .update(maintenanceTasksTable)
        .set({
          lastCompletedAt: completedAt,
          lastCompletedBy: completedBy ?? null,
          isCompleted: true,
        })
        .where(and(
          eq(maintenanceTasksTable.id, id),
          inArray(maintenanceTasksTable.propertyId, scope.propertyIds),
        ));
    } else {
      const nextDueDate = addMaintenanceDays(completionDate, existing.frequencyDays!);

      await db
        .update(maintenanceTasksTable)
        .set({
          lastCompletedAt: completedAt,
          lastCompletedBy: completedBy ?? null,
          nextDueDate,
        })
        .where(and(
          eq(maintenanceTasksTable.id, id),
          inArray(maintenanceTasksTable.propertyId, scope.propertyIds),
        ));
    }

    // The task is done either way; a supply count that fails to save is
    // reported, not a reason to undo the completion.
    let supplyUpdate: Awaited<ReturnType<typeof recordSupplyCount>> | { failed: true } = null;
    if (supplyCount !== null) {
      try {
        supplyUpdate = await recordSupplyCount(scope, { id, propertyId: existing.propertyId }, supplyCount);
        const added = supplyUpdate?.shoppingList;
        if (added?.added) {
          await recordForAccount(scope, { kind: "grocery.added", target: added.itemName, detail: added.listName, groupKey: `list:${added.listId}` });
        }
      } catch (err) {
        req.log.error({ err: (err as Error)?.name }, "Failed to save a maintenance supply count");
        supplyUpdate = { failed: true as const };
      }
    }

    // A cleaner hears that it went on the list, not which family list it is.
    if (supplyUpdate && "shoppingList" in supplyUpdate && supplyUpdate.shoppingList && scope.role !== "family") {
      supplyUpdate = { ...supplyUpdate, shoppingList: { ...supplyUpdate.shoppingList, listId: 0, listName: "the shopping list" } };
    }
    const formatted = await fetchFormattedTask(id);
    res.json(supplyUpdate ? { ...formatted, supplyUpdate } : formatted);
  } catch (err) {
    req.log.error({ err }, "Failed to complete maintenance task");
    res.status(500).json({ error: "Internal server error" });
  }
});

export default router;
