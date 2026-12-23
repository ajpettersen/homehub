/**
 * Kids' maintenance jobs (the owner, 2026-12-23: "Could we earmark some house
 * maintenance as things kids could do to receive stars?"; migration 0147).
 *
 * A parent marks a maintenance task "Kids can do this" in the app: stars
 * (0–1000) and one kid or any kid (`maintenance_kid_jobs`, one row per task;
 * parents only, routes/maintenanceKidJobs.ts). The job itself is an ordinary
 * chore row, a one-off due on the task's due date (lib/maintenanceWallRules.ts
 * `desiredJobChore`), listed in `maintenance_kid_job_chores`, so it shows in
 * Kids → Chores on the wall screen with its picture and stars like any chore.
 *
 * - Checking it off (the wall screen, voice or the app) never pays anything:
 *   it waits for a parent like a paid chore (`checkOffKidJob`, called from
 *   completeChoreTx). A job for any kid needs the kid who did it.
 * - A parent approves it where paid chores are approved (POST
 *   /api/chores/:id/approve): the stars are paid once through the ledger,
 *   the maintenance task is marked done from the kid's own day (its next due
 *   date set), and the next job is made (`approveKidJob`). Declining reopens
 *   the job.
 * - At most one open job per task (a partial unique index), kept in step with
 *   the task and the setting by `syncKidJob`: an edited title or due date, a
 *   task someone else marked done, a changed kid or star count, the setting
 *   turned off. A job already waiting for a parent is never changed by it.
 *
 * Before 0147 is applied every read here answers "no kids' jobs" and the
 * chores work exactly as before. Kept free of the logger so tests can bundle it.
 */
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import {
  db,
  choresTable,
  familyMembersTable,
  maintenanceKidJobChoresTable,
  maintenanceKidJobsTable,
  maintenanceTasksTable,
  propertiesTable,
} from "@workspace/db";
import { isMissingTable } from "./dbErrors";
import { completeMaintenanceTask } from "./maintenanceComplete";
import { desiredJobChore, isFinished, jobChoreMatches, jobCompletionDay, taskStillDueFor } from "./maintenanceWallRules";

type Db = typeof db;
type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];
type Executor = Db | Tx;

/** The first key of the job's advisory lock (the second is the task id): its own space, apart from other locks. */
const JOB_LOCK = 1_470_147;

export class KidJobsNeedMigration extends Error {
  constructor() { super("maintenance_kid_jobs is missing"); this.name = "KidJobsNeedMigration"; }
}

/**
 * `read` in its own savepoint, null while 0147 isn't applied. Inside a
 * transaction a missing table would otherwise abort the whole thing (a chore
 * check-off, an approval).
 */
async function unlessMissing<T>(ex: Executor, read: (sp: Tx) => Promise<T>): Promise<T | null> {
  try {
    return await ex.transaction(read);
  } catch (err) {
    if (isMissingTable(err)) return null;
    throw err;
  }
}

/** The job row a chore belongs to, or null (not a job, or before 0147). */
export async function kidJobForChore(ex: Executor, choreId: number, lock = false) {
  const found = await unlessMissing(ex, async sp => {
    const query = sp.select().from(maintenanceKidJobChoresTable).where(eq(maintenanceKidJobChoresTable.choreId, choreId)).limit(1);
    const [row] = lock ? await query.for("update") : await query;
    return row ?? false;
  });
  return found || null;
}

/** Which of these chores are kids' jobs (an empty set before 0147). */
export async function kidJobChoreIds(ex: Executor, choreIds: number[]): Promise<Set<number>> {
  if (!choreIds.length) return new Set();
  const rows = await unlessMissing(ex, sp => sp.select({ choreId: maintenanceKidJobChoresTable.choreId })
    .from(maintenanceKidJobChoresTable).where(inArray(maintenanceKidJobChoresTable.choreId, choreIds)));
  return new Set((rows ?? []).map(row => row.choreId));
}

/** A household's kids' job settings by task id, with the open job's chore (empty before 0147). */
export async function kidJobsFor(ex: Executor, householdId: number) {
  const rows = await unlessMissing(ex, sp => sp.select({
    taskId: maintenanceKidJobsTable.taskId,
    points: maintenanceKidJobsTable.points,
    memberId: maintenanceKidJobsTable.memberId,
    choreId: maintenanceKidJobChoresTable.choreId,
    choreStatus: choresTable.status,
    choreAssigneeId: choresTable.assigneeId,
  }).from(maintenanceKidJobsTable)
    .leftJoin(maintenanceKidJobChoresTable, and(
      eq(maintenanceKidJobChoresTable.taskId, maintenanceKidJobsTable.taskId),
      eq(maintenanceKidJobChoresTable.open, true),
    ))
    .leftJoin(choresTable, eq(choresTable.id, maintenanceKidJobChoresTable.choreId))
    .where(eq(maintenanceKidJobsTable.householdId, householdId)));
  return new Map((rows ?? []).map(row => [row.taskId, row]));
}

