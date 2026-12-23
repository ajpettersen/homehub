// Kids' maintenance jobs and the wall's Done/Undo against a real Postgres:
// everything runs inside one transaction, in a throwaway schema built from the
// real migrations, and is rolled back at the end, so the database the test
// points at is left untouched. Then the parents-only routes over HTTP, which
// refuse before they touch the database.
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { readFile } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import path from "node:path";
import express from "express";
import { and, eq, sql } from "drizzle-orm";
import { db, pool, choresTable, maintenanceKidJobChoresTable, maintenanceTasksTable } from "@workspace/db";
import { balanceOf, takeBackChorePoints } from "../src/lib/chorePoints";
import { dropGrabbedChore, expireGrabbedChores, grabChore } from "../src/lib/choreGrabs";
import { approveChoreTx, completeChoreTx } from "../src/routes/chores";
import {
  declinedKidJob,
  dropOpenKidJob,
  keepKidJobInStep,
  kidJobChoreIds,
  kidJobsFor,
  pendingKidJobs,
  removeKidJob,
  setKidJob,
  syncKidJobsIn,
} from "../src/lib/maintenanceKidJobs";
import { completeMaintenanceTask, completionChanges } from "../src/lib/maintenanceComplete";
import {
  MAINTENANCE_UNDO_WINDOW_MS,
  rememberWallMaintenanceDone,
  resetWallMaintenanceDone,
  stillAsCompleted,
  takeWallMaintenanceDone,
  undoWallMaintenanceDone,
} from "../src/lib/kioskMaintenanceUndo";
import maintenanceKidJobsRouter from "../src/routes/maintenanceKidJobs";

class Rollback extends Error {}

// ── Completion math (pure) ───────────────────────────────────────────────────
const recurring = completionChanges({ scheduleType: "recurring", frequencyDays: 30, nextDueDate: "2026-12-20", isCompleted: false }, "2026-12-23", "Wall screen");
assert.deepEqual(recurring, { lastCompletedAt: new Date("2026-12-23T12:00:00Z"), lastCompletedBy: "Wall screen", nextDueDate: "2027-01-22", isCompleted: false });
const oneOff = completionChanges({ scheduleType: "one-time", frequencyDays: null, nextDueDate: "2026-12-20", isCompleted: false }, "2026-12-23", null);
assert.deepEqual(oneOff, { lastCompletedAt: new Date("2026-12-23T12:00:00Z"), lastCompletedBy: null, nextDueDate: "2026-12-20", isCompleted: true });

// ── The wall's Undo memory (pure) ────────────────────────────────────────────
const before = { lastCompletedAt: null, lastCompletedBy: null, nextDueDate: "2026-12-20", isCompleted: false };
resetWallMaintenanceDone();
rememberWallMaintenanceDone(1, "screen-a", 5, before, recurring, 1_000_000);
assert.equal(takeWallMaintenanceDone(1, "screen-b", 5, 1_000_500), null, "another screen can't undo it");
assert.equal(takeWallMaintenanceDone(2, "screen-a", 5, 1_000_500), null, "nor another household");
assert.deepEqual(takeWallMaintenanceDone(1, "screen-a", 5, 1_005_000), { before, after: recurring });
assert.equal(takeWallMaintenanceDone(1, "screen-a", 5, 1_005_100), null, "once");
rememberWallMaintenanceDone(1, "screen-a", 6, before, recurring, 2_000_000);
assert.equal(takeWallMaintenanceDone(1, "screen-a", 6, 2_000_000 + MAINTENANCE_UNDO_WINDOW_MS + 1), null, "too late");
assert.equal(stillAsCompleted(recurring, recurring), true);
assert.equal(stillAsCompleted({ ...recurring, nextDueDate: "2027-02-01" }, recurring), false);
assert.equal(stillAsCompleted({ ...recurring, lastCompletedAt: new Date("2026-12-24T12:00:00Z") }, recurring), false);

const migrations = Object.fromEntries(await Promise.all([
  "0058_chore_points.sql",
  "0064_kids_requests_and_points_cash.sql",
  "0077_chores_up_for_grabs.sql",
  "0093_kid_routines.sql",
  "0126_chore_start_date.sql",
  "0145_chore_grab_expiry_drop.sql",
  "0147_maintenance_kid_jobs.sql",
].map(async file => [file.slice(0, 4), await readFile(path.resolve(process.cwd(), "../../lib/db/migrations", file), "utf8")])));

