// Which chores the wall screen shows, against a real Postgres: a throwaway
// schema inside a transaction that is rolled back, so nothing is left behind.
// The bug: chores made in the app have no due date, and the screen asked only
// for due_date <= today, so they never showed.
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { and, eq, isNull, sql } from "drizzle-orm";
import { db, pool, choresTable } from "@workspace/db";
import { choreLeftToday, choreNotStartedYet, choreOnScreenBy, screenChoreOrder } from "../src/lib/kioskChores";
import { grabChore, grabsFor, openPostings, parseGrabFields } from "../src/lib/choreGrabs";
import { rollMissedChores } from "../src/routes/chores";

// Reading what a parent sends to post a chore up for grabs.
assert.deepEqual(parseGrabFields(undefined, undefined), { ok: true, value: { upForGrabs: false, grabLimit: null } });
assert.deepEqual(parseGrabFields(true, undefined), { ok: true, value: { upForGrabs: true, grabLimit: 1 } });
assert.deepEqual(parseGrabFields(true, 3), { ok: true, value: { upForGrabs: true, grabLimit: 3 } });
for (const bad of [0, 11, 1.5, "lots"]) assert.equal(parseGrabFields(true, bad).ok, false);
assert.equal(parseGrabFields("yes", 1).ok, false);

class Rollback extends Error {}
const schemaName = `kiosk_chores_test_${crypto.randomUUID().replaceAll("-", "")}`;
const today = "2026-12-12";

