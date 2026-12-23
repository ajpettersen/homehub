import { WALL_SCREEN, actorForAccount, recordActivity, recordForAccount, type ActivityActor } from "../lib/householdActivity";
import { PARENT_ONLY_MESSAGE, parentOnlyChange } from "../lib/choreEditRules";
import { grabProgressFor, parseGrabFields, postAgain, postingFinished, restartGrabWindowIfCopy, runGrabExpiry, type GrabProgress } from "../lib/choreGrabs";
import { convertStarsSoon } from "../lib/walletBucketJob";
import { Router } from "express";
import { db } from "@workspace/db";
import {
  choresTable,
  familyMembersTable,
  propertiesTable,
  walletTransactionsTable,
} from "@workspace/db";
import { eq, and, inArray, isNotNull, isNull, lt, ne, sql } from "drizzle-orm";
import {
  getApprovedHouseholdScope,
  isApprovedLinkedAdultScope,
  requireApprovedLinkedAdult,
} from "../middlewares/requireApprovedHousehold";
import { KIDS_BY_AGE, awardChorePoints, occurrenceKeyFor, parseChorePoints } from "../lib/chorePoints";
import { addMaintenanceDays, dateInMaintenanceTimeZone, resolveMaintenanceTimeZone } from "../lib/maintenanceDates";
import { choreIsOverdue, choresToReopen, missedChoreNextDue, namedTimeZoneOrUtc, reopenedDueDate } from "../lib/choreRecurrence";
import { choreNotStartedYet } from "../lib/kioskChores";
import { approveKidJob, checkOffKidJob, declinedKidJob, kidJobForChore } from "../lib/maintenanceKidJobs";

const router = Router();

/**
 * The caller's local calendar day from an optional `?timezone=` (UTC when
 * absent, for older clients), or null when the timezone is invalid. The
 * server's own UTC day is already tomorrow during US evenings.
 */
function requestToday(timezone: unknown): string | null {
  const timeZone = resolveMaintenanceTimeZone(timezone);
  return timeZone ? dateInMaintenanceTimeZone(timeZone) : null;
}

function formatChore(
  chore: typeof choresTable.$inferSelect,
  assigneeName: string | null,
  assigneeColor: string | null,
  propertyName: string,
  today: string,
  /** For an "up for grabs" posting: how many kids have taken it, and how many of those are done. */
  grabs: GrabProgress = { taken: 0, done: 0 },
) {
  const isOverdue = choreIsOverdue(chore, today);

  return {
    id: String(chore.id),
    title: chore.title,
    assigneeId: chore.assigneeId ? String(chore.assigneeId) : null,
    assigneeName: assigneeName ?? null,
    assigneeColor: assigneeColor ?? null,
    propertyId: String(chore.propertyId),
    propertyName,
    frequency: chore.frequency,
    dueDate: chore.dueDate ?? null,
    startDate: chore.startDate ?? null,
    /** Start date still to come: the list shows "Coming up · Starts Fri". */
    notStarted: choreNotStartedYet(chore, today),
    completedAt: chore.completedAt?.toISOString() ?? null,
    completedBy: chore.completedBy ?? null,
    completionNote: chore.completionNote ?? null,
    isOverdue,
    points: chore.points,
    rewardCents: chore.rewardCents,
    bundleItems: chore.bundleItems,
    status: chore.status,
    upForGrabs: chore.upForGrabs,
    grabLimit: chore.upForGrabs ? chore.grabLimit ?? 1 : null,
    grabsTaken: chore.upForGrabs ? grabs.taken : 0,
    grabbedFromId: chore.grabbedFromId ? String(chore.grabbedFromId) : null,
    grabsDone: chore.upForGrabs ? grabs.done : 0,
    /** Every spot taken and every copy done: a parent can post it again (`postAgain`). */
    grabFinished: chore.upForGrabs && !chore.completedAt && postingFinished(chore.grabLimit, grabs),
  };
}

function parsePaidChoreFields(rewardCents: unknown, bundleItems: unknown) {
  const reward = rewardCents === undefined ? undefined : Number(rewardCents);
  if (
    reward !== undefined &&
    (!Number.isInteger(reward) || reward < 0 || reward > 2_147_483_647)
  ) {
    return { error: "rewardCents must be a non-negative 32-bit integer" } as const;
  }
  if (
    bundleItems !== undefined &&
    (!Array.isArray(bundleItems) ||
      bundleItems.some(item => typeof item !== "string" || item.trim().length === 0))
  ) {
    return { error: "bundleItems must be an array of non-empty strings" } as const;
  }
  return {
    reward,
    bundleItems: bundleItems === undefined
      ? undefined
      : (bundleItems as string[]).map(item => item.trim()),
  };
}

/** How often a chore comes back. "once" is a one-off: a task with a deadline that stays done. */
export const CHORE_FREQUENCIES = ["once", "daily", "weekly", "biweekly", "monthly", "custom"] as const;

function parseFrequency(value: unknown): string | null {
  return typeof value === "string" && (CHORE_FREQUENCIES as readonly string[]).includes(value) ? value : null;
}

/** undefined = not sent; null = no date; otherwise a real "YYYY-MM-DD". */
function parseDueDate(value: unknown): { ok: true; value: string | null | undefined } | { ok: false } {
  if (value === undefined) return { ok: true, value: undefined };
  if (value === null || value === "") return { ok: true, value: null };
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return { ok: false };
  const date = new Date(`${value}T12:00:00Z`);
  if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== value) return { ok: false };
  return { ok: true, value };
}

/**
 * A start date (migration 0126) with the due date it implies. A repeating
 * chore's first occurrence is its start date, so a due date before it moves
 * up to it (and no due date becomes it). A one-off's due date is a deadline,
 * which can't be before it starts.
 */