const schemaName = `kid_jobs_test_${crypto.randomUUID().replaceAll("-", "")}`;

try {
  await db.transaction(async tx => {
    await tx.execute(sql.raw(`CREATE SCHEMA "${schemaName}"; SET LOCAL search_path TO "${schemaName}";`));
    await tx.execute(sql.raw(`
      CREATE TABLE households (id serial PRIMARY KEY);
      -- The household's clock (lib/householdClock.ts), read by bonus chores' drop rules.
      CREATE TABLE workout_preferences (household_id integer, timezone text);
      CREATE TABLE household_notification_preferences (household_id integer, timezone text);
      CREATE TABLE properties (id serial PRIMARY KEY, household_id integer, name text NOT NULL, type text NOT NULL DEFAULT 'house');
      CREATE TABLE family_members (
        id serial PRIMARY KEY,
        household_id integer NOT NULL REFERENCES households(id),
        name text NOT NULL,
        role text NOT NULL,
        color text NOT NULL DEFAULT '#000',
        birth_date date,
        CONSTRAINT family_members_id_household_key UNIQUE (id, household_id)
      );
      CREATE TABLE chores (
        id serial PRIMARY KEY,
        title text NOT NULL,
        assignee_id integer,
        property_id integer NOT NULL,
        frequency text NOT NULL DEFAULT 'weekly',
        due_date date,
        completed_at timestamptz,
        completed_by text,
        points integer NOT NULL DEFAULT 10,
        reward_cents integer NOT NULL DEFAULT 0,
        bundle_items jsonb NOT NULL DEFAULT '[]',
        status text NOT NULL DEFAULT 'open',
        completion_note text,
        created_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE TABLE maintenance_tasks (
        id serial PRIMARY KEY,
        title text NOT NULL,
        canonical_key text,
        description text,
        property_id integer NOT NULL REFERENCES properties(id) ON DELETE CASCADE,
        category text NOT NULL DEFAULT 'other',
        assignee_id integer,
        frequency_days integer,
        schedule_type text NOT NULL DEFAULT 'recurring',
        is_completed boolean NOT NULL DEFAULT false,
        is_cleaner_task boolean NOT NULL DEFAULT false,
        last_completed_at timestamptz,
        last_completed_by text,
        start_date date,
        next_due_date date NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE TABLE wallet_transactions (
        id serial PRIMARY KEY, household_id integer NOT NULL, member_id integer NOT NULL,
        amount_cents integer NOT NULL, type text NOT NULL, description text NOT NULL,
        chore_id integer, occurrence_key text, created_by text NOT NULL, created_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE TABLE kiosk_reminders (id serial PRIMARY KEY, household_id integer NOT NULL);
      CREATE TABLE grocery_lists (id serial PRIMARY KEY);
      INSERT INTO households (id) VALUES (1), (2);
      INSERT INTO properties (id, household_id, name, type) VALUES (1, 1, 'Home', 'house'), (2, 1, 'Cabin', 'cabin'), (3, 2, 'Theirs', 'house');
      INSERT INTO family_members (id, household_id, name, role) VALUES
        (1, 1, 'Sam', 'child'), (2, 1, 'Mom', 'parent'), (3, 2, 'Other kid', 'child'), (4, 1, 'Ava', 'child');
    `));

    // Before 0147: no kids' jobs, and nothing fails.
    assert.equal((await kidJobsFor(tx, 1)).size, 0);
    assert.deepEqual(await pendingKidJobs(tx, 1), []);
    assert.equal((await kidJobChoreIds(tx, [1, 2])).size, 0);

    for (const key of ["0058", "0064", "0077", "0093", "0126", "0145", "0147"]) await tx.execute(sql.raw(migrations[key]));
    // Twice is safe.
    await tx.execute(sql.raw(migrations["0147"]));

    const H = 1;
    const SAM = 1;
    const AVA = 4;
    const scope = { householdId: H, propertyIds: [1, 2] };
    const today = "2026-12-23";
    const [garage, filter, dock, gutters] = await tx.insert(maintenanceTasksTable).values([
      { title: "Sweep the garage", propertyId: 1, category: "yard", frequencyDays: 30, nextDueDate: "2026-12-24", description: "secret notes" },
      { title: "Change furnace filter", propertyId: 1, category: "filter", frequencyDays: 90, nextDueDate: "2026-12-20" },
      { title: "Stain the dock", propertyId: 2, category: "seasonal", scheduleType: "one-time", nextDueDate: "2026-12-30" },
      { title: "Clean gutters", propertyId: 1, category: "yard", frequencyDays: 180, nextDueDate: "2026-12-26" },
    ]).returning();

    const openJob = async (taskId: number) => {
      const rows = await tx.select({ chore: choresTable }).from(maintenanceKidJobChoresTable)
        .innerJoin(choresTable, eq(choresTable.id, maintenanceKidJobChoresTable.choreId))
        .where(and(eq(maintenanceKidJobChoresTable.taskId, taskId), eq(maintenanceKidJobChoresTable.open, true)));
      assert.ok(rows.length <= 1, "at most one open job per task");
      return rows[0]?.chore ?? null;
    };
    const taskRow = async (id: number) => (await tx.select().from(maintenanceTasksTable).where(eq(maintenanceTasksTable.id, id)))[0];

    // ── A parent's setting ─────────────────────────────────────────────────
    assert.equal(await setKidJob(tx, { householdId: H, taskId: garage.id, points: 20, memberId: 2, by: "mom" }), "notKid", "never a parent");
    assert.equal(await setKidJob(tx, { householdId: H, taskId: garage.id, points: 20, memberId: 3, by: "mom" }), "notKid", "never another household's kid");
    assert.equal(await setKidJob(tx, { householdId: 2, taskId: garage.id, points: 20, memberId: 3, by: "x" }), "missing", "never another household's task");
    assert.equal(await openJob(garage.id), null);
    assert.equal(await setKidJob(tx, { householdId: H, taskId: garage.id, points: 20, memberId: SAM, by: "mom" }), "ok");
    const job1 = await openJob(garage.id);
    assert.ok(job1);
    assert.deepEqual(
      { title: job1.title, assigneeId: job1.assigneeId, propertyId: job1.propertyId, points: job1.points, rewardCents: job1.rewardCents, frequency: job1.frequency, dueDate: job1.dueDate, startDate: job1.startDate, status: job1.status },
      { title: "Sweep the garage", assigneeId: SAM, propertyId: 1, points: 20, rewardCents: 0, frequency: "once", dueDate: "2026-12-24", startDate: "2026-12-10", status: "open" },
    );
    // Changing the stars changes the same job.
    assert.equal(await setKidJob(tx, { householdId: H, taskId: garage.id, points: 25, memberId: SAM, by: "mom" }), "ok");
    const job1b = await openJob(garage.id);
    assert.equal(job1b?.id, job1.id);
    assert.equal(job1b?.points, 25);
    assert.deepEqual([...await kidJobChoreIds(tx, [job1.id, 999_999])], [job1.id]);

    // A task edited in the app: its job follows.
    await tx.update(maintenanceTasksTable).set({ title: "Sweep out the garage" }).where(eq(maintenanceTasksTable.id, garage.id));
    await keepKidJobInStep(H, garage.id, tx);
    assert.equal((await openJob(garage.id))?.title, "Sweep out the garage");

    // ── A kid checks it off: it waits for a parent, nothing paid ─────────
    const done = await completeChoreTx(job1.id, scope, "Sam", null, today, tx);
    assert.equal(done.kind, "ok");
    assert.equal(done.kind === "ok" && done.status, "pending");
    assert.equal(done.kind === "ok" && done.pointsEarned, 0);
    assert.equal(done.kind === "ok" && done.kidJob, true);
    assert.equal(await balanceOf(tx, H, SAM), 0, "no stars before a parent says yes");
    assert.equal((await taskRow(garage.id)).nextDueDate, "2026-12-24", "the task isn't done yet either");
    assert.deepEqual((await pendingKidJobs(tx, H)).map(job => job.memberId), [SAM], "Home's Needs a look");
    const again = await completeChoreTx(job1.id, scope, "Sam", null, today, tx);
    assert.equal(again.kind === "missing" || again.kind === "conflict", true, "can't be checked off twice");
    // A sync while it waits leaves it alone.
    await keepKidJobInStep(H, garage.id, tx);
    assert.equal((await openJob(garage.id))?.status, "pending");

    // ── A parent approves: stars once, the task done, the next job out ───
    const approved = await approveChoreTx(job1.id, scope, "mom", "2026-12-24", tx);
    assert.equal(approved.kind, "ok");
    assert.deepEqual(approved.kind === "ok" && approved.kidJob, { taskCompleted: true });
    assert.equal(await balanceOf(tx, H, SAM), 25);
    const afterApprove = await taskRow(garage.id);
    assert.equal(afterApprove.nextDueDate, "2027-01-22", "30 days from the kid's day, not the approval's");
    assert.equal(afterApprove.lastCompletedBy, "Sam");
    assert.equal(afterApprove.lastCompletedAt?.toISOString(), "2026-12-23T12:00:00.000Z");
    const job2 = await openJob(garage.id);
    assert.ok(job2 && job2.id !== job1.id, "the next job");
    assert.equal(job2.dueDate, "2027-01-22");
    assert.equal(job2.points, 25);
    assert.equal(job2.assigneeId, SAM);
    // Approving again pays nothing and moves nothing.
    const twice = await approveChoreTx(job1.id, scope, "mom", "2026-12-24", tx);
    assert.equal(twice.kind, "ok");
    assert.deepEqual(twice.kind === "ok" && twice.kidJob, { taskCompleted: false });
    assert.equal(await balanceOf(tx, H, SAM), 25);
    assert.equal((await taskRow(garage.id)).nextDueDate, "2027-01-22");
    assert.equal((await openJob(garage.id))?.id, job2.id);
    const credits = await tx.execute<{ n: string }>(sql`SELECT count(*) AS n FROM point_transactions WHERE chore_id = ${job1.id}`);
    assert.equal(Number(credits.rows[0].n), 1, "exactly one ledger row");
    // Another household's parent can't approve it.
    const foreign = await approveChoreTx(job2.id, { householdId: 2, propertyIds: [3] }, "x", today, tx);
    assert.equal(foreign.kind, "missing");
    // A parent taking the stars back doesn't reopen a job whose task is done.
    const [credit] = (await tx.execute<{ id: number }>(sql`SELECT id FROM point_transactions WHERE chore_id = ${job1.id} AND type = 'chore'`)).rows;
    const back = await takeBackChorePoints(tx, { householdId: H, transactionId: credit.id, createdBy: "mom" });
    assert.equal(back.kind === "ok" && back.reopened, false);
    assert.equal(await balanceOf(tx, H, SAM), 0);

    // Bonus chores (lib/choreGrabs.ts) never reach a job: it isn't a posting to grab,
    // nor a grabbed copy to drop or let run out, so no 'grab_cost' row is ever written for one.
    assert.equal((await grabChore({ householdId: H, propertyIds: [1, 2], postingId: job2.id, memberId: AVA, today }, tx)).kind, "missing");
    assert.equal((await dropGrabbedChore({ householdId: H, propertyIds: [1, 2], choreId: job2.id, memberId: SAM, expectedCost: 0 }, tx)).kind, "missing");
    assert.deepEqual(await expireGrabbedChores({ propertyIds: [1, 2], now: new Date("2027-03-01T00:00:00Z") }, tx), []);
    const grabCosts = await tx.execute<{ n: string }>(sql`SELECT count(*) AS n FROM point_transactions WHERE type = 'grab_cost'`);
    assert.equal(Number(grabCosts.rows[0].n), 0);
    assert.equal((await openJob(garage.id))?.id, job2.id, "the job is still open and unchanged");

    // ── Any kid: the screen asks who did it ─────────────────────────────
    assert.equal(await setKidJob(tx, { householdId: H, taskId: dock.id, points: 10, memberId: null, by: "mom" }), "ok");
    const anyJob = await openJob(dock.id);
    assert.equal(anyJob?.assigneeId, null);
    for (const doer of [null, 2, 3, 999]) {
      const result = await completeChoreTx(anyJob!.id, scope, "Wall screen", null, today, tx, doer);
      assert.equal(result.kind, "conflict", `doer ${doer}`);
      assert.equal(result.kind === "conflict" && "code" in result && result.code, "pickKid");
    }
    const avaDid = await completeChoreTx(anyJob!.id, scope, "Wall screen", null, today, tx, AVA);
    assert.equal(avaDid.kind === "ok" && avaDid.status, "pending");
    assert.equal(avaDid.kind === "ok" && avaDid.chore.assigneeId, AVA);
    assert.equal(avaDid.kind === "ok" && avaDid.chore.completedBy, "Ava");
    // Declined: open again, for any kid.
    await tx.update(choresTable).set({ status: "open", completedAt: null, completedBy: null, completionNote: null }).where(eq(choresTable.id, anyJob!.id));
    await declinedKidJob(H, anyJob!.id, tx);
    const reopened = await openJob(dock.id);
    assert.equal(reopened?.id, anyJob!.id);
    assert.equal(reopened?.assigneeId, null, "back to any kid");
    assert.equal(await balanceOf(tx, H, AVA), 0);
    // Then done and approved: a one-off finishes, and no next job.
    assert.equal((await completeChoreTx(anyJob!.id, scope, "Wall screen", null, today, tx, AVA)).kind, "ok");
    const approvedAny = await approveChoreTx(anyJob!.id, scope, "mom", today, tx);
    assert.deepEqual(approvedAny.kind === "ok" && approvedAny.kidJob, { taskCompleted: true });
    assert.equal(await balanceOf(tx, H, AVA), 10);
    assert.equal((await taskRow(dock.id)).isCompleted, true);
    assert.equal(await openJob(dock.id), null, "a finished one-off has no next job");
    assert.equal(await setKidJob(tx, { householdId: H, taskId: dock.id, points: 10, memberId: null, by: "mom" }), "finished");

    // ── Done some other way while it waited: the kid still gets the stars ──
    assert.equal(await setKidJob(tx, { householdId: H, taskId: filter.id, points: 5, memberId: SAM, by: "mom" }), "ok");
    const filterJob = (await openJob(filter.id))!;
    assert.equal((await completeChoreTx(filterJob.id, scope, "Sam", null, today, tx)).kind, "ok");
    const adult = await completeMaintenanceTask(tx, { taskId: filter.id, propertyIds: scope.propertyIds, completionDate: today, completedBy: "Mom" });
    assert.equal(adult?.after.nextDueDate, "2027-03-23");
    await keepKidJobInStep(H, filter.id, tx);
    assert.equal((await openJob(filter.id))?.status, "pending", "a waiting job is never changed by a sync");
    const filterApproved = await approveChoreTx(filterJob.id, scope, "mom", today, tx);
    assert.deepEqual(filterApproved.kind === "ok" && filterApproved.kidJob, { taskCompleted: false }, "not marked done twice");
    assert.equal((await taskRow(filter.id)).nextDueDate, "2027-03-23");
    assert.equal(await balanceOf(tx, H, SAM), 5);
    assert.equal((await openJob(filter.id))?.dueDate, "2027-03-23", "the next job follows the task");

    // ── A task done in the app without telling the job: the wall's sync catches up ──
    assert.equal(await setKidJob(tx, { householdId: H, taskId: gutters.id, points: 15, memberId: AVA, by: "mom" }), "ok");
    await tx.update(maintenanceTasksTable).set({ nextDueDate: "2027-06-24" }).where(eq(maintenanceTasksTable.id, gutters.id));
    await syncKidJobsIn(H, scope.propertyIds, tx);
    assert.equal((await openJob(gutters.id))?.dueDate, "2027-06-24");
    assert.equal((await openJob(gutters.id))?.startDate, "2027-06-10");

    // ── Turned off: an untouched job goes, a waiting one stays for a parent ──
    assert.equal(await removeKidJob(tx, { householdId: H, taskId: gutters.id }), "ok");
    assert.equal(await openJob(gutters.id), null);
    assert.equal(await removeKidJob(tx, { householdId: 2, taskId: filter.id }), "missing");
    const nextFilter = (await openJob(filter.id))!;
    assert.equal((await completeChoreTx(nextFilter.id, scope, "Sam", null, "2027-03-23", tx)).kind, "ok");
    assert.equal(await removeKidJob(tx, { householdId: H, taskId: filter.id }), "ok");
    assert.equal((await openJob(filter.id))?.id, nextFilter.id, "still waiting for a parent");
    const lastApprove = await approveChoreTx(nextFilter.id, scope, "mom", "2027-03-23", tx);
    assert.deepEqual(lastApprove.kind === "ok" && lastApprove.kidJob, { taskCompleted: true });
    assert.equal(await openJob(filter.id), null, "no next job once it's off");
    assert.equal(await balanceOf(tx, H, SAM), 10);

    // ── A task deleted: its untouched job goes with it ──────────────────
    assert.equal(await setKidJob(tx, { householdId: H, taskId: gutters.id, points: 15, memberId: AVA, by: "mom" }), "ok");
    const doomed = (await openJob(gutters.id))!;
    await dropOpenKidJob(tx, gutters.id);
    await tx.delete(maintenanceTasksTable).where(eq(maintenanceTasksTable.id, gutters.id));
    assert.equal((await tx.select().from(choresTable).where(eq(choresTable.id, doomed.id))).length, 0);

    // ── The wall's Done and Undo on an ordinary task ────────────────────
    const [lights] = await tx.insert(maintenanceTasksTable).values({ title: "Test smoke alarms", propertyId: 2, frequencyDays: 180, nextDueDate: "2026-12-22" }).returning();
    const wall = await completeMaintenanceTask(tx, { taskId: lights.id, propertyIds: scope.propertyIds, completionDate: today, completedBy: "Wall screen" });
    assert.ok(wall);
    assert.equal(wall.after.nextDueDate, "2027-06-21");
    assert.equal(await completeMaintenanceTask(tx, { taskId: lights.id, propertyIds: [3], completionDate: today, completedBy: "x" }), null, "another household's screen");
    const was = { lastCompletedAt: wall.before.lastCompletedAt, lastCompletedBy: wall.before.lastCompletedBy, nextDueDate: wall.before.nextDueDate, isCompleted: wall.before.isCompleted };
    const undone = await undoWallMaintenanceDone(tx, { taskId: lights.id, propertyIds: scope.propertyIds, before: was, after: wall.after });
    assert.deepEqual(undone, { title: "Test smoke alarms", propertyId: 2 });
    const restored = await taskRow(lights.id);
    assert.deepEqual({ next: restored.nextDueDate, by: restored.lastCompletedBy, at: restored.lastCompletedAt }, { next: "2026-12-22", by: null, at: null });
    // Changed since (a second Done, then someone edits it): Undo leaves it.
    const second = await completeMaintenanceTask(tx, { taskId: lights.id, propertyIds: scope.propertyIds, completionDate: today, completedBy: "Wall screen" });
    await tx.update(maintenanceTasksTable).set({ nextDueDate: "2027-05-01" }).where(eq(maintenanceTasksTable.id, lights.id));
    assert.equal(await undoWallMaintenanceDone(tx, { taskId: lights.id, propertyIds: scope.propertyIds, before: was, after: second!.after }), null);
    assert.equal((await taskRow(lights.id)).nextDueDate, "2027-05-01");

    throw new Rollback();
  });
} catch (err) {
  if (!(err instanceof Rollback)) throw err;
}

