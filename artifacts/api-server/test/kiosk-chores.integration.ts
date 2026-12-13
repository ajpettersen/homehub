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
import { SCREEN_CHORE_ORDER, choreLeftToday, choreOnScreenBy } from "../src/lib/kioskChores";
import { grabChore, grabsFor, openPostings, parseGrabFields } from "../src/lib/choreGrabs";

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
    const add = (title: string, frequency: string, dueDate: string | null, completedAt: Date | null = null) =>
      tx.insert(choresTable).values({ title, propertyId: 1, frequency, dueDate, completedAt, status: completedAt ? "approved" : "open" });
    await add("Clean room (made in the app, no date)", "once", null);
    await add("Feed the dog (daily, no date)", "daily", null);
    await add("Dishes (due today)", "daily", today);
    await add("Trash (overdue)", "weekly", "2026-12-10");
    await add("Science project (one-off, due Friday)", "once", "2026-12-18");
    await add("Mow (weekly, next one later)", "weekly", "2026-12-15");
    await add("Already done", "once", null, new Date());
    // A posting is listed separately, never as an ordinary chore.
    const [posting] = await tx.insert(choresTable).values({ title: "Wash the car (bonus)", propertyId: 1, frequency: "once", points: 25, upForGrabs: true, grabLimit: 2 }).returning();

    const rows = await tx.select({ title: choresTable.title }).from(choresTable)
      .where(and(isNull(choresTable.completedAt), choreOnScreenBy(today)))
      .orderBy(...SCREEN_CHORE_ORDER);
    assert.deepEqual(rows.map(row => row.title), [
      "Trash (overdue)",
      "Dishes (due today)",
      "Science project (one-off, due Friday)",
      "Clean room (made in the app, no date)",
      "Feed the dog (daily, no date)",
    ]);

    // "Chores left today" (the app's Home and the wall screen's Home): the
    // undated weekly "Take out trash" counts; a one-off due later, a chore
    // waiting for a parent's approval and a posting don't.
    await tx.insert(choresTable).values({ title: "Take out trash (weekly, no date)", propertyId: 1, frequency: "weekly", dueDate: null });
    await tx.insert(choresTable).values({ title: "Vacuum (done, waiting for approval)", propertyId: 1, frequency: "once", dueDate: today, status: "pending", rewardCents: 100 });
    const leftToday = await tx.select({ title: choresTable.title }).from(choresTable)
      .where(and(isNull(choresTable.completedAt), choreLeftToday(today)))
      .orderBy(...SCREEN_CHORE_ORDER);
    assert.deepEqual(leftToday.map(row => row.title), [
      "Trash (overdue)",
      "Dishes (due today)",
      "Clean room (made in the app, no date)",
      "Feed the dog (daily, no date)",
      "Take out trash (weekly, no date)",
    ]);
    await tx.execute(sql.raw("DELETE FROM chores WHERE title IN ('Take out trash (weekly, no date)', 'Vacuum (done, waiting for approval)')"));

    // Grabbing: two spots, one per kid, only kids of this household.
    await tx.execute(sql.raw(`INSERT INTO family_members (id, household_id, name, role) VALUES
      (1, 1, 'Ava', 'child'), (2, 1, 'Brody', 'child'), (3, 1, 'Cleo', 'child'), (4, 1, 'Mom', 'parent'), (5, 2, 'Other', 'child')`));
    const grab = (memberId: number, propertyIds = [1], postingId = posting.id) =>
      grabChore({ householdId: 1, propertyIds, postingId, memberId, today }, tx);
    assert.equal((await grab(4)).kind, "notKid");
    assert.equal((await grab(5)).kind, "notKid");
    assert.equal((await grab(1, [2])).kind, "missing"); // another household's property
    assert.deepEqual((await openPostings([1], tx)).map(p => [p.title, p.spotsLeft]), [["Wash the car (bonus)", 2]]);
    const first = await grab(1);
    assert.equal(first.kind, "ok");
    assert.equal((await grab(1)).kind, "already");
    assert.equal((await grab(2)).kind, "ok");
    assert.equal((await grab(3)).kind, "full");
    // A full posting is left off the screen (filtered before the limit).
    assert.deepEqual(await openPostings([1], tx), []);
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
