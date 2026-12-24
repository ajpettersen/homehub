// Home → Activity (lib/householdActivity.ts, migration 0080), against a real
// Postgres: a throwaway schema inside a transaction that is rolled back.
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { eq, sql } from "drizzle-orm";
import { db, pool, householdActivityItemReadsTable, householdActivityTable } from "@workspace/db";
import { ACTIVITY_KINDS, ACTIVITY_LINKS, WALL_SCREEN, activityText, recordActivity } from "../src/lib/householdActivity";

// The words after the person's name.
const text = (kind: string, count = 1, target: string | null = null, detail: string | null = null, subjectName: string | null = null) =>
  activityText({ kind, count, target, detail, subjectName });
assert.equal(text("grocery.added", 3, "Milk", "Groceries"), "added 3 items to Groceries");
assert.equal(text("grocery.added", 1, "Milk", "Groceries"), "added “Milk” to Groceries");
assert.equal(text("grocery.added", 1, "Milk"), "added “Milk” to the grocery list");
assert.equal(text("chore.done", 1, "Feed the dog"), "did “Feed the dog”");
// The vacuum (lib/vacuums.ts): rooms as the target, the vacuum's name only when there are several.
assert.equal(text("vacuum.started", 1, "the Kitchen"), "started the vacuum in the Kitchen");
assert.equal(text("vacuum.started", 1), "started the vacuum");
assert.equal(text("vacuum.paused", 1), "paused the vacuum");
// The wall screen's Resume (routes/kioskVacuum.ts): "Wall screen resumed the vacuum".
assert.equal(text("vacuum.resumed", 1), "resumed the vacuum");
assert.equal(text("vacuum.resumed", 3, null, "Rosie"), "resumed Rosie 3 times");
assert.equal(text("vacuum.sent_home", 1, null, "Rosie"), "sent Rosie home");
assert.equal(text("vacuum.sent_home", 2), "sent the vacuum home 2 times");
assert.equal(text("chore.done", 1, "Feed the dog", "at the wall screen"), "did “Feed the dog” · at the wall screen");
// A home task's title is in curly quotes like any other title, so it reads apart from the words around it.
assert.equal(text("maintenance.kid_job", 1, "Change the furnace filter", "at the wall screen"), "did the home job “Change the furnace filter” for stars · at the wall screen");
assert.equal(text("maintenance.kid_job", 1), "did a home job for stars");
assert.equal(text("maintenance.kid_job", 2, "Rake the leaves"), "did 2 home jobs for stars");
assert.equal(text("maintenance.done", 1, "Change the furnace filter", "Home"), "marked “Change the furnace filter” done · Home");
assert.equal(text("maintenance.undone", 1, "Change the furnace filter", "Cabin"), "undid marking “Change the furnace filter” done · Cabin");
assert.equal(text("maintenance.done", 3, "Test the smoke alarms", "Home"), "marked 3 home tasks done · Home");
assert.equal(text("points.given", 10, "Helped a neighbor", null, "Brody"), "gave Brody 10 stars for “Helped a neighbor”");
assert.equal(text("wallet.added", 500, "Birthday", null, "Brody"), "added $5 to Brody's wallet · Birthday");
assert.equal(text("wallet.taken", 250, null, null, "Ava"), "took $2.50 from Ava's wallet");
assert.equal(text("meal.planned", 4), "made 4 changes to the meal plan");
assert.equal(text("meal.planned", 1, "Tacos", "Tuesday dinner"), "put “Tacos” on the meal plan for Tuesday dinner");
assert.equal(text("reminder.kid", 1, "Pack swim bag", "2026-12-14"), "added a reminder: “Pack swim bag” for Mon, Dec 14");
assert.equal(text("request.grocery", 2, "Goldfish"), "asked for 2 things from the store");
for (const kind of ACTIVITY_KINDS) {
  assert.ok(ACTIVITY_LINKS[kind].startsWith("/"), kind);
  assert.notEqual(text(kind, 1, "x", null, "Kid"), "did something", kind);
}

class Rollback extends Error {}
const schemaName = `activity_test_${crypto.randomUUID().replaceAll("-", "")}`;
const migration = await readFile(path.resolve(process.cwd(), "../../lib/db/migrations/0080_household_activity.sql"), "utf8");
const itemReadsMigration = await readFile(path.resolve(process.cwd(), "../../lib/db/migrations/0113_activity_item_reads.sql"), "utf8");