// ── Parents only, over HTTP: refused before anything is read ───────────────
const app = express();
app.use(express.json());
let who: Record<string, unknown> = {};
app.use((req, res, next) => {
  (req as unknown as { log: unknown }).log = { error() {}, warn() {}, info() {} };
  res.locals.homeHubScope = { householdId: 1, propertyIds: [1], clerkId: "x", ...who };
  next();
});
app.use("/api", maintenanceKidJobsRouter);
const server = app.listen(0);
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
try {
  const calls = [
    ["GET", "/maintenance-kid-jobs", undefined],
    ["PUT", "/maintenance-kid-jobs/1", { points: 10, memberId: null }],
    ["DELETE", "/maintenance-kid-jobs/1", undefined],
  ] as const;
  for (const scopeFor of [
    { role: "cleaner", linkedFamilyMemberId: null },
    { role: "family", linkedFamilyMemberId: null },
    { role: "cleaner", linkedFamilyMemberId: 2 },
  ]) {
    who = scopeFor;
    for (const [method, url, body] of calls) {
      const res = await fetch(base + url, { method, headers: { "content-type": "application/json" }, body: body && JSON.stringify(body) });
      assert.equal(res.status, 403, `${method} ${url} as ${JSON.stringify(scopeFor)}`);
    }
  }
  // A parent's request is checked before it reaches the database.
  who = { role: "family", linkedFamilyMemberId: 2 };
  for (const body of [{ points: 1001 }, { points: -1 }, { points: "lots" }, { points: 5, memberId: "kid" }, { points: 5, memberId: 0 }]) {
    const res = await fetch(`${base}/maintenance-kid-jobs/1`, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    assert.equal(res.status, 400, JSON.stringify(body));
  }
  assert.equal((await fetch(`${base}/maintenance-kid-jobs/abc`, { method: "PUT", headers: { "content-type": "application/json" }, body: "{}" })).status, 400);
} finally {
  server.close();
}

await pool.end();
console.log("maintenance kid jobs tests passed");