function withStartDate(frequency: string, startDate: string | null, dueDate: string | null):
  { ok: true; dueDate: string | null } | { ok: false; error: string } {
  if (!startDate) return { ok: true, dueDate };
  if (frequency === "once") {
    return dueDate && dueDate < startDate ? { ok: false, error: "The deadline can't be before the start date" } : { ok: true, dueDate };
  }
  return { ok: true, dueDate: !dueDate || dueDate < startDate ? startDate : dueDate };
}

/** The household's kids, oldest first, for "everyone has to do it". */
async function householdChildIds(householdId: number): Promise<number[]> {
  const rows = await db.select({ id: familyMembersTable.id }).from(familyMembersTable)
    .where(and(eq(familyMembersTable.householdId, householdId), eq(familyMembersTable.role, "child")))
    .orderBy(...KIDS_BY_AGE);
  return rows.map(row => row.id);
}

/**
 * Brings back recurring chores that are due again, as their next occurrence:
 * from midnight of the household's next local day for a daily chore (see
 * lib/choreRecurrence.ts for the others). `timeZone` is the caller's (the
 * wall screen's or the app's). Run by the app's chore list and by the wall
 * screen, so a daily chore checked off last night is back this morning
 * wherever someone looks first. Pending paid work is never reopened: a parent
 * reviews it.
 */
export async function reopenDueChores(chores: Array<typeof choresTable.$inferSelect>, propertyIds: number[], timeZone: string, now = new Date()) {
  const reopened = await Promise.all(choresToReopen(chores, timeZone, now)
    .map(async chore => {
      const [updated] = await db.update(choresTable).set({
        status: "open",
        // The occurrence that's come back, so a done-every-day chore never reads "Overdue".
        dueDate: reopenedDueDate(chore, timeZone),
        completedAt: null,
        completedBy: null,
        completionNote: null,
      }).where(and(
        eq(choresTable.id, chore.id),
        eq(choresTable.status, "approved"),
        eq(choresTable.completedAt, chore.completedAt!),
        inArray(choresTable.propertyId, propertyIds),
      )).returning();
      return updated;
    }));
  return new Map(
    reopened.filter((chore): chore is typeof choresTable.$inferSelect => Boolean(chore)).map(chore => [chore.id, chore]),
  );
}

/**
 * Missed weekly, biweekly and monthly chores (open, due before yesterday) move
 * on to their next date (`missedChoreNextDue`): the due date only, guarded on
 * the exact row that was read, so it never records a completion or stars and
 * can't race a check-off. Returns the moved chores by id.
 */
export async function rollMissedChores(
  chores: Array<typeof choresTable.$inferSelect>,
  propertyIds: number[],
  timeZone: string,
  exec: typeof db | Parameters<Parameters<typeof db.transaction>[0]>[0] = db,
  now: Date = new Date(),
) {
  const today = dateInMaintenanceTimeZone(namedTimeZoneOrUtc(timeZone), now);
  const moved = await Promise.all(chores.map(async chore => {
    const nextDue = missedChoreNextDue(chore, today);
    if (!nextDue || !chore.dueDate) return undefined;
    const [updated] = await exec.update(choresTable).set({ dueDate: nextDue }).where(and(
      eq(choresTable.id, chore.id),
      eq(choresTable.status, "open"),
      isNull(choresTable.completedAt),
      eq(choresTable.dueDate, chore.dueDate),
      inArray(choresTable.propertyId, propertyIds),
    )).returning();
    return updated;
  }));
  return new Map(
    moved.filter((chore): chore is typeof choresTable.$inferSelect => Boolean(chore)).map(chore => [chore.id, chore]),
  );
}

/**
 * The wall screen's (and the app Home's) version: looks up done recurring
 * chores and missed ones itself, and puts grabbed bonus chores whose 24 hours
 * are up back up for grabs (lib/choreGrabs.ts).
 */
export async function reopenDueChoresIn(propertyIds: number[], timeZone: string, warn?: (data: Record<string, unknown>, message: string) => void) {
  if (!propertyIds.length) return;
  const today = dateInMaintenanceTimeZone(namedTimeZoneOrUtc(timeZone));
  const [done, missed] = await Promise.all([
    db.select().from(choresTable).where(and(
      inArray(choresTable.propertyId, propertyIds),
      eq(choresTable.status, "approved"),
      isNotNull(choresTable.completedAt),
      ne(choresTable.frequency, "once"),
      // A posting is only ever "done" once posted again: kept as history, never reopened.
      eq(choresTable.upForGrabs, false),
    )).limit(500),
    db.select().from(choresTable).where(and(
      inArray(choresTable.propertyId, propertyIds),
      eq(choresTable.status, "open"),
      isNull(choresTable.completedAt),
      inArray(choresTable.frequency, ["weekly", "biweekly", "monthly"]),
      lt(choresTable.dueDate, addMaintenanceDays(today, -1)),
    )).limit(500),
  ]);
  await Promise.all([
    reopenDueChores(done, propertyIds, timeZone),
    rollMissedChores(missed, propertyIds, timeZone),
    runGrabExpiry({ propertyIds }, warn),
  ]);
}

/**
 * Validates the optional assigneeId from a request body. Returns:
 *  - { ok: true, value: number | null } when the assignee is null/absent or a
 *    family member belonging to the authorized household.
 *  - { ok: false, status } when the id is malformed (400) or references a member
 *    outside the household (403).
 */
async function resolveAssigneeId(
  rawAssigneeId: unknown,
  householdId: number,
): Promise<
  | { ok: true; value: number | null }
  | { ok: false; status: 400 | 403 }
