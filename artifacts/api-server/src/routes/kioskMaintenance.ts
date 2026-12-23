import { Router } from "express";
import { and, asc, eq, inArray, lte, ne, not } from "drizzle-orm";
import { db, familyMembersTable, maintenanceTasksTable, propertiesTable } from "@workspace/db";
import { getKioskScope, requireKioskPairing, type KioskScope } from "../lib/kioskAccess";
import { WALL_SCREEN, recordActivity } from "../lib/householdActivity";
import { addMaintenanceDays, dateInMaintenanceTimeZone, resolveMaintenanceTimeZone } from "../lib/maintenanceDates";
import { completeMaintenanceTask } from "../lib/maintenanceComplete";
import { keepKidJobInStep, kidJobsFor, syncKidJobsIn } from "../lib/maintenanceKidJobs";
import {
  WALL_MAINTENANCE_AHEAD_DAYS,
  isFinished,
  isVehicleTask,
  onWallMaintenance,
  parseKidJobMember,
  wallMaintenanceList,
} from "../lib/maintenanceWallRules";
import {
  MAINTENANCE_UNDO_WINDOW_MS,
  rememberWallMaintenanceDone,
  takeWallMaintenanceDone,
  undoWallMaintenanceDone,
} from "../lib/kioskMaintenanceUndo";
import { SlidingWindowLimiter, takeVoiceSlot, type LimitRule } from "../lib/voiceLimits";
import { markChoreComplete } from "./chores";

// The wall screen's Maintenance tab (the owner, 2026-12-23: "A maintenance tab
// should exist for house and cabin maintenance on the wall screen"). Home
// screens only (requireKioskPairing). It lists each home's tasks overdue or
// due in the next two weeks, names, titles and dates only
// (lib/maintenanceWallRules.ts `wallMaintenanceList`), and lets anyone at the
// screen mark one done, a new wall power the owner approved:
// - an ordinary task completes like the app's Done (a one-time task
//   finishes, a recurring one moves on from today), never touching supply
//   counts, as "Wall screen", with an Undo for a few seconds;
// - a kids' job goes the kids' way (lib/maintenanceKidJobs.ts): the kid who
//   did it is picked at the screen, and the stars and the task's "done" wait
//   for a parent's approval in the app.
// Nothing else from maintenance reaches the wall: no descriptions, costs,
// supplies, turnovers, home checks or addresses. Never logs a title.

const router = Router();

/** Done at the wall: a few at a time, a handful a day per household, and a server-wide cap. */
const WALL_MAINTENANCE_LIMITS: LimitRule[] = [
  { limiter: new SlidingWindowLimiter(10, 60_000), perHousehold: true },
  { limiter: new SlidingWindowLimiter(30, 24 * 60 * 60_000), perHousehold: true },
  { limiter: new SlidingWindowLimiter(300, 24 * 60 * 60_000), perHousehold: false },
];

const SLOW_DOWN = { error: "That's a lot of Done for one day. A parent can mark the rest in the app." };

/** The screen's own day. A Done needs it (UTC is already tomorrow on a US evening); the list falls back to UTC like the summary. */
function screenZone(raw: unknown, required: boolean): string | null {
  if (required && (raw === undefined || raw === null || raw === "")) return null;
  return resolveMaintenanceTimeZone(raw);
}

function taskIdFrom(raw: unknown): number | null {
  const n = typeof raw === "string" && /^\d{1,10}$/.test(raw) ? Number(raw) : NaN;
  return Number.isInteger(n) && n > 0 && n <= 2_147_483_647 ? n : null;
}

/** The household's homes and their home tasks that aren't finished (vehicles never). */
async function homesAndTasks(scope: KioskScope, through: string) {
  const [homes, tasks] = await Promise.all([
    db.select({ id: propertiesTable.id, name: propertiesTable.name, type: propertiesTable.type })
      .from(propertiesTable).where(inArray(propertiesTable.id, scope.propertyIds)),
    db.select({
      id: maintenanceTasksTable.id,
      title: maintenanceTasksTable.title,
      propertyId: maintenanceTasksTable.propertyId,
      category: maintenanceTasksTable.category,
      scheduleType: maintenanceTasksTable.scheduleType,
      isCompleted: maintenanceTasksTable.isCompleted,
      nextDueDate: maintenanceTasksTable.nextDueDate,
    }).from(maintenanceTasksTable).where(and(
      inArray(maintenanceTasksTable.propertyId, scope.propertyIds),
      ne(maintenanceTasksTable.category, "vehicle"),
      lte(maintenanceTasksTable.nextDueDate, through),
      not(and(eq(maintenanceTasksTable.scheduleType, "one-time"), eq(maintenanceTasksTable.isCompleted, true))!),
    )).orderBy(asc(maintenanceTasksTable.nextDueDate), asc(maintenanceTasksTable.id)).limit(200),
  ]);
  return { homes, tasks };
}

