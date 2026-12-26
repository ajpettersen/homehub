// Points into wallets and kids' grocery requests, against a real Postgres: a
// throwaway schema built from migrations 0058 and 0064 inside a transaction
// that is rolled back, so the database the test points at is left untouched.
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { eq, sql } from "drizzle-orm";
import { db, pool, groceryItemsTable, groceryRequestsTable, kioskRemindersTable, pointTransactionsTable, walletTransactionsTable } from "@workspace/db";
import {
  adjustPoints,
  balanceOf,
  childPointSummaries,
  movePointsToWallet,
  requestReward,
  setCentsPerPoint,
} from "../src/lib/chorePoints";
import {
  GROCERY_REQUESTS_PER_DAY,
  addKidReminder,
  approveGroceryRequest,
  cleanScreenText,
  declineGroceryRequest,
  kidReminderDayOffset,
  requestGroceryItem,
} from "../src/lib/kidScreenRequests";

import { SlidingWindowLimiter } from "../src/lib/voiceLimits";

class Rollback extends Error {}

// Which day a kid's reminder is for: today through six days ahead.
assert.equal(kidReminderDayOffset("today"), 0);
assert.equal(kidReminderDayOffset("tomorrow"), 1);
assert.equal(kidReminderDayOffset(6), 6);
for (const bad of [7, -1, 1.5, "3", "monday", null, undefined]) assert.equal(kidReminderDayOffset(bad), null);

// What a kid may type at the screen.
assert.equal(cleanScreenText("  Goldfish   crackers ", 60), "Goldfish crackers");
assert.equal(cleanScreenText("Mac & cheese (2 boxes)", 60), "Mac & cheese (2 boxes)");
assert.equal(cleanScreenText("Café au lait", 60), "Café au lait");
assert.equal(cleanScreenText("", 60), null);
assert.equal(cleanScreenText("   ", 60), null);
assert.equal(cleanScreenText("!!!", 60), null);
assert.equal(cleanScreenText("x".repeat(61), 60), null);
assert.equal(cleanScreenText("<script>alert(1)</script>", 60), null);
assert.equal(cleanScreenText("see https://example.com", 60), null);
assert.equal(cleanScreenText("www.example.net", 60), null);
assert.equal(cleanScreenText("mail me@x.co", 60), null);
assert.equal(cleanScreenText("join discord.gg/abc", 60), null);
assert.equal(cleanScreenText("Mr. Clean spray", 60), "Mr. Clean spray");
assert.equal(cleanScreenText("line\nbreak", 60), "line break");
assert.equal(cleanScreenText("tab\u0007bell", 60), null);
assert.equal(cleanScreenText("🍕🍕🍕", 60), null);
assert.equal(cleanScreenText(42, 60), null);

const schemaName = `kids_batch_test_${crypto.randomUUID().replaceAll("-", "")}`;
const readMigration = (name: string) => readFile(path.resolve(process.cwd(), "../../lib/db/migrations", name), "utf8");
const [points0058, kids0064, moneyRewards0157, routines0093, wallAsks0116] = await Promise.all([
  readMigration("0058_chore_points.sql"),
  readMigration("0064_kids_requests_and_points_cash.sql"),
  readMigration("0157_money_rewards.sql"),
  readMigration("0093_kid_routines.sql"),
  readMigration("0116_grocery_asks_from_wall_screen.sql"),
]);
const pass = async () => false;
const flagAll = async () => true;
// Moderation is down: OpenAI didn't answer.
const moderationDown = async (): Promise<boolean> => { throw new Error("moderation unavailable"); };