> {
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

router.get("/chores", async (req, res) => {
  try {
    const timeZone = resolveMaintenanceTimeZone(req.query.timezone);
    const choreToday = timeZone ? dateInMaintenanceTimeZone(timeZone) : null;
    if (!timeZone || !choreToday) {
      res.status(400).json({ error: "Invalid timezone" });
      return;
    }
    const scope = getApprovedHouseholdScope(res);
    if (scope.propertyIds.length === 0) {
      res.json([]);
      return;
    }

    const { assigneeId, propertyId } = req.query;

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

    // Grabbed bonus chores whose 24 hours are up go back up for grabs first (lib/choreGrabs.ts).
    await runGrabExpiry({ propertyIds: scopedPropertyIds }, (data, message) => req.log.warn(data, message));
    const rows = await db
      .select({
        chore: choresTable,
        assigneeName: familyMembersTable.name,
        assigneeColor: familyMembersTable.color,
        propertyName: propertiesTable.name,
      })
      .from(choresTable)
      .leftJoin(familyMembersTable, eq(choresTable.assigneeId, familyMembersTable.id))
      .leftJoin(propertiesTable, eq(choresTable.propertyId, propertiesTable.id))
      .where(inArray(choresTable.propertyId, scopedPropertyIds))
      .orderBy(choresTable.dueDate, choresTable.id);

    // A recurring occurrence is a fresh submission once its completion window
    // passes. Pending paid work is intentionally excluded: it must be reviewed
    // or rejected, never silently reopened by a list request.
    const reopenedById = await reopenDueChores(rows.map(row => row.chore), scopedPropertyIds, timeZone);
    // A missed weekly/biweekly/monthly chore moves on to its next date (no stars, not done).
    const rolledById = await rollMissedChores(rows.map(row => row.chore), scopedPropertyIds, timeZone);
    const currentRows = rows.map(row => ({
      ...row,
      chore: reopenedById.get(row.chore.id) ?? rolledById.get(row.chore.id) ?? row.chore,
    }));

    let filtered = currentRows;
    if (assigneeId) {
      filtered = filtered.filter(
        (r) => String(r.chore.assigneeId) === String(assigneeId),
      );
    }

    // Hide chores that were recently completed. At the frequency boundary they
    // were reopened above and are returned as the next occurrence.
    filtered = filtered.filter((r) => {
      if (r.chore.status === "pending") return true;
      return !r.chore.completedAt;
    });

    const grabs = await grabProgressFor(db, filtered.filter(r => r.chore.upForGrabs).map(r => r.chore.id));
    res.json(
      filtered.map((r) =>
        formatChore(r.chore, r.assigneeName ?? null, r.assigneeColor ?? null, r.propertyName ?? "", choreToday, grabs.get(r.chore.id)),
      ),
    );
  } catch (err) {
    req.log.error({ err }, "Failed to get chores");
    res.status(500).json({ error: "Internal server error" });
  }
});

router.post("/chores", async (req, res) => {
  try {
    const choreToday = requestToday(req.query.timezone) ?? dateInMaintenanceTimeZone("UTC");
    const scope = getApprovedHouseholdScope(res);
    const { title, assigneeId, propertyId, frequency, dueDate, startDate, points, rewardCents, bundleItems, assignToAllKids, upForGrabs, grabLimit } = req.body;

    // "Up for grabs": a bonus chore any kid can take at the wall screen. A
    // parent's call, like points: it has no one assigned until a kid takes it.
    const grab = parseGrabFields(upForGrabs, grabLimit);
    if (!grab.ok) {
      res.status(400).json({ error: grab.error });
      return;
    }
    const posting = grab.value.upForGrabs;
    if (posting && !isApprovedLinkedAdultScope(scope)) {
      res.status(403).json({ error: "Only a parent can put a chore up for grabs" });
      return;
    }
    if (posting && assignToAllKids === true) {
      res.status(400).json({ error: "A chore is either up for grabs or for everyone, not both" });
      return;
    }

    if (!title || !propertyId || !frequency) {
      res.status(400).json({ error: "title, propertyId, frequency required" });
      return;
    }
    if (!parseFrequency(frequency)) {
      res.status(400).json({ error: `frequency must be one of ${CHORE_FREQUENCIES.join(", ")}` });
      return;
    }
    const parsedDue = parseDueDate(dueDate);
    if (!parsedDue.ok) {
      res.status(400).json({ error: "dueDate must be a date (YYYY-MM-DD)" });
      return;
    }
    // A start date is a parent's call, like points: it decides when a chore can earn.
    const parsedStart = parseDueDate(startDate);
    if (!parsedStart.ok) {
      res.status(400).json({ error: "startDate must be a date (YYYY-MM-DD)" });
      return;
    }
    if (parsedStart.value && !isApprovedLinkedAdultScope(scope)) {
      res.status(403).json({ error: "Only a parent can set when a chore starts" });
      return;
    }
    const started = withStartDate(frequency, parsedStart.value ?? null, parsedDue.value ?? null);
    if (!started.ok) {
      res.status(400).json({ error: started.error });
      return;
    }
    const everyKid = assignToAllKids === true ? await householdChildIds(scope.householdId) : null;
    if (everyKid && everyKid.length === 0) {
      res.status(400).json({ error: "Add a child in Family first" });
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

    const assignee = posting ? { ok: true as const, value: null } : await resolveAssigneeId(assigneeId, scope.householdId);
    if (!assignee.ok) {
      res.status(assignee.status).json({
        error: assignee.status === 400 ? "Invalid assigneeId" : "Unauthorized assignee",
      });
      return;
    }
    const paidFields = parsePaidChoreFields(rewardCents, bundleItems);
    if ("error" in paidFields) {
      res.status(400).json({ error: paidFields.error });
      return;
    }
    const parsedPoints = parseChorePoints(points);
    if (!parsedPoints.ok) {
      res.status(400).json({ error: parsedPoints.error });
      return;
    }
    // A paid posting gets its kid when one takes it.
    if ((paidFields.reward ?? 0) > 0 && !everyKid && !posting) {
      if (assignee.value === null) {
        res.status(400).json({ error: "Paid chores require a child assignee" });
        return;
      }
      const [child] = await db.select({ id: familyMembersTable.id }).from(familyMembersTable)
        .where(and(
          eq(familyMembersTable.id, assignee.value),
          eq(familyMembersTable.householdId, scope.householdId),
          eq(familyMembersTable.role, "child"),
        )).limit(1);
      if (!child) {
        res.status(400).json({ error: "Paid chores require a child assignee" });
        return;
      }
    }

    // "Everyone has to do it": one chore per kid, so each checks off their own.
    const [chore] = await db
      .insert(choresTable)
      .values((everyKid ?? [assignee.value]).map(kidId => ({
        title,
        assigneeId: kidId,
        propertyId: propertyIdNum,
        frequency,
        dueDate: started.dueDate,
        startDate: parsedStart.value ?? null,
        // Points are a parent's call: anyone else's new chore is worth 0
        // until a parent sets it, so nobody can mint their own points.
        points: isApprovedLinkedAdultScope(scope) ? parsedPoints.value ?? 10 : 0,
        rewardCents: paidFields.reward ?? 0,
        bundleItems: paidFields.bundleItems ?? [],
        status: "open",
        upForGrabs: posting,
        grabLimit: grab.value.grabLimit,
      })))
      .returning();

    const rows = await db
      .select({
        chore: choresTable,
        assigneeName: familyMembersTable.name,
        assigneeColor: familyMembersTable.color,
        propertyName: propertiesTable.name,
      })
      .from(choresTable)
      .leftJoin(familyMembersTable, eq(choresTable.assigneeId, familyMembersTable.id))
      .leftJoin(propertiesTable, eq(choresTable.propertyId, propertiesTable.id))
      .where(eq(choresTable.id, chore.id));

    const row = rows[0];
    res.status(201).json(
      formatChore(row.chore, row.assigneeName ?? null, row.assigneeColor ?? null, row.propertyName ?? "", choreToday),
    );
  } catch (err) {
    req.log.error({ err }, "Failed to create chore");
    res.status(500).json({ error: "Internal server error" });
  }
});

router.put("/chores/:id", async (req, res) => {
  try {
    const choreToday = requestToday(req.query.timezone) ?? dateInMaintenanceTimeZone("UTC");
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
    const { title, assigneeId, propertyId, frequency, dueDate, startDate, points, rewardCents, bundleItems, assignToAllKids, upForGrabs, grabLimit } = req.body;
    const grab = upForGrabs === undefined ? null : parseGrabFields(upForGrabs, grabLimit);
    if (grab && !grab.ok) {
      res.status(400).json({ error: grab.error });
      return;
    }
    if (frequency !== undefined && !parseFrequency(frequency)) {
      res.status(400).json({ error: `frequency must be one of ${CHORE_FREQUENCIES.join(", ")}` });
      return;
    }
    const parsedDue = parseDueDate(dueDate);
    if (!parsedDue.ok) {
      res.status(400).json({ error: "dueDate must be a date (YYYY-MM-DD)" });
      return;
    }
    if (typeof title === "string" && !title.trim()) {
      res.status(400).json({ error: "title must not be empty" });
      return;
    }
    const parsedStart = parseDueDate(startDate);
    if (!parsedStart.ok) {
      res.status(400).json({ error: "startDate must be a date (YYYY-MM-DD)" });
      return;
    }

    // Ensure the target chore exists within the authorized properties.
    const [existing] = await db
      .select()
      .from(choresTable)
      .where(and(
        eq(choresTable.id, id),
        inArray(choresTable.propertyId, scope.propertyIds),
      ))
      .limit(1);
    if (!existing) {
      res.status(404).json({ error: "Not found" });
      return;
    }
    if (existing.rewardCents > 0 && existing.status !== "open") {
      res.status(409).json({ error: "A submitted or approved paid chore cannot be edited" });
      return;
    }
    const posting = grab?.ok ? grab.value.upForGrabs : existing.upForGrabs;
    const resultingStart = parsedStart.value !== undefined ? parsedStart.value : existing.startDate;
    const startedEdit = withStartDate(
      frequency ?? existing.frequency, resultingStart,
      parsedDue.value !== undefined ? parsedDue.value : existing.dueDate,
    );
    if (!startedEdit.ok) {
      res.status(400).json({ error: startedEdit.error });
      return;
    }
    // Only a parent changes what a chore is worth, how often it comes back,
    // who earns it, or whether it's up for grabs (lib/choreEditRules.ts).
    if (!isApprovedLinkedAdultScope(scope)) {
      const forbidden = parentOnlyChange(existing, req.body ?? {});
      if (forbidden) {
        res.status(403).json({ error: PARENT_ONLY_MESSAGE[forbidden] });
        return;
      }
    }
    if (posting && (existing.grabbedFromId !== null || assignToAllKids === true)) {
      res.status(400).json({ error: existing.grabbedFromId !== null
        ? "This one was already taken from the up-for-grabs list"
        : "A chore is either up for grabs or for everyone, not both" });
      return;
    }
    // A kids' home job (lib/maintenanceKidJobs.ts) stays one kid's chore that waits for a parent: as a posting or
    // copied to every kid, its copies would pay stars at once and never mark the task done.
    if (((grab?.ok && grab.value.upForGrabs) || assignToAllKids === true) && await kidJobForChore(db, existing.id)) {
      res.status(400).json({ error: "This is a home job from Maintenance. Change who can do it there." });
      return;
    }
    const paidFields = parsePaidChoreFields(rewardCents, bundleItems);
    if ("error" in paidFields) {
      res.status(400).json({ error: paidFields.error });
      return;
    }
    const parsedPoints = parseChorePoints(points);
    if (!parsedPoints.ok) {
      res.status(400).json({ error: parsedPoints.error });
      return;
    }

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

    let resolvedAssigneeId: number | null | undefined;
    if (assigneeId !== undefined && !posting) {
      const assignee = await resolveAssigneeId(assigneeId, scope.householdId);
      if (!assignee.ok) {
        res.status(assignee.status).json({
          error: assignee.status === 400 ? "Invalid assigneeId" : "Unauthorized assignee",
        });
        return;
      }
      resolvedAssigneeId = assignee.value;
    }
    const resultingReward = paidFields.reward ?? existing.rewardCents;
    const everyKid = assignToAllKids === true ? await householdChildIds(scope.householdId) : null;
    if (everyKid && everyKid.length === 0) {
      res.status(400).json({ error: "Add a child in Family first" });
      return;
    }
    // "Everyone has to do it": this chore stays with its kid (or goes to the
    // oldest), and every other kid gets their own copy below.
    if (everyKid) {
      const current = assigneeId !== undefined ? resolvedAssigneeId : existing.assigneeId;
      resolvedAssigneeId = current != null && everyKid.includes(current) ? current : everyKid[0];
    }
    // A posting has no one assigned until a kid takes it.
    if (posting) resolvedAssigneeId = null;
    const resultingAssignee = assigneeId !== undefined || everyKid || posting
      ? resolvedAssigneeId
      : existing.assigneeId;
    if (resultingReward > 0 && !posting) {
      if (resultingAssignee == null) {
        res.status(400).json({ error: "Paid chores require a child assignee" });
        return;
      }
      const [child] = await db.select({ id: familyMembersTable.id }).from(familyMembersTable)
        .where(and(
          eq(familyMembersTable.id, resultingAssignee),
          eq(familyMembersTable.householdId, scope.householdId),
          eq(familyMembersTable.role, "child"),
        )).limit(1);
      if (!child) {
        res.status(400).json({ error: "Paid chores require a child assignee" });
        return;
      }
    }

    await db
      .update(choresTable)
      .set({
        ...(title !== undefined && { title }),
        ...((assigneeId !== undefined || everyKid || posting) && { assigneeId: resolvedAssigneeId }),
        ...(grab?.ok && { upForGrabs: grab.value.upForGrabs, grabLimit: grab.value.grabLimit }),
        ...(propertyIdNum !== undefined && { propertyId: propertyIdNum }),
        ...(frequency !== undefined && { frequency }),
        ...((parsedDue.value !== undefined || startedEdit.dueDate !== existing.dueDate) && { dueDate: startedEdit.dueDate }),
        ...(parsedStart.value !== undefined && { startDate: parsedStart.value }),
        ...(parsedPoints.value !== undefined && { points: parsedPoints.value }),
        ...(paidFields.reward !== undefined && { rewardCents: paidFields.reward }),
        ...(paidFields.bundleItems !== undefined && { bundleItems: paidFields.bundleItems }),
      })
      .where(and(
        eq(choresTable.id, id),
        inArray(choresTable.propertyId, scope.propertyIds),
      ));

    if (everyKid) {
      const [saved] = await db.select().from(choresTable).where(eq(choresTable.id, id)).limit(1);
      if (saved) {
        // Skip kids who already have this chore at all, done or not: a fresh
        // copy of one they finished today would let them earn it twice.
        const already = await db.select({ assigneeId: choresTable.assigneeId }).from(choresTable).where(and(
          eq(choresTable.propertyId, saved.propertyId),
          eq(choresTable.frequency, saved.frequency),
          sql`lower(${choresTable.title}) = lower(${saved.title})`,
          inArray(choresTable.assigneeId, everyKid),
        ));
        const has = new Set(already.map(row => row.assigneeId));
        const missing = everyKid.filter(kidId => !has.has(kidId));
        if (missing.length) {
          await db.insert(choresTable).values(missing.map(kidId => ({
            title: saved.title,
            assigneeId: kidId,
            propertyId: saved.propertyId,
            frequency: saved.frequency,
            dueDate: saved.dueDate,
            startDate: saved.startDate,
            points: saved.points,
            rewardCents: saved.rewardCents,
            bundleItems: saved.bundleItems,
            status: "open",
          })));
        }
      }
    }

    const rows = await db
      .select({
        chore: choresTable,
        assigneeName: familyMembersTable.name,
        assigneeColor: familyMembersTable.color,
        propertyName: propertiesTable.name,
      })
      .from(choresTable)
      .leftJoin(familyMembersTable, eq(choresTable.assigneeId, familyMembersTable.id))
      .leftJoin(propertiesTable, eq(choresTable.propertyId, propertiesTable.id))
      .where(eq(choresTable.id, id));

    if (!rows.length) {
      res.status(404).json({ error: "Not found" });
      return;
    }
    const row = rows[0];
    const grabs = row.chore.upForGrabs ? (await grabProgressFor(db, [row.chore.id])).get(row.chore.id) : undefined;
    res.json(formatChore(row.chore, row.assigneeName ?? null, row.assigneeColor ?? null, row.propertyName ?? "", choreToday, grabs));
  } catch (err) {
    req.log.error({ err }, "Failed to update chore");
    res.status(500).json({ error: "Internal server error" });
  }
});

// Advance all overdue (incomplete) chore due dates to today or later
router.post("/chores/snooze-overdue", async (req, res) => {
  try {
    const scope = getApprovedHouseholdScope(res);
    if (scope.propertyIds.length === 0) {
      res.json({ updated: 0 });
      return;
    }

    const today = requestToday(req.query.timezone);
    if (!today) {
      res.status(400).json({ error: "Invalid timezone" });
      return;
    }
    const stale = await db
      .select()
      .from(choresTable)
      .where(and(
        lt(choresTable.dueDate, today),
        inArray(choresTable.propertyId, scope.propertyIds),
      ));

    // A one-off's date is a deadline: it stays overdue rather than moving.
    const overdue = stale.filter((c) => !c.completedAt && c.frequency !== "once");
    if (!overdue.length) {
      res.json({ updated: 0 });
      return;
    }

    const freqDays: Record<string, number> = {
      daily: 1,
      weekly: 7,
      biweekly: 14,
      monthly: 30,
    };

    for (const chore of overdue) {
      const days = freqDays[chore.frequency] ?? 7;
      let fixed = chore.dueDate!;
      while (fixed < today) fixed = addMaintenanceDays(fixed, days);
      await db
        .update(choresTable)
        .set({ dueDate: fixed })
        .where(and(
          eq(choresTable.id, chore.id),
          inArray(choresTable.propertyId, scope.propertyIds),
        ));
    }

    res.json({ updated: overdue.length });
  } catch (err) {
    req.log.error({ err }, "Failed to snooze overdue chores");
    res.status(500).json({ error: "Internal server error" });
  }
});

router.delete("/chores/:id", async (req, res) => {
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

    // "Up for grabs": the copies a kid took are the record of who took a spot
    // (lib/choreGrabs.ts counts them). Only a parent removes a posting or an
    // untouched copy, and a copy that was checked off is never removed, or
    // the same kid could take the spot again and earn its points twice.
    const [target] = await db.select({
      upForGrabs: choresTable.upForGrabs, grabbedFromId: choresTable.grabbedFromId,
      completedAt: choresTable.completedAt, status: choresTable.status,
    }).from(choresTable).where(and(eq(choresTable.id, id), inArray(choresTable.propertyId, scope.propertyIds))).limit(1);
    if (target && (target.upForGrabs || target.grabbedFromId !== null)) {
      if (!isApprovedLinkedAdultScope(scope)) {
        res.status(403).json({ error: "Only a parent can remove an up-for-grabs chore" });
        return;
      }
      if (target.grabbedFromId !== null && (target.completedAt || target.status !== "open")) {
        res.status(409).json({ error: "A finished bonus chore stays on record" });
        return;
      }
    }

    const [rewardTransaction] = await db
      .select({ id: walletTransactionsTable.id })
      .from(walletTransactionsTable)
      .innerJoin(choresTable, eq(walletTransactionsTable.choreId, choresTable.id))
      .where(and(
        eq(choresTable.id, id),
        eq(walletTransactionsTable.householdId, scope.householdId),
        inArray(choresTable.propertyId, scope.propertyIds),
      ))
      .limit(1);
    if (rewardTransaction) {
      res.status(409).json({ error: "A rewarded chore cannot be deleted" });
      return;
    }

    const deleted = await db
      .delete(choresTable)
      .where(and(
        eq(choresTable.id, id),
        inArray(choresTable.propertyId, scope.propertyIds),
      ))
      .returning({ id: choresTable.id });

    if (deleted.length === 0) {
      res.status(404).json({ error: "Not found" });
      return;
    }
    res.status(204).send();
  } catch (err) {
    req.log.error({ err }, "Failed to delete chore");
    res.status(500).json({ error: "Internal server error" });
  }
});

/**
 * Marks a chore done. Paid chores go to "pending" for a parent to approve in
 * the app (their points come with the approval); everything else is approved
 * straight away and its points go to its child assignee now. Shared by the
 * app, the wall screen and voice so they can't drift apart.
 *
 * `actor` is who goes in Home → Activity: the signed-in account in the app,
 * or "assignee" (the kid whose chore it is) at the wall screen and by voice.
 * It's recorded after the transaction, so a feed problem can't undo it.
 */
export async function markChoreComplete(
  id: number,
  scope: { householdId: number; propertyIds: number[] },
  completedBy: string,
  note: string | null,
  actor: ActivityActor | "assignee" = "assignee",
  /** The caller's local day, for a chore's start date. Unknown: the latest day anywhere (UTC+14), so it never refuses a chore that has started. */
  today: string = dateInMaintenanceTimeZone("Pacific/Kiritimati"),
  /** A kids' maintenance job for any kid: the kid who did it (the wall screen asks). */
  doer: number | null = null,
) {
  const result = await completeChoreTx(id, scope, completedBy, note, today, db, doer);
  if (result.kind === "ok") {
    await recordActivity({
      householdId: scope.householdId,
      // A kids' maintenance job waits for a parent: "Needs a look" until it's approved or declined.
      kind: result.kidJob ? "maintenance.kid_job" : "chore.done",
      actor: actor === "assignee"
        ? (result.chore.assigneeId ? { memberId: result.chore.assigneeId, label: null } : WALL_SCREEN)
        : actor,
      target: result.chore.title,
      // Anyone at the screen can tap a kid's chore, so say where it happened.
      detail: actor === "assignee" ? "at the wall screen" : null,
    });
    // Stars that reach the household's payout level become money (lib/walletBucketJob.ts).
    if (result.pointsEarned > 0) convertStarsSoon(scope.householdId);
  }
  return result;
}

/** Exported for test:chore-points, which runs it inside a rolled-back transaction. */
export async function completeChoreTx(
  id: number,
  scope: { householdId: number; propertyIds: number[] },
  completedBy: string,
  note: string | null,
  today: string,
  ex: Pick<typeof db, "transaction"> = db,
  /** A kids' maintenance job for any kid: the kid who did it. */
  doer: number | null = null,
) {
  return ex.transaction(async tx => {
    const [existing] = await tx.select().from(choresTable).where(and(
      eq(choresTable.id, id),
      inArray(choresTable.propertyId, scope.propertyIds),
    )).limit(1).for("update");
    if (!existing) return { kind: "missing" } as const;
    // An "up for grabs" posting is never checked off itself: a kid takes it
    // first and checks off their own copy (lib/choreGrabs.ts).
    if (existing.upForGrabs) {
      return { kind: "conflict", error: "That one's up for grabs: take it on the wall screen first" } as const;
    }
    // A chore with a start date still to come isn't anyone's job yet (migration 0126).
    if (choreNotStartedYet(existing, today)) {
      return { kind: "conflict", error: "That chore hasn't started yet" } as const;
    }
    // A kids' maintenance job (lib/maintenanceKidJobs.ts) waits for a parent, like a paid chore.
    const job = await checkOffKidJob(tx, { householdId: scope.householdId, chore: existing, completedBy, note, today, doer });
    if (job.kind === "conflict") return { kind: "conflict", error: job.error, code: job.code } as const;
    if (job.kind === "ok") return { kind: "ok", status: job.chore.status, pointsEarned: 0, chore: job.chore, kidJob: true } as const;
    if (existing.rewardCents > 0 && existing.status === "approved") {
      return { kind: "conflict", error: "Paid chore reward has already been approved" } as const;
    }
    if (existing.rewardCents > 0 && existing.status === "pending") {
      return { kind: "conflict", error: "Paid chore is already submitted for approval" } as const;
    }
    // A plain chore that is already done stays done until it reopens, so a
    // second tap (or a second screen) can't earn its points twice.
    if (existing.rewardCents === 0 && existing.completedAt) {
      return { kind: "conflict", error: "That chore is already done" } as const;
    }
    const [updated] = await tx
      .update(choresTable)
      .set({
        completedAt: new Date(),
        completedBy,
        completionNote: note,
        status: existing.rewardCents > 0 ? "pending" : "approved",
      })
      .where(and(eq(choresTable.id, id), isNull(choresTable.completedAt)))
      .returning();
    if (!updated) return { kind: "missing" } as const;
    const pointsEarned = updated.status === "approved"
      ? await awardChorePoints(tx, { householdId: scope.householdId, chore: updated, createdBy: completedBy })
      : 0;
    return { kind: "ok", status: updated.status, pointsEarned, chore: updated, kidJob: false } as const;
  });
}

router.post("/chores/:id/complete", async (req, res) => {
  try {
    if (req.query.timezone !== undefined && !requestToday(req.query.timezone)) {
      res.status(400).json({ error: "Invalid timezone" });
      return;
    }
    const choreToday = requestToday(req.query.timezone) ?? dateInMaintenanceTimeZone("UTC");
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
    const { completedBy, note } = req.body;

    const actor = await actorForAccount(scope.householdId, scope.clerkId);
    // A kids' maintenance job for any kid: a kid's own account did it (lib/maintenanceKidJobs.ts).
    const result = await markChoreComplete(id, scope, completedBy ?? "Family", note ?? null, actor, choreToday, actor.memberId);
    if (result.kind === "missing") {
      res.status(404).json({ error: "Not found" });
      return;
    }
    if (result.kind === "conflict") {
      res.status(409).json({
        error: "code" in result && result.code === "pickKid"
          ? "Any kid can do this job: they check it off at the wall screen and pick their name. Or mark the task done in Maintenance."
          : result.error,
      });
      return;
    }

    const rows = await db
      .select({
        chore: choresTable,
        assigneeName: familyMembersTable.name,
        assigneeColor: familyMembersTable.color,
        propertyName: propertiesTable.name,
      })
      .from(choresTable)
      .leftJoin(familyMembersTable, eq(choresTable.assigneeId, familyMembersTable.id))
      .leftJoin(propertiesTable, eq(choresTable.propertyId, propertiesTable.id))
      .where(eq(choresTable.id, id));

    if (!rows.length) {
      res.status(404).json({ error: "Not found" });
      return;
    }
    const row = rows[0];
    const grabs = row.chore.upForGrabs ? (await grabProgressFor(db, [row.chore.id])).get(row.chore.id) : undefined;
    res.json(formatChore(row.chore, row.assigneeName ?? null, row.assigneeColor ?? null, row.propertyName ?? "", choreToday, grabs));
  } catch (err) {
    // Name and code only: a failed query's message carries its values (a task's title, a kid's id).
    req.log.error({ errName: (err as Error)?.name, errCode: (err as { code?: unknown; cause?: { code?: unknown } })?.code ?? (err as { cause?: { code?: unknown } })?.cause?.code }, "Failed to complete chore");
    res.status(500).json({ error: "Internal server error" });
  }
});

/**
 * A parent approves a chore that waits for them: a paid chore (its money and
 * stars), or a kids' maintenance job (its stars, and the task marked done;
 * lib/maintenanceKidJobs.ts). Exactly once: approving again adds nothing.
 * Exported for test:maintenance-kid-jobs, which runs it inside a rolled-back
 * transaction.
 */
export async function approveChoreTx(
  id: number,
  scope: { householdId: number; propertyIds: number[] },
  approvedBy: string,
  /** The parent's local day (a kids' job's completion day is never after it). */
  approvalDay: string,
  ex: Pick<typeof db, "transaction"> = db,
) {
  return ex.transaction(async tx => {
    const [chore] = await tx.select().from(choresTable).where(and(
      eq(choresTable.id, id),
      inArray(choresTable.propertyId, scope.propertyIds),
    )).limit(1).for("update");
    if (!chore) return { kind: "missing" } as const;
    // Paid chores, and kids' maintenance jobs (worth stars only), wait for this.
    const kidJob = chore.rewardCents <= 0 ? await kidJobForChore(tx, chore.id) : null;
    if ((chore.rewardCents <= 0 && !kidJob) || chore.assigneeId === null) {
      return { kind: "invalid" } as const;
    }
    const [child] = await tx.select({ id: familyMembersTable.id, name: familyMembersTable.name })
      .from(familyMembersTable)
      .where(and(
        eq(familyMembersTable.id, chore.assigneeId),
        eq(familyMembersTable.householdId, scope.householdId),
        eq(familyMembersTable.role, "child"),
      )).limit(1);
    if (!child) return { kind: "invalid" } as const;
    if (chore.status !== "pending" && chore.status !== "approved") {
      return { kind: "notPending" } as const;
    }
    if (!chore.completedAt) return { kind: "notPending" } as const;
    // This insert also repairs an approved row if an earlier deployment ever
    // left it without its credit. The partial unique index makes retries no-op.
    if (chore.rewardCents > 0) await tx.insert(walletTransactionsTable).values({
      householdId: scope.householdId,
      memberId: chore.assigneeId,
      amountCents: chore.rewardCents,
      type: "chore_reward",
      description: `Chore reward: ${chore.title}`,
      choreId: chore.id,
      occurrenceKey: occurrenceKeyFor(chore.completedAt),
      createdBy: approvedBy,
    }).onConflictDoNothing();
    // Points come with the approval, once per completion like the money.
    await awardChorePoints(tx, { householdId: scope.householdId, chore, createdBy: approvedBy });
    if (chore.status === "pending") {
      await tx.update(choresTable).set({ status: "approved" })
        .where(eq(choresTable.id, chore.id));
    }
    // A kids' maintenance job: the task is done (from the kid's day), and the next job is made.
    const job = await approveKidJob(tx, {
      householdId: scope.householdId,
      propertyIds: scope.propertyIds,
      chore,
      kidName: child.name,
      approvalDay,
    });
    return { kind: "ok", chore: { ...chore, status: "approved" }, kidJob: job } as const;
  });
}

router.post("/chores/:id/approve", async (req, res) => {
  const scope = requireApprovedLinkedAdult(res);
  if (!scope) return;
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) {
    res.status(400).json({ error: "Invalid id" });
    return;
  }
  try {
    const result = await approveChoreTx(id, scope, scope.clerkId,
      requestToday(req.query.timezone) ?? dateInMaintenanceTimeZone("UTC"));
    if (result.kind === "missing") {
      res.status(404).json({ error: "Not found" });
      return;
    }
    if (result.kind === "invalid") {
      res.status(400).json({ error: "Only assigned paid chores and kids' home jobs can be approved" });
      return;
    }
    if (result.kind === "notPending") {
      res.status(409).json({ error: "Chore has not been submitted for approval" });
      return;
    }
    await recordForAccount(scope, {
      kind: "chore.approved",
      subjectMemberId: result.chore.assigneeId,
      target: result.chore.title,
      detail: result.chore.rewardCents > 0 ? `$${(result.chore.rewardCents / 100).toFixed(2)}` : null,
    });
    res.json({ id: String(result.chore.id), status: result.chore.status, ...(result.kidJob && { maintenanceDone: result.kidJob.taskCompleted }) });
  } catch (err) {
    // Name and code only: a failed query's message carries its values (a task's title, a kid's id).
    req.log.error({ errName: (err as Error)?.name, errCode: (err as { code?: unknown; cause?: { code?: unknown } })?.code ?? (err as { cause?: { code?: unknown } })?.cause?.code }, "Failed to approve chore");
    res.status(500).json({ error: "Internal server error" });
  }
});