try {
  await db.transaction(async tx => {
    await tx.execute(sql.raw(`CREATE SCHEMA "${schemaName}"; SET LOCAL search_path TO "${schemaName}";`));
    await tx.execute(sql.raw(`
      CREATE TABLE chores (
        id serial PRIMARY KEY, title text NOT NULL, assignee_id integer, property_id integer NOT NULL,
        frequency text NOT NULL DEFAULT 'weekly', due_date date, completed_at timestamptz, completed_by text,
        points integer NOT NULL DEFAULT 10, reward_cents integer NOT NULL DEFAULT 0,
        bundle_items jsonb NOT NULL DEFAULT '[]', status text NOT NULL DEFAULT 'open',
        completion_note text, created_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE TABLE family_members (id serial PRIMARY KEY, household_id integer NOT NULL, name text NOT NULL, role text NOT NULL);
    `));
    const migration = await readFile(path.resolve(import.meta.dirname, "../../../lib/db/migrations/0077_chores_up_for_grabs.sql"), "utf8");
    await tx.execute(sql.raw(migration));
    await tx.execute(sql.raw(migration)); // safe to run twice
    const startMigration = await readFile(path.resolve(import.meta.dirname, "../../../lib/db/migrations/0126_chore_start_date.sql"), "utf8");
    await tx.execute(sql.raw(startMigration));
    await tx.execute(sql.raw(startMigration)); // safe to run twice
    const add = (title: string, frequency: string, dueDate: string | null, completedAt: Date | null = null) =>
      tx.insert(choresTable).values({ title, propertyId: 1, frequency, dueDate, completedAt, status: completedAt ? "approved" : "open" });
    await add("Clean room (made in the app, no date)", "once", null);
    await add("Feed the dog (daily, no date)", "daily", null);
    await add("Dishes (due today)", "daily", today);
    await add("Trash (weekly, a day overdue)", "weekly", "2026-12-11");
    await add("Science project (one-off, due Friday)", "once", "2026-12-18");
    await add("Mow (weekly, due Tuesday)", "weekly", "2026-12-15");
    // Shown the whole week before (2026-12-17); further off, not yet.
    await add("Vacuum (weekly, due next Friday)", "weekly", "2026-12-18");
    await add("Rake (weekly, due in a week)", "weekly", "2026-12-19");
    await add("Sheets (every two weeks, due in 13 days)", "biweekly", "2026-12-25");
    await add("Windows (every two weeks, due in 14 days)", "biweekly", "2026-12-26");
    await add("Filter (monthly, due in 7 days)", "monthly", "2026-12-19");
    await add("Garage (monthly, due in 8 days)", "monthly", "2026-12-20");
    await add("Daily with a far date (a parent's start)", "daily", "2026-12-20");
    // Overdue by more than a day: off the screen (2026-12-17). A daily chore never is.
    await add("Poster (one-off, due 2 days ago)", "once", "2026-12-10");
    await add("Bins (one-off, due yesterday)", "once", "2026-12-11");
    await add("Old weekly (due 3 days ago)", "weekly", "2026-12-09");
    await add("Brush the dog (daily, old date)", "daily", "2026-12-01");
    await add("Already done", "once", null, new Date());
    // Start dates (0126): before the day it isn't on the screen, whatever its due date says.
    await tx.insert(choresTable).values({ title: "Piano (starts Monday)", propertyId: 1, frequency: "daily", dueDate: "2026-12-14", startDate: "2026-12-14" });
    await tx.insert(choresTable).values({ title: "Book report (one-off, starts Monday)", propertyId: 1, frequency: "once", dueDate: "2026-12-18", startDate: "2026-12-14" });
    await tx.insert(choresTable).values({ title: "Undated, starts tomorrow", propertyId: 1, frequency: "weekly", startDate: "2026-12-13" });
    await tx.insert(choresTable).values({ title: "Started yesterday (no date)", propertyId: 1, frequency: "daily", startDate: "2026-12-11" });
    // A posting is listed separately, never as an ordinary chore.
    const [posting] = await tx.insert(choresTable).values({ title: "Wash the car (bonus)", propertyId: 1, frequency: "once", points: 25, upForGrabs: true, grabLimit: 2 }).returning();

    const rows = await tx.select({ title: choresTable.title }).from(choresTable)
      .where(and(isNull(choresTable.completedAt), choreOnScreenBy(today)))
      .orderBy(...screenChoreOrder(today));
    // Today's and overdue first, then undated, then the ones due later, soonest first.
    assert.deepEqual(rows.map(row => row.title), [
      "Brush the dog (daily, old date)",
      "Trash (weekly, a day overdue)",
      "Bins (one-off, due yesterday)",
      "Dishes (due today)",
      "Clean room (made in the app, no date)",
      "Feed the dog (daily, no date)",
      "Started yesterday (no date)",
      "Mow (weekly, due Tuesday)",
      "Science project (one-off, due Friday)",
      "Vacuum (weekly, due next Friday)",
      "Filter (monthly, due in 7 days)",
      "Sheets (every two weeks, due in 13 days)",
    ]);
    // Missed chores (2026-12-17). The one-off two days overdue is off the screen but still in the
    // app's list (no filter there), date unchanged, for a parent to reschedule or delete.
    const all = await tx.select().from(choresTable).where(isNull(choresTable.completedAt));
    assert.equal(all.find(row => row.title === "Poster (one-off, due 2 days ago)")?.dueDate, "2026-12-10");
    // The missed weekly moves to its next Wednesday; the one a day overdue, daily ones and one-offs don't.
    // Saturday noon in Chicago (the test's today).
    const moved = await rollMissedChores(all, [1], "America/Chicago", tx, new Date("2026-12-12T18:00:00Z"));
    assert.deepEqual([...moved.values()].map(row => [row.title, row.dueDate, row.status, row.completedAt, row.completedBy]),
      [["Old weekly (due 3 days ago)", "2026-12-16", "open", null, null]], "due date only: not done, no one did it");
    assert.equal((await rollMissedChores(all, [1], "America/Chicago", tx, new Date("2026-12-12T18:00:00Z"))).size, 0, "the stale read can't move it twice");
    assert.equal((await rollMissedChores(all, [2], "America/Chicago", tx, new Date("2026-12-12T18:00:00Z"))).size, 0, "another household's properties: nothing");
    const afterRoll = await tx.select({ title: choresTable.title }).from(choresTable)
      .where(and(isNull(choresTable.completedAt), choreOnScreenBy(today)));
    assert.ok(afterRoll.some(row => row.title === "Old weekly (due 3 days ago)"), "back on the screen in this week's window");
    assert.ok(!afterRoll.some(row => row.title === "Poster (one-off, due 2 days ago)"));
    await tx.execute(sql.raw("UPDATE chores SET due_date = '2026-12-09' WHERE title = 'Old weekly (due 3 days ago)'"));

    // On its start date it shows like any chore.
    const monday = await tx.select({ title: choresTable.title }).from(choresTable)
      .where(and(isNull(choresTable.completedAt), choreOnScreenBy("2026-12-14")));
    assert.ok(monday.some(row => row.title === "Piano (starts Monday)"));
    assert.ok(monday.some(row => row.title === "Book report (one-off, starts Monday)"));
    assert.ok(monday.some(row => row.title === "Undated, starts tomorrow"));
    assert.equal(choreNotStartedYet({ startDate: "2026-12-14" }, today), true);
    assert.equal(choreNotStartedYet({ startDate: "2026-12-14" }, "2026-12-14"), false);
    assert.equal(choreNotStartedYet({ startDate: null }, today), false);

    // "Chores left today" (the app's Home and the wall screen's Home): the
    // undated weekly "Take out trash" counts; a one-off due later, a chore
    // waiting for a parent's approval and a posting don't.
    await tx.insert(choresTable).values({ title: "Take out trash (weekly, no date)", propertyId: 1, frequency: "weekly", dueDate: null });
    await tx.insert(choresTable).values({ title: "Vacuum (done, waiting for approval)", propertyId: 1, frequency: "once", dueDate: today, status: "pending", rewardCents: 100 });
    const leftToday = await tx.select({ title: choresTable.title }).from(choresTable)
      .where(and(isNull(choresTable.completedAt), choreLeftToday(today)))
      .orderBy(...screenChoreOrder(today));
    assert.deepEqual(leftToday.map(row => row.title), [
      "Brush the dog (daily, old date)",
      "Trash (weekly, a day overdue)",
      "Bins (one-off, due yesterday)",
      "Dishes (due today)",
      "Clean room (made in the app, no date)",
      "Feed the dog (daily, no date)",
      "Started yesterday (no date)",
      "Take out trash (weekly, no date)",
    ]);
    await tx.execute(sql.raw("DELETE FROM chores WHERE title IN ('Take out trash (weekly, no date)', 'Vacuum (done, waiting for approval)')"));

    // A posting that starts later isn't listed and can't be taken yet.
    const [later] = await tx.insert(choresTable).values({ title: "Rake leaves (bonus, starts Monday)", propertyId: 1, frequency: "once", points: 5, upForGrabs: true, startDate: "2026-12-14" }).returning();

    // Grabbing: two spots, one per kid, only kids of this household.
    await tx.execute(sql.raw(`INSERT INTO family_members (id, household_id, name, role) VALUES
      (1, 1, 'Ava', 'child'), (2, 1, 'Brody', 'child'), (3, 1, 'Cleo', 'child'), (4, 1, 'Mom', 'parent'), (5, 2, 'Other', 'child')`));
    const grab = (memberId: number, propertyIds = [1], postingId = posting.id) =>
      grabChore({ householdId: 1, propertyIds, postingId, memberId, today }, tx);
    assert.equal((await grab(4)).kind, "notKid");
    assert.equal((await grab(5)).kind, "notKid");
    assert.equal((await grab(1, [2])).kind, "missing"); // another household's property
    assert.deepEqual((await openPostings([1], today, tx)).map(p => [p.title, p.spotsLeft]), [["Wash the car (bonus)", 2]]);
    assert.equal((await grab(1, [1], later.id)).kind, "missing");
    assert.deepEqual((await openPostings([1], "2026-12-14", tx)).map(p => p.title), ["Wash the car (bonus)", "Rake leaves (bonus, starts Monday)"]);
    await tx.delete(choresTable).where(eq(choresTable.id, later.id));
    const first = await grab(1);
    assert.equal(first.kind, "ok");
    assert.equal((await grab(1)).kind, "already");
    assert.equal((await grab(2)).kind, "ok");
    assert.equal((await grab(3)).kind, "full");
    // A full posting is left off the screen (filtered before the limit).
    assert.deepEqual(await openPostings([1], today, tx), []);
    const [copy] = await tx.select().from(choresTable).where(eq(choresTable.id, first.kind === "ok" ? first.choreId : -1));
    assert.equal(copy.assigneeId, 1);
    assert.equal(copy.points, 25);
    assert.equal(copy.frequency, "once");
    assert.equal(copy.dueDate, today);
    assert.equal(copy.upForGrabs, false);
    assert.deepEqual((await grabsFor(tx, [posting.id])).get(posting.id), [1, 2]);
    // The copies are ordinary chores on the screen; the posting still isn't.
    const after = await tx.select({ title: choresTable.title }).from(choresTable)
      .where(and(isNull(choresTable.completedAt), choreOnScreenBy(today)));
    assert.equal(after.filter(row => row.title === "Wash the car (bonus)").length, 2);
    // The database refuses a posting with someone assigned.
    await tx.execute(sql.raw("SAVEPOINT bad_posting"));
    await assert.rejects(tx.execute(sql.raw("UPDATE chores SET assignee_id = 1 WHERE up_for_grabs")));
    await tx.execute(sql.raw("ROLLBACK TO SAVEPOINT bad_posting"));
    throw new Rollback();
  });
} catch (err) {
  if (!(err instanceof Rollback)) throw err;
} finally {
  await pool.end();
}
console.log("kiosk chores tests passed");