router.get("/kiosk/maintenance", requireKioskPairing, async (req, res) => {
  try {
    const scope = getKioskScope(res);
    const timeZone = screenZone(req.query.timezone, false);
    if (!timeZone) {
      res.status(400).json({ error: "Invalid timezone" });
      return;
    }
    const today = dateInMaintenanceTimeZone(timeZone);
    res.set("Cache-Control", "no-store");
    if (!scope.propertyIds.length) {
      res.json(wallMaintenanceList([], [], new Map(), today));
      return;
    }
    // Kids' jobs follow their tasks first (a task done in the app or by the assistant moves its job on).
    await syncKidJobsIn(scope.householdId, scope.propertyIds)
      .catch(err => { req.log.warn({ err: { name: (err as Error)?.name } }, "Couldn't bring kids' home jobs up to date"); });
    const [{ homes, tasks }, jobs] = await Promise.all([
      homesAndTasks(scope, addMaintenanceDays(today, WALL_MAINTENANCE_AHEAD_DAYS)),
      kidJobsFor(db, scope.householdId),
    ]);
    res.json(wallMaintenanceList(homes, tasks, jobs, today));
  } catch (err) {
    req.log.error({ err: { name: (err as Error)?.name } }, "Failed to load maintenance for the wall screen");
    res.status(500).json({ error: "Internal server error" });
  }
});

router.post("/kiosk/maintenance/:id/done", requireKioskPairing, async (req, res) => {
  try {
    const scope = getKioskScope(res);
    const taskId = taskIdFrom(req.params.id);
    if (!taskId) {
      res.status(400).json({ error: "Invalid id" });
      return;
    }
    const timeZone = screenZone(req.query.timezone ?? req.body?.timezone, true);
    if (!timeZone) {
      res.status(400).json({ error: "Invalid timezone" });
      return;
    }
    const doer = parseKidJobMember(req.body?.memberId);
    if (doer === "bad") {
      res.status(400).json({ error: "Invalid kid" });
      return;
    }
    const today = dateInMaintenanceTimeZone(timeZone);
    if (!scope.propertyIds.length) {
      res.status(404).json({ error: "That task is already done or gone." });
      return;
    }
    const [task] = await db.select({
      id: maintenanceTasksTable.id,
      title: maintenanceTasksTable.title,
      propertyId: maintenanceTasksTable.propertyId,
      category: maintenanceTasksTable.category,
      scheduleType: maintenanceTasksTable.scheduleType,
      isCompleted: maintenanceTasksTable.isCompleted,
      nextDueDate: maintenanceTasksTable.nextDueDate,
    }).from(maintenanceTasksTable).where(and(
      eq(maintenanceTasksTable.id, taskId),
      inArray(maintenanceTasksTable.propertyId, scope.propertyIds),
    )).limit(1);
    // Only what the tab shows: a home's task, not finished, overdue or due within two weeks.
    if (!task || isVehicleTask(task) || isFinished(task)) {
      res.status(404).json({ error: "That task is already done or gone." });
      return;
    }
    if (!onWallMaintenance(task, today)) {
      res.status(409).json({ error: "That one isn't due yet." });
      return;
    }
    if (!takeVoiceSlot(WALL_MAINTENANCE_LIMITS, scope.householdId)) {
      res.status(429).json(SLOW_DOWN);
      return;
    }

    // A kids' job goes the kids' way: it waits for a parent.
    const job = (await kidJobsFor(db, scope.householdId)).get(taskId);
    if (job) {
      if (job.choreId === null) {
        await keepKidJobInStep(scope.householdId, taskId);
        res.status(409).json({ error: "Try that again in a moment." });
        return;
      }
      if (job.choreStatus === "pending") {
        res.status(409).json({ error: "That one is already waiting for a parent." });
        return;
      }
      const [kid] = job.choreAssigneeId === null ? [] : await db.select({ name: familyMembersTable.name })
        .from(familyMembersTable).where(eq(familyMembersTable.id, job.choreAssigneeId)).limit(1);
      const result = await markChoreComplete(job.choreId, scope, kid?.name ?? "Wall screen", null, "assignee", today, doer);
      if (result.kind === "missing") {
        res.status(404).json({ error: "That task is already done or gone." });
        return;
      }
      if (result.kind === "conflict") {
        res.status(409).json({ error: result.error, ...("code" in result && result.code ? { code: result.code } : {}) });
        return;
      }
      res.json({ ok: true, kidJob: true, status: result.status, undoMs: 0 });
      return;
    }

    const completed = await completeMaintenanceTask(db, {
      taskId,
      propertyIds: scope.propertyIds,
      completionDate: today,
      completedBy: WALL_SCREEN.label,
    });
    if (!completed) {
      res.status(404).json({ error: "That task is already done or gone." });
      return;
    }
    const screenId = scope.screen?.id ?? null;
    const { before } = completed;
    rememberWallMaintenanceDone(scope.householdId, screenId, taskId, {
      lastCompletedAt: before.lastCompletedAt,
      lastCompletedBy: before.lastCompletedBy,
      nextDueDate: before.nextDueDate,
      isCompleted: before.isCompleted,
    }, completed.after);
    // A kids' job set up meanwhile moves on with the task.
    await keepKidJobInStep(scope.householdId, taskId);
    const [home] = await db.select({ name: propertiesTable.name }).from(propertiesTable).where(eq(propertiesTable.id, before.propertyId)).limit(1);
    await recordActivity({
      householdId: scope.householdId,
      kind: "maintenance.done",
      actor: WALL_SCREEN,
      target: before.title,
      detail: home?.name ?? null,
    });
    res.json({ ok: true, kidJob: false, nextDueDate: isFinished({ scheduleType: before.scheduleType, isCompleted: completed.after.isCompleted }) ? null : completed.after.nextDueDate, undoMs: MAINTENANCE_UNDO_WINDOW_MS });
  } catch (err) {
    req.log.error({ err: { name: (err as Error)?.name } }, "Failed to mark maintenance done from the wall screen");
    res.status(500).json({ error: "Internal server error" });
  }
});