// "Up for grabs": once every spot was taken and every copy is done, a parent
// posts it again: a fresh posting (any kid may take it, including those who
// did it), the old one kept as history (lib/choreGrabs.ts postAgain).
router.post("/chores/:id/post-again", async (req, res) => {
  const scope = requireApprovedLinkedAdult(res);
  if (!scope) return;
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) {
    res.status(400).json({ error: "Invalid id" });
    return;
  }
  const choreToday = requestToday(req.query.timezone);
  if (!choreToday) {
    res.status(400).json({ error: "Invalid timezone" });
    return;
  }
  try {
    const result = await postAgain({ propertyIds: scope.propertyIds, postingId: id, byName: "A parent" });
    if (result.kind === "missing") {
      res.status(404).json({ error: "Not found" });
      return;
    }
    if (result.kind === "notFinished") {
      res.status(409).json({ error: "Every spot has to be taken and done before it can be posted again" });
      return;
    }
    await recordForAccount(scope, { kind: "chore.reposted", target: result.title });
    const [row] = await db.select({ chore: choresTable, propertyName: propertiesTable.name })
      .from(choresTable)
      .leftJoin(propertiesTable, eq(choresTable.propertyId, propertiesTable.id))
      .where(eq(choresTable.id, result.choreId));
    res.status(201).json(formatChore(row.chore, null, null, row.propertyName ?? "", choreToday));
  } catch (err) {
    req.log.error({ err: { name: (err as Error)?.name } }, "Failed to post a bonus chore again");
    res.status(500).json({ error: "Internal server error" });
  }
});