try {
  await db.transaction(async tx => {
    await tx.execute(sql.raw(`CREATE SCHEMA "${schemaName}"; SET LOCAL search_path TO "${schemaName}";`));
    await tx.execute(sql.raw(`
      CREATE TABLE households (id serial PRIMARY KEY);
      CREATE TABLE family_members (id serial PRIMARY KEY, household_id integer NOT NULL, name text NOT NULL);
      INSERT INTO households (id) VALUES (1), (2);
      INSERT INTO family_members (id, household_id, name) VALUES (1, 1, 'Holden'), (2, 1, 'Brody');
    `));
    await tx.execute(sql.raw(migration));
    await tx.execute(sql.raw(migration)); // safe to run twice

    const holden = { memberId: 1, label: null };
    // Adds to the same list by the same person within the window are one item.
    await recordActivity({ householdId: 1, kind: "grocery.added", actor: holden, target: "Milk", detail: "Groceries", groupKey: "list:5" }, tx);
    await recordActivity({ householdId: 1, kind: "grocery.added", actor: holden, target: "Eggs", detail: "Groceries", groupKey: "list:5" }, tx);
    await recordActivity({ householdId: 1, kind: "grocery.added", actor: holden, target: "Bread", detail: "Groceries", groupKey: "list:5" }, tx);
    // Another list, another person or another household is a separate item.
    await recordActivity({ householdId: 1, kind: "grocery.added", actor: holden, target: "Nails", detail: "Hardware", groupKey: "list:6" }, tx);
    await recordActivity({ householdId: 1, kind: "grocery.added", actor: { memberId: 2, label: null }, target: "Candy", groupKey: "list:5" }, tx);
    await recordActivity({ householdId: 2, kind: "grocery.added", actor: WALL_SCREEN, target: "Milk", groupKey: "list:5" }, tx);
    const lists = await tx.select().from(householdActivityTable).where(eq(householdActivityTable.kind, "grocery.added")).orderBy(householdActivityTable.id);
    assert.deepEqual(lists.map(row => [row.householdId, row.actorMemberId, row.count, row.target]), [
      [1, 1, 3, "Milk"], [1, 1, 1, "Nails"], [1, 2, 1, "Candy"], [2, null, 1, "Milk"],
    ]);
    assert.equal(lists[3].actorLabel, "Wall screen");
    // Grocery adds link to the list they went on, so Kitchen opens that list.
    assert.equal(lists[0].link, "/meals?view=shopping&list=5");
    assert.equal(lists[1].link, "/meals?view=shopping&list=6");

    // An old group isn't added to: a new item starts.
    await tx.update(householdActivityTable).set({ updatedAt: new Date(Date.now() - 2 * 60 * 60 * 1000) }).where(eq(householdActivityTable.id, lists[0].id));
    await recordActivity({ householdId: 1, kind: "grocery.added", actor: holden, target: "Butter", detail: "Groceries", groupKey: "list:5" }, tx);
    const [newest] = await tx.select().from(householdActivityTable).where(eq(householdActivityTable.target, "Butter"));
    assert.equal(newest.count, 1);

    // Money, points and kids' asks are for adults only.
    await recordActivity({ householdId: 1, kind: "wallet.added", actor: holden, subjectMemberId: 2, count: 500 }, tx);
    await recordActivity({ householdId: 1, kind: "request.grocery", actor: { memberId: 2, label: null }, target: "Goldfish" }, tx);
    await recordActivity({ householdId: 1, kind: "chore.done", actor: { memberId: 2, label: null }, target: "Feed the dog" }, tx);
    const audience = Object.fromEntries((await tx.select().from(householdActivityTable)).map(row => [row.kind, row.audience]));
    assert.equal(audience["wallet.added"], "adults");
    assert.equal(audience["request.grocery"], "adults");
    assert.equal(audience["chore.done"], "everyone");

    // Long titles are clipped to fit; never an error.
    await recordActivity({ householdId: 1, kind: "recipe.saved", actor: holden, target: "x".repeat(500) }, tx);
    const [recipe] = await tx.select().from(householdActivityTable).where(eq(householdActivityTable.kind, "recipe.saved"));
    assert.equal(recipe.target!.length, 120);

    // The database refuses an odd link.
    await tx.execute(sql.raw("SAVEPOINT bad_link"));
    await assert.rejects(tx.execute(sql.raw("INSERT INTO household_activity (household_id, kind, link) VALUES (1, 'chore.done', 'https://evil.example')")));
    await tx.execute(sql.raw("ROLLBACK TO SAVEPOINT bad_link"));

    // One item marked read (0113): per account, and pruned with its item.
    await tx.execute(sql.raw(itemReadsMigration));
    await tx.execute(sql.raw(itemReadsMigration)); // safe to run twice
    await tx.insert(householdActivityItemReadsTable).values([
      { householdId: 1, clerkId: "aj", activityId: recipe.id },
      { householdId: 1, clerkId: "emily", activityId: recipe.id },
      { householdId: 1, clerkId: "aj", activityId: newest.id },
    ]);
    await tx.execute(sql.raw("SAVEPOINT twice"));
    await assert.rejects(tx.insert(householdActivityItemReadsTable).values({ householdId: 1, clerkId: "aj", activityId: recipe.id }));
    await tx.execute(sql.raw("ROLLBACK TO SAVEPOINT twice"));
    await tx.delete(householdActivityTable).where(eq(householdActivityTable.id, recipe.id));
    const left = await tx.select().from(householdActivityItemReadsTable);
    assert.deepEqual(left.map(row => [row.clerkId, row.activityId]), [["aj", newest.id]]);

    // A feed problem never throws into the action that recorded it, and
    // doesn't abort the caller's transaction either.
    await tx.execute(sql.raw("SAVEPOINT broken_feed; DROP TABLE household_activity CASCADE;"));
    await recordActivity({ householdId: 1, kind: "chore.done", actor: holden, target: "Dishes" }, tx);
    const [{ alive }] = (await tx.execute(sql.raw("SELECT 1 AS alive"))).rows as { alive: number }[];
    assert.equal(alive, 1);
    await tx.execute(sql.raw("ROLLBACK TO SAVEPOINT broken_feed"));
    throw new Rollback();
  });
} catch (err) {
  if (!(err instanceof Rollback)) throw err;
} finally {
  await pool.end();
}
console.log("household activity tests passed");