// Undo for a task this screen just marked done (lib/kioskMaintenanceUndo.ts):
// only its own completion from the last few seconds, only while the task
// still shows it, and only once.
router.post("/kiosk/maintenance/:id/undo", requireKioskPairing, async (req, res) => {
  try {
    const scope = getKioskScope(res);
    const taskId = taskIdFrom(req.params.id);
    if (!taskId) {
      res.status(400).json({ error: "Invalid id" });
      return;
    }
    const taken = takeWallMaintenanceDone(scope.householdId, scope.screen?.id ?? null, taskId);
    if (!taken) {
      res.status(409).json({ error: "Too late to undo. A parent can change it in the app." });
      return;
    }
    const undone = await undoWallMaintenanceDone(db, { taskId, propertyIds: scope.propertyIds, ...taken });
    if (!undone) {
      res.status(409).json({ error: "Too late to undo. A parent can change it in the app." });
      return;
    }
    await keepKidJobInStep(scope.householdId, taskId);
    const [home] = await db.select({ name: propertiesTable.name }).from(propertiesTable).where(eq(propertiesTable.id, undone.propertyId)).limit(1);
    await recordActivity({
      householdId: scope.householdId,
      kind: "maintenance.undone",
      actor: WALL_SCREEN,
      target: undone.title,
      detail: home?.name ?? null,
    });
    res.json({ ok: true });
  } catch (err) {
    req.log.error({ err: { name: (err as Error)?.name } }, "Failed to undo maintenance from the wall screen");
    res.status(500).json({ error: "Internal server error" });
  }
});

/** Whether the wall shows the Maintenance tab: the household has a home task that isn't finished (vehicles don't count). */
export async function hasWallMaintenance(propertyIds: number[]): Promise<boolean> {
  if (!propertyIds.length) return false;
  const [row] = await db.select({ id: maintenanceTasksTable.id }).from(maintenanceTasksTable).where(and(
    inArray(maintenanceTasksTable.propertyId, propertyIds),
    ne(maintenanceTasksTable.category, "vehicle"),
    not(and(eq(maintenanceTasksTable.scheduleType, "one-time"), eq(maintenanceTasksTable.isCompleted, true))!),
  )).limit(1);
  return !!row;
}

export default router;