router.post("/chores/:id/reject", async (req, res) => {
  const scope = requireApprovedLinkedAdult(res);
  if (!scope) return;
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) {
    res.status(400).json({ error: "Invalid id" });
    return;
  }
  try {
    const updated = await db.transaction(async tx => {
      const reopened = await tx.update(choresTable).set({
        status: "open",
        completedAt: null,
        completedBy: null,
        completionNote: null,
      }).where(and(
        eq(choresTable.id, id),
        eq(choresTable.status, "pending"),
        inArray(choresTable.propertyId, scope.propertyIds),
      )).returning({ id: choresTable.id, grabbedFromId: choresTable.grabbedFromId });
      // A kid's up-for-grabs copy sent back to redo: a fresh 24 hours (lib/choreGrabs.ts).
      for (const chore of reopened) await restartGrabWindowIfCopy(tx, chore, scope.householdId);
      return reopened;
    });
    if (!updated.length) {
      res.status(409).json({ error: "Pending chore not found" });
      return;
    }
    // A declined kids' maintenance job is open again for its kid (or any kid to pick).
    await declinedKidJob(scope.householdId, id);
    res.json({ id: String(id), status: "open" });
  } catch (err) {
    // Name and code only: a failed query's message carries its values (a task's title, a kid's id).
    req.log.error({ errName: (err as Error)?.name, errCode: (err as { code?: unknown; cause?: { code?: unknown } })?.code ?? (err as { cause?: { code?: unknown } })?.cause?.code }, "Failed to reject chore");
    res.status(500).json({ error: "Internal server error" });
  }
});

export default router;