/** Kids' jobs waiting for a parent: who did each and when (Home's "Needs a look"; empty before 0147). */
export async function pendingKidJobs(ex: Executor, householdId: number): Promise<Array<{ memberId: number; createdAt: Date }>> {
  const rows = await unlessMissing(ex, sp => sp.select({ memberId: choresTable.assigneeId, completedAt: choresTable.completedAt })
    .from(maintenanceKidJobChoresTable)
    .innerJoin(choresTable, eq(choresTable.id, maintenanceKidJobChoresTable.choreId))
    .where(and(
      eq(maintenanceKidJobChoresTable.householdId, householdId),
      eq(maintenanceKidJobChoresTable.open, true),
      eq(choresTable.status, "pending"),
    )));
  return (rows ?? []).flatMap(row => row.memberId !== null && row.completedAt ? [{ memberId: row.memberId, createdAt: row.completedAt }] : []);
}

async function lockJob(tx: Tx, taskId: number) {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(${JOB_LOCK}::int4, ${taskId}::int4)`);
}

/** The household's task (its property in the household), or null. */
async function householdTask(tx: Tx, householdId: number, taskId: number) {
  const [row] = await tx.select({ task: maintenanceTasksTable }).from(maintenanceTasksTable)
    .innerJoin(propertiesTable, eq(propertiesTable.id, maintenanceTasksTable.propertyId))
    .where(and(eq(maintenanceTasksTable.id, taskId), eq(propertiesTable.householdId, householdId)))
    .limit(1);
  return row?.task ?? null;
}

/**
 * Brings a task's open job in step with the task and its setting. Run inside a
 * transaction (it takes the job's lock). Throws KidJobsNeedMigration before 0147.
 * - No setting, or the task is gone or finished: an untouched open job goes.
 * - A setting and no open job: one is made.
 * - An untouched open job: its title, home, kid, stars and dates follow.
 * - A job waiting for a parent: left alone; the approval decides.
 */
export async function syncKidJob(tx: Tx, householdId: number, taskId: number): Promise<void> {
  try {
    await tx.transaction(sp => syncKidJobIn(sp, householdId, taskId));
  } catch (err) {
    if (isMissingTable(err)) throw new KidJobsNeedMigration();
    throw err;
  }
}

async function syncKidJobIn(tx: Tx, householdId: number, taskId: number): Promise<void> {
  await lockJob(tx, taskId);
  const task = await householdTask(tx, householdId, taskId);
  const [job] = await tx.select().from(maintenanceKidJobsTable).where(and(
    eq(maintenanceKidJobsTable.taskId, taskId),
    eq(maintenanceKidJobsTable.householdId, householdId),
  )).limit(1);
  const [open] = await tx.select({ link: maintenanceKidJobChoresTable, chore: choresTable }).from(maintenanceKidJobChoresTable)
    .innerJoin(choresTable, eq(choresTable.id, maintenanceKidJobChoresTable.choreId))
    .where(and(eq(maintenanceKidJobChoresTable.taskId, taskId), eq(maintenanceKidJobChoresTable.open, true)))
    .limit(1).for("update");
  const wanted = task && job && !isFinished(task) ? desiredJobChore(task, job) : null;

  if (open) {
    const { chore } = open;
    if (chore.status === "approved") {
      // Approved some other way: it's history now, and a new job follows below.
      await tx.update(maintenanceKidJobChoresTable).set({ open: false }).where(eq(maintenanceKidJobChoresTable.choreId, chore.id));
    } else if (chore.status === "open" && !chore.completedAt) {
      if (!wanted) {
        // Turned off, or nothing left to do: the untouched job goes (its link with it).
        await tx.delete(choresTable).where(and(eq(choresTable.id, chore.id), eq(choresTable.status, "open"), isNull(choresTable.completedAt)));
        return;
      }
      if (!jobChoreMatches(chore, wanted)) {
        await tx.update(choresTable).set(wanted).where(and(eq(choresTable.id, chore.id), eq(choresTable.status, "open"), isNull(choresTable.completedAt)));
      }
      return;
    } else {
      // Waiting for a parent.
      return;
    }
  }
  if (!wanted) return;
  const [created] = await tx.insert(choresTable).values({ ...wanted, rewardCents: 0, status: "open" }).returning({ id: choresTable.id });
  await tx.insert(maintenanceKidJobChoresTable).values({ choreId: created.id, taskId, householdId, open: true });
}

/**
 * Keeps every kids' job of a household in step (the wall screen's reads run
 * it, so a task marked done some other way, by the assistant or an edit,
 * still moves its job). One read decides; only jobs that are out of step get
 * a transaction. Nothing before 0147.
 */
export async function syncKidJobsIn(householdId: number, propertyIds: number[], ex: Executor = db): Promise<void> {
  if (!propertyIds.length) return;
  const rows = await unlessMissing(ex, sp => sp.select({
    taskId: maintenanceKidJobsTable.taskId,
    points: maintenanceKidJobsTable.points,
    memberId: maintenanceKidJobsTable.memberId,
    task: maintenanceTasksTable,
    chore: choresTable,
  }).from(maintenanceKidJobsTable)
    .innerJoin(maintenanceTasksTable, eq(maintenanceTasksTable.id, maintenanceKidJobsTable.taskId))
    .leftJoin(maintenanceKidJobChoresTable, and(
      eq(maintenanceKidJobChoresTable.taskId, maintenanceKidJobsTable.taskId),
      eq(maintenanceKidJobChoresTable.open, true),
    ))
    .leftJoin(choresTable, eq(choresTable.id, maintenanceKidJobChoresTable.choreId))
    .where(and(eq(maintenanceKidJobsTable.householdId, householdId), inArray(maintenanceTasksTable.propertyId, propertyIds))));
  if (!rows) return;
  const stale = rows.filter(row => {
    const finished = isFinished(row.task);
    if (!row.chore) return !finished;
    if (row.chore.status === "approved") return true;
    if (row.chore.status !== "open" || row.chore.completedAt) return false;
    return finished || !jobChoreMatches(row.chore, desiredJobChore(row.task, row));
  });
  for (const row of stale) await ex.transaction(tx => syncKidJob(tx, householdId, row.taskId));
}

/** A parent's setting: stars and who. Throws KidJobsNeedMigration before 0147. */
export async function setKidJob(
  ex: Executor,
  args: { householdId: number; taskId: number; points: number; memberId: number | null; by: string },
): Promise<"ok" | "missing" | "notKid" | "finished"> {
  return ex.transaction(async tx => {
    const task = await householdTask(tx, args.householdId, args.taskId);
    if (!task) return "missing";
    if (isFinished(task)) return "finished";
    if (args.memberId !== null) {
      const [kid] = await tx.select({ id: familyMembersTable.id }).from(familyMembersTable).where(and(
        eq(familyMembersTable.id, args.memberId),
        eq(familyMembersTable.householdId, args.householdId),
        eq(familyMembersTable.role, "child"),
      )).limit(1);
      if (!kid) return "notKid";
    }
    try {
      await tx.transaction(sp => sp.insert(maintenanceKidJobsTable).values({
        taskId: args.taskId, householdId: args.householdId, points: args.points, memberId: args.memberId, updatedBy: args.by,
      }).onConflictDoUpdate({
        target: maintenanceKidJobsTable.taskId,
        set: { points: args.points, memberId: args.memberId, updatedBy: args.by, updatedAt: new Date() },
      }));
    } catch (err) {
      if (isMissingTable(err)) throw new KidJobsNeedMigration();
      throw err;
    }
    await syncKidJob(tx, args.householdId, args.taskId);
    return "ok";
  });
}

/** Turns "Kids can do this" off: an untouched job goes; one waiting for a parent stays for them to decide. */
export async function removeKidJob(ex: Executor, args: { householdId: number; taskId: number }): Promise<"ok" | "missing"> {
  return ex.transaction(async tx => {
    const task = await householdTask(tx, args.householdId, args.taskId);
    if (!task) return "missing";
    try {
      await tx.transaction(sp => sp.delete(maintenanceKidJobsTable).where(and(
        eq(maintenanceKidJobsTable.taskId, args.taskId),
        eq(maintenanceKidJobsTable.householdId, args.householdId),
      )));
    } catch (err) {
      if (isMissingTable(err)) throw new KidJobsNeedMigration();
      throw err;
    }
    await syncKidJob(tx, args.householdId, args.taskId);
    return "ok";
  });
}

/**
 * Before a task is deleted: its untouched open job goes with it (a job
 * waiting for a parent stays, and approving it then pays the stars only).
 * Nothing before 0147.
 */
export async function dropOpenKidJob(ex: Executor, taskId: number): Promise<void> {
  await unlessMissing(ex, async sp => {
    const open = await sp.select({ choreId: maintenanceKidJobChoresTable.choreId }).from(maintenanceKidJobChoresTable)
      .where(and(eq(maintenanceKidJobChoresTable.taskId, taskId), eq(maintenanceKidJobChoresTable.open, true)));
    if (!open.length) return true;
    await sp.delete(choresTable).where(and(
      inArray(choresTable.id, open.map(row => row.choreId)),
      eq(choresTable.status, "open"),
      isNull(choresTable.completedAt),
    ));
    return true;
  });
}

export type CheckOffResult =
  | { kind: "notJob" }
  | { kind: "ok"; chore: typeof choresTable.$inferSelect }
  | { kind: "conflict"; error: string; code?: "pickKid" };

/**
 * A kid checks off a job: it waits for a parent (status "pending", no stars
 * yet), whoever's screen it was. A job for any kid becomes the job of `doer`,
 * who must be one of the household's kids. Remembers the kid's own day, so the
 * task's next due date counts from it. Run inside completeChoreTx's
 * transaction with the chore row already locked.
 */
export async function checkOffKidJob(
  tx: Tx,
  args: { householdId: number; chore: typeof choresTable.$inferSelect; completedBy: string; note: string | null; today: string; doer: number | null },
): Promise<CheckOffResult> {
  const link = await kidJobForChore(tx, args.chore.id, true);
  if (!link) return { kind: "notJob" };
  const { chore } = args;
  if (!link.open || chore.status === "approved") return { kind: "conflict", error: "That chore is already done" };
  if (chore.status === "pending" || chore.completedAt) return { kind: "conflict", error: "That chore is already waiting for a parent" };
  let assigneeId = chore.assigneeId;
  let completedBy = args.completedBy;
  if (assigneeId === null) {
    if (args.doer === null) return { kind: "conflict", error: "Pick who did it first", code: "pickKid" };
    const [kid] = await tx.select({ id: familyMembersTable.id, name: familyMembersTable.name }).from(familyMembersTable).where(and(
      eq(familyMembersTable.id, args.doer),
      eq(familyMembersTable.householdId, args.householdId),
      eq(familyMembersTable.role, "child"),
    )).limit(1);
    if (!kid) return { kind: "conflict", error: "Pick who did it first", code: "pickKid" };
    assigneeId = kid.id;
    completedBy = kid.name;
  }
  const [updated] = await tx.update(choresTable).set({
    completedAt: new Date(),
    completedBy,
    completionNote: args.note,
    status: "pending",
    assigneeId,
  }).where(and(eq(choresTable.id, chore.id), isNull(choresTable.completedAt))).returning();
  if (!updated) return { kind: "conflict", error: "That chore is already waiting for a parent" };
  await tx.update(maintenanceKidJobChoresTable).set({ doneOn: args.today }).where(eq(maintenanceKidJobChoresTable.choreId, chore.id));
  return { kind: "ok", chore: updated };
}

/**
 * A parent approves a job (inside the approve route's transaction, after the
 * stars are paid): the task is marked done from the kid's own day if it's
 * still on the occurrence they did, the job closes, and the next one is made.
 * Approving twice does nothing more. Returns null for a chore that isn't a job.
 */
export async function approveKidJob(
  tx: Tx,
  args: { householdId: number; propertyIds: number[]; chore: typeof choresTable.$inferSelect; kidName: string | null; approvalDay: string },
): Promise<{ taskCompleted: boolean } | null> {
  const link = await kidJobForChore(tx, args.chore.id, true);
  if (!link) return null;
  if (!link.open) return { taskCompleted: false };
  let taskCompleted = false;
  if (link.taskId !== null) {
    await lockJob(tx, link.taskId);
    const task = await householdTask(tx, args.householdId, link.taskId);
    if (task && args.propertyIds.includes(task.propertyId) && taskStillDueFor(task, args.chore.dueDate)) {
      const day = jobCompletionDay(link.doneOn ?? null, args.chore.completedAt, args.approvalDay);
      taskCompleted = !!await completeMaintenanceTask(tx, { taskId: task.id, propertyIds: args.propertyIds, completionDate: day, completedBy: args.kidName });
    }
  }
  await tx.update(maintenanceKidJobChoresTable).set({ open: false }).where(eq(maintenanceKidJobChoresTable.choreId, args.chore.id));
  if (link.taskId !== null) await syncKidJob(tx, args.householdId, link.taskId);
  return { taskCompleted };
}

/**
 * After a parent declines a job: it's open again, back to the setting's kid
 * (any kid picks again). A job whose task was deleted meanwhile just goes.
 */
export async function declinedKidJob(householdId: number, choreId: number, ex: Executor = db): Promise<void> {
  const link = await kidJobForChore(ex, choreId);
  if (!link?.open) return;
  if (link.taskId === null) {
    await ex.delete(choresTable).where(and(eq(choresTable.id, choreId), eq(choresTable.status, "open"), isNull(choresTable.completedAt)));
    return;
  }
  await keepKidJobInStep(householdId, link.taskId, ex);
}

/**
 * After a task changed (edited, marked done, its home moved): its kids' job
 * follows, in its own transaction. Nothing before 0147.
 */
export async function keepKidJobInStep(householdId: number, taskId: number, ex: Executor = db): Promise<void> {
  await ex.transaction(tx => syncKidJob(tx, householdId, taskId)).catch(err => {
    if (!(err instanceof KidJobsNeedMigration)) throw err;
  });
}