try {
  await db.transaction(async tx => {
    await tx.execute(sql.raw(`CREATE SCHEMA "${schemaName}"; SET LOCAL search_path TO "${schemaName}";`));
    await tx.execute(sql.raw(`
      CREATE TABLE households (id serial PRIMARY KEY);
      CREATE TABLE properties (id serial PRIMARY KEY, household_id integer);
      CREATE TABLE family_members (
        id serial PRIMARY KEY,
        household_id integer NOT NULL REFERENCES households(id),
        name text NOT NULL,
        role text NOT NULL,
        color text NOT NULL DEFAULT '#000',
        CONSTRAINT family_members_id_household_key UNIQUE (id, household_id)
      );
      CREATE TABLE chores (
        id serial PRIMARY KEY, title text NOT NULL, assignee_id integer, property_id integer NOT NULL,
        frequency text NOT NULL DEFAULT 'weekly', due_date date, completed_at timestamptz, completed_by text,
        points integer NOT NULL DEFAULT 10, reward_cents integer NOT NULL DEFAULT 0,
        bundle_items jsonb NOT NULL DEFAULT '[]', status text NOT NULL DEFAULT 'open',
        completion_note text, created_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE TABLE wallet_transactions (
        id serial PRIMARY KEY,
        household_id integer NOT NULL REFERENCES households(id),
        member_id integer NOT NULL,
        amount_cents integer NOT NULL,
        type text NOT NULL,
        description text NOT NULL,
        chore_id integer REFERENCES chores(id),
        occurrence_key text,
        created_by text NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT wallet_transactions_type_check
          CHECK (type IN ('chore_reward', 'manual_credit', 'manual_debit', 'adjustment'))
      );
      CREATE TABLE kiosk_reminders (
        id serial PRIMARY KEY, household_id integer NOT NULL, title text NOT NULL,
        family_member_id integer, time text NOT NULL, days integer NOT NULL DEFAULT 0, on_date date,
        enabled boolean NOT NULL DEFAULT true, last_done_on date, created_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE TABLE household_stores (
        id serial PRIMARY KEY, household_id integer NOT NULL, name text NOT NULL, address text, notes text,
        is_default boolean NOT NULL DEFAULT false,
        created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE TABLE grocery_lists (id serial PRIMARY KEY, name text NOT NULL, property_id integer NOT NULL, store_id integer);
      CREATE TABLE grocery_items (
        id serial PRIMARY KEY, list_id integer NOT NULL REFERENCES grocery_lists(id), name text NOT NULL,
        quantity text, category text, checked boolean NOT NULL DEFAULT false, added_by text,
        store_id integer, created_at timestamptz NOT NULL DEFAULT now()
      );
      INSERT INTO households (id) VALUES (1), (2);
      INSERT INTO properties (id, household_id) VALUES (1, 1), (2, 2);
      INSERT INTO family_members (id, household_id, name, role) VALUES
        (1, 1, 'Sam', 'child'), (2, 1, 'Mom', 'parent'), (3, 2, 'Other kid', 'child'), (4, 1, 'Ava', 'child'), (5, 1, 'Holden', 'child');
      INSERT INTO grocery_lists (id, name, property_id) VALUES (1, 'Costco', 1), (2, 'Theirs', 2);
    `));
    await tx.execute(sql.raw(points0058));
    await tx.execute(sql.raw(kids0064));
    // Running it twice must be harmless.
    await tx.execute(sql.raw(kids0064));
    await tx.execute(sql.raw(routines0093));
    await tx.execute(sql.raw(moneyRewards0157));

    // Age order: oldest first, then kids with no birthday by name.
    await tx.execute(sql.raw(`UPDATE family_members SET birth_date = '2015-03-01' WHERE id = 5; UPDATE family_members SET birth_date = '2017-08-20' WHERE id = 1;`));
    const order = await childPointSummaries(tx, 1);
    assert.deepEqual(order.map(kid => kid.name), ["Holden", "Sam", "Ava"]);

    // --- Points into the wallet -------------------------------------------
    await adjustPoints(tx, { householdId: 1, memberId: 1, points: 120, note: "Start", createdBy: "parent" });
    // No value set yet: refused.
    assert.equal((await movePointsToWallet(tx, { householdId: 1, memberId: 1, points: 10, createdBy: "parent" })).kind, "noValue");
    await setCentsPerPoint(tx, 1, 5, "parent");
    // A waiting reward request holds its points: 120 - 100 = 20 can move.
    await tx.execute(sql.raw(`INSERT INTO rewards (id, household_id, title, cost, created_by) VALUES (1, 1, 'Movie night', 100, 'parent')`));
    assert.equal((await requestReward(tx, { householdId: 1, memberId: 1, rewardId: 1, source: "screen" })).kind, "ok");
    const tooMuch = await movePointsToWallet(tx, { householdId: 1, memberId: 1, points: 21, createdBy: "parent" });
    assert.deepEqual(tooMuch, { kind: "notEnough", available: 20 });
    const moved = await movePointsToWallet(tx, { householdId: 1, memberId: 1, points: 20, createdBy: "parent" });
    assert.equal(moved.kind, "ok");
    assert.equal(moved.kind === "ok" && moved.cents, 100);
    assert.equal(await balanceOf(tx, 1, 1), 100);
    const [credit] = await tx.select().from(walletTransactionsTable).where(eq(walletTransactionsTable.memberId, 1));
    assert.equal(credit.type, "points");
    assert.equal(credit.amountCents, 100);
    const [spend] = await tx.select().from(pointTransactionsTable).where(eq(pointTransactionsTable.type, "wallet"));
    assert.equal(spend.points, -20);
    assert.equal(spend.walletTransactionId, credit.id);
    // Another household's kid, or a parent, can't be paid this way.
    assert.equal((await movePointsToWallet(tx, { householdId: 1, memberId: 3, points: 1, createdBy: "parent" })).kind, "missing");
    assert.equal((await movePointsToWallet(tx, { householdId: 1, memberId: 2, points: 1, createdBy: "parent" })).kind, "missing");
    // The ledger itself refuses a wallet row with no wallet credit, or a positive one.
    await tx.execute(sql.raw("SAVEPOINT bad_wallet"));
    await assert.rejects(tx.execute(sql.raw(`INSERT INTO point_transactions (household_id, member_id, points, type, description, created_by) VALUES (1, 1, -5, 'wallet', 'x', 'p')`)));
    await tx.execute(sql.raw("ROLLBACK TO SAVEPOINT bad_wallet"));
    await tx.execute(sql.raw("SAVEPOINT bad_points"));
    await assert.rejects(tx.execute(sql.raw(`INSERT INTO wallet_transactions (household_id, member_id, amount_cents, type, description, created_by) VALUES (1, 1, -5, 'points', 'x', 'p')`)));
    await tx.execute(sql.raw("ROLLBACK TO SAVEPOINT bad_points"));
    // Turning the value off stops further moves.
    await setCentsPerPoint(tx, 1, null, "parent");
    assert.equal((await movePointsToWallet(tx, { householdId: 1, memberId: 1, points: 1, createdBy: "parent" })).kind, "noValue");

    // --- Grocery requests ---------------------------------------------------
    const asked = await requestGroceryItem({ householdId: 1, memberId: 5, text: " Goldfish  crackers " }, pass, tx, []);
    assert.equal(asked.ok, true);
    assert.equal(asked.ok && asked.text, "Goldfish crackers");
    // Only a child of this household, plain words, and moderation must pass.
    assert.equal((await requestGroceryItem({ householdId: 1, memberId: 2, text: "Wine" }, pass, tx, [])).ok, false);
    assert.equal((await requestGroceryItem({ householdId: 1, memberId: 3, text: "Chips" }, pass, tx, [])).ok, false);
    assert.equal((await requestGroceryItem({ householdId: 1, memberId: 5, text: "http://x.io" }, pass, tx, [])).ok, false);
    const flagged = await requestGroceryItem({ householdId: 1, memberId: 5, text: "Something rude" }, flagAll, tx, []);
    assert.equal(!flagged.ok && flagged.status, 422);
    // Moderation down: "try again in a bit" (503), never "different words", and nothing saved.
    const requestsBefore = (await tx.select().from(groceryRequestsTable)).length;
    const down = await requestGroceryItem({ householdId: 1, memberId: 5, text: "Pretzels" }, moderationDown, tx, []);
    assert.equal(!down.ok && down.status, 503);
    assert.match(!down.ok ? down.error : "", /try again/i);
    assert.equal((await tx.select().from(groceryRequestsTable)).length, requestsBefore);

    // --- A voice ask with no name: "Wall screen" (migration 0116) -------------
    {
      // Before 0116 the row needs a member, so it fails (voice then asks "Who's asking?").
      await tx.execute(sql.raw("SAVEPOINT before_0116"));
      await assert.rejects(requestGroceryItem({ householdId: 1, memberId: null, text: "Milk", anyMember: true }, pass, tx, []));
      await tx.execute(sql.raw("ROLLBACK TO SAVEPOINT before_0116"));
      await tx.execute(sql.raw(wallAsks0116));
      await tx.execute(sql.raw(wallAsks0116));
      const wall = await requestGroceryItem({ householdId: 1, memberId: null, text: "Milk", anyMember: true }, pass, tx, []);
      assert.equal(wall.ok, true);
      const [row] = await tx.select().from(groceryRequestsTable).where(eq(groceryRequestsTable.id, wall.ok ? wall.id : 0));
      assert.equal(row.memberId, null);
      assert.equal(row.status, "pending", "still waits for a parent");
      // Same moderation: flagged or moderation down saves nothing.
      assert.equal((await requestGroceryItem({ householdId: 1, memberId: null, text: "Something rude", anyMember: true }, flagAll, tx, [])).ok, false);
      assert.equal((await requestGroceryItem({ householdId: 1, memberId: null, text: "Pretzels", anyMember: true }, moderationDown, tx, [])).ok, false);
      await tx.delete(groceryRequestsTable).where(eq(groceryRequestsTable.id, wall.ok ? wall.id : 0));
    }

    // --- A kid's reminder when moderation is down ---------------------------
    {
      const daily = [{ limiter: new SlidingWindowLimiter(1, 24 * 60 * 60 * 1000), perHousehold: true }];
      const reminder = { householdId: 1, memberId: 5, title: "Pack my swim bag", day: 0, time: "16:00", today: "2026-12-14" };
      const remindersBefore = (await tx.select().from(kioskRemindersTable)).length;
      const outage = await addKidReminder(reminder, moderationDown, [], tx, daily);
      assert.equal(!outage.ok && outage.status, 503);
      assert.match(!outage.ok ? outage.error : "", /try again/i);
      assert.equal((await tx.select().from(kioskRemindersTable)).length, remindersBefore, "nothing saved");
      // The day's allowance (1 here) wasn't used by the outage…
      assert.equal(daily[0].limiter.allows("household:1"), true);
      // …but a flagged try does use it, so words can't be probed for free.
      const rude = await addKidReminder(reminder, flagAll, [], tx, daily);
      assert.equal(!rude.ok && rude.status, 422);
      assert.equal(daily[0].limiter.allows("household:1"), false);
      const full = await addKidReminder(reminder, pass, [], tx, daily);
      assert.equal(!full.ok && full.status, 429);
    }
    // A sister asks for the same thing (another spelling of the same key).
    const sameAsk = await requestGroceryItem({ householdId: 1, memberId: 1, text: "goldfish cracker" }, pass, tx, []);
    assert.equal(sameAsk.ok, true);
    // Nothing joins a list until a parent approves.
    assert.equal((await tx.select().from(groceryItemsTable)).length, 0);
    const requestId = asked.ok ? asked.id : 0;
    // Approving into another household's list is refused.
    const wrongList = await approveGroceryRequest({
      householdId: 1, propertyIds: [1], requestId, listId: 2, decidedBy: "parent", addedBy: "Mom",
    }, tx);
    assert.equal(wrongList.kind, "noList");
    // Another household can't approve it.
    const stranger = await approveGroceryRequest({
      householdId: 2, propertyIds: [2], requestId, listId: 2, decidedBy: "x", addedBy: "x",
    }, tx);
    assert.equal(stranger.kind, "missing");
    const approved = await approveGroceryRequest({
      householdId: 1, propertyIds: [1], requestId, listId: 1, decidedBy: "parent", addedBy: "Mom",
    }, tx);
    assert.equal(approved.kind, "ok");
    // The sister's identical ask is approved with it, onto the same list, with no second line.
    assert.equal(approved.kind === "ok" && approved.alsoApproved, 1);
    const [sister] = await tx.select().from(groceryRequestsTable).where(eq(groceryRequestsTable.id, sameAsk.ok ? sameAsk.id : 0));
    assert.equal(sister.status, "approved");
    assert.equal(sister.listId, 1);
    const items = await tx.select().from(groceryItemsTable);
    assert.deepEqual(items.map(item => [item.listId, item.name, item.addedBy]), [[1, "Goldfish crackers", "Mom"]]);
    // Filed under its aisle, not Other, though nobody picked one.
    assert.equal(items[0].category, "snacks");
    // Deciding twice does nothing more.
    assert.equal((await approveGroceryRequest({
      householdId: 1, propertyIds: [1], requestId, listId: 1, decidedBy: "parent", addedBy: "Mom",
    }, tx)).kind, "notPending");
    assert.equal((await declineGroceryRequest({ householdId: 1, requestId, decidedBy: "parent" }, tx)).kind, "notPending");
    assert.equal((await tx.select().from(groceryItemsTable)).length, 1);

    // Decline leaves the list alone.
    const second = await requestGroceryItem({ householdId: 1, memberId: 1, text: "Candy" }, pass, tx, []);
    assert.equal(second.ok, true);
    assert.equal((await declineGroceryRequest({ householdId: 1, requestId: second.ok ? second.id : 0, decidedBy: "parent" }, tx)).kind, "ok");
    assert.equal((await tx.select().from(groceryItemsTable)).length, 1);

    // By voice a parent may ask too, but never someone from another household.
    assert.equal((await requestGroceryItem({ householdId: 1, memberId: 3, text: "Chips", anyMember: true }, pass, tx, [])).ok, false);
    await tx.execute(sql`INSERT INTO family_members (id, household_id, name, role) VALUES (9, 1, 'Rex', 'pet')`);
    assert.equal((await requestGroceryItem({ householdId: 1, memberId: 9, text: "Treats", anyMember: true }, pass, tx, [])).ok, false);
    const byParent = await requestGroceryItem({ householdId: 1, memberId: 2, text: "Coffee", anyMember: true }, pass, tx, []);
    assert.equal(byParent.ok, true);
    assert.equal((await tx.select().from(groceryItemsTable)).length, 1);

    // Daily cap per household.
    for (let i = 4; i < GROCERY_REQUESTS_PER_DAY; i += 1) {
      assert.equal((await requestGroceryItem({ householdId: 1, memberId: 4, text: `Thing ${i}` }, pass, tx, [])).ok, true);
    }
    const capped = await requestGroceryItem({ householdId: 1, memberId: 4, text: "One more" }, pass, tx, []);
    assert.equal(!capped.ok && capped.status, 429);
    const total = await tx.select({ id: groceryRequestsTable.id }).from(groceryRequestsTable);
    assert.equal(total.length, GROCERY_REQUESTS_PER_DAY);

    throw new Rollback();
  });
} catch (err) {
  if (!(err instanceof Rollback)) throw err;
} finally {
  await pool.end();
}
console.log("kids batch tests passed");
