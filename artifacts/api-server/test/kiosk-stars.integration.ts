// "Give stars" at the wall screen (lib/kioskStars.ts), against a real
// Postgres: a throwaway schema inside a transaction that is rolled back.
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { sql } from "drizzle-orm";
import { db, pool, pointTransactionsTable } from "@workspace/db";
import { balanceOf, canTakeBack, takeBackChorePoints } from "../src/lib/chorePoints";
import { STARS_MAX, STARS_PER_DAY, giveStars, parseGiveStars } from "../src/lib/kioskStars";
import { SlidingWindowLimiter, type LimitRule } from "../src/lib/voiceLimits";
import type { ExitPinResult } from "../src/lib/kioskExitPin";

class Rollback extends Error {}

// What the screen may send.
assert.equal(parseGiveStars({ memberId: "5", stars: 3, reason: "Helping out", pin: "x" }).ok, true);
assert.equal(parseGiveStars({ memberId: 5, stars: 1, reason: null, pin: "x" }).ok, true);
for (const stars of [0, -1, STARS_MAX + 1, 2.5, "3x", null]) assert.equal(parseGiveStars({ memberId: 5, stars, reason: null, pin: "" }).ok, false, `stars ${stars}`);
for (const reason of ["You're the best", "", 5]) assert.equal(parseGiveStars({ memberId: 5, stars: 1, reason, pin: "" }).ok, false, `reason ${reason}`);
assert.equal(parseGiveStars({ memberId: 0, stars: 1, reason: null, pin: "" }).ok, false);

const schemaName = `kiosk_stars_test_${crypto.randomUUID().replaceAll("-", "")}`;
const readMigration = (name: string) => readFile(path.resolve(process.cwd(), "../../lib/db/migrations", name), "utf8");
const [points0058, kids0064, routines0093] = await Promise.all([
  readMigration("0058_chore_points.sql"),
  readMigration("0064_kids_requests_and_points_cash.sql"),
  readMigration("0093_kid_routines.sql"),
]);

const pinIs = (answer: ExitPinResult) => async () => answer;
const seen: unknown[] = [];
const rightPin = async (_household: number, pin: unknown): Promise<ExitPinResult> => { seen.push(pin); return pin === "2468" ? "ok" : "wrong"; };
const roomy = (): LimitRule[] => [{ limiter: new SlidingWindowLimiter(1000, 60_000), perHousehold: true }];

try {
  await db.transaction(async tx => {
    await tx.execute(sql.raw(`CREATE SCHEMA "${schemaName}"; SET LOCAL search_path TO "${schemaName}";`));
    await tx.execute(sql.raw(`
      CREATE TABLE households (id serial PRIMARY KEY);
      CREATE TABLE family_members (
        id serial PRIMARY KEY, household_id integer NOT NULL REFERENCES households(id),
        name text NOT NULL, role text NOT NULL, color text NOT NULL DEFAULT '#000',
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
        id serial PRIMARY KEY, household_id integer NOT NULL REFERENCES households(id), member_id integer NOT NULL,
        amount_cents integer NOT NULL, type text NOT NULL, description text NOT NULL, chore_id integer REFERENCES chores(id),
        occurrence_key text, created_by text NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT wallet_transactions_type_check CHECK (type IN ('chore_reward', 'manual_credit', 'manual_debit', 'adjustment'))
      );
      CREATE TABLE properties (id serial PRIMARY KEY, household_id integer);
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
      INSERT INTO family_members (id, household_id, name, role) VALUES
        (1, 1, 'Holden', 'child'), (2, 1, 'Mom', 'parent'), (3, 2, 'Other kid', 'child'), (4, 1, 'Brody', 'child');
    `));
    await tx.execute(sql.raw(points0058));
    await tx.execute(sql.raw(kids0064));
    await tx.execute(sql.raw(routines0093));

    const give = (input: Record<string, unknown>, checkPin = rightPin, limits = roomy()) =>
      giveStars(1, { memberId: 1, stars: 3, reason: "Helping out", pin: "2468", ...input } as never, { ex: tx, checkPin, limits });

    // The PIN decides first; nothing is written without it.
    assert.deepEqual(await give({ pin: "1111" }).then(r => !r.ok && r.status), 401);
    assert.deepEqual(await give({}, pinIs("locked")).then(r => !r.ok && r.status), 429);
    assert.deepEqual(await give({}, pinIs("not_set")).then(r => !r.ok && r.status), 404);
    assert.equal(await balanceOf(tx, 1, 1), 0);

    // Bad input is refused before the PIN is even checked.
    seen.length = 0;
    assert.deepEqual(await give({ stars: 99 }).then(r => !r.ok && r.status), 400);
    assert.deepEqual(await give({ reason: "Free text" }).then(r => !r.ok && r.status), 400);
    assert.equal(seen.length, 0);

    // Only a child of the screen's household.
    assert.deepEqual(await give({ memberId: 2 }).then(r => !r.ok && r.status), 404);
    assert.deepEqual(await give({ memberId: 3 }).then(r => !r.ok && r.status), 404);

    // A good give lands in the ledger as a wall-screen adjustment.
    const ok = await give({});
    assert.equal(ok.ok && ok.stars, 3);
    assert.equal(await balanceOf(tx, 1, 1), 3);
    const [row] = await tx.select().from(pointTransactionsTable);
    assert.equal(row.type, "adjustment");
    assert.equal(row.createdBy, "wall-screen");
    assert.equal(row.description, "At the wall screen · Helping out");
    assert.equal(canTakeBack(row), true);
    assert.equal((await give({ reason: null, stars: 1 })).ok, true);

    // The rate limit says no before the PIN is tried.
    seen.length = 0;
    const tight: LimitRule[] = [{ limiter: new SlidingWindowLimiter(1, 60_000), perHousehold: true }];
    assert.equal((await give({ stars: 1 }, rightPin, tight)).ok, true);
    assert.deepEqual(await give({ stars: 1 }, rightPin, tight).then(r => !r.ok && r.status), 429);
    assert.equal(seen.length, 1);

    // At most STARS_PER_DAY a day from the screen (5 given so far).
    for (let given = 5; given + STARS_MAX <= STARS_PER_DAY; given += STARS_MAX) assert.equal((await give({ stars: STARS_MAX })).ok, true);
    const over = await give({ stars: STARS_MAX });
    assert.equal(!over.ok && over.status, 409);
    assert.match(!over.ok ? over.error : "", /5 more stars/);
    assert.equal((await give({ stars: 5 })).ok, true);
    assert.equal(!((await give({ stars: 1 })).ok), true);
    assert.equal(await balanceOf(tx, 1, 1), STARS_PER_DAY);

    // A parent can take a screen gift back once, in the app.
    const back = await takeBackChorePoints(tx, { householdId: 1, transactionId: row.id, createdBy: "parent" });
    assert.equal(back.kind, "ok");
    assert.equal((await takeBackChorePoints(tx, { householdId: 1, transactionId: row.id, createdBy: "parent" })).kind, "already");
    assert.equal(await balanceOf(tx, 1, 1), STARS_PER_DAY - 3);
    // Not a parent's own adjustment, though, and not across households.
    await tx.insert(pointTransactionsTable).values({ householdId: 1, memberId: 1, points: 4, type: "adjustment", description: "x", createdBy: "user_parent" });
    const [parentRow] = await tx.select().from(pointTransactionsTable).where(sql`created_by = 'user_parent'`);
    assert.equal(canTakeBack(parentRow), false);
    assert.equal((await takeBackChorePoints(tx, { householdId: 1, transactionId: parentRow.id, createdBy: "parent" })).kind, "missing");
    assert.equal((await takeBackChorePoints(tx, { householdId: 2, transactionId: row.id, createdBy: "parent" })).kind, "missing");

    // Several kids with one PIN (two days on, so the daily total starts again): all or none.
    const later = () => new Date(Date.now() + 2 * 24 * 60 * 60_000);
    const giveMany = (input: Record<string, unknown>) =>
      giveStars(1, { stars: 2, reason: "Being kind", pin: "2468", ...input } as never, { ex: tx, checkPin: rightPin, limits: roomy(), now: later });
    const before1 = await balanceOf(tx, 1, 1);
    const both = await giveMany({ memberIds: [1, 4] });
    assert.ok(both.ok && both.memberIds.length === 2 && both.leftToday === STARS_PER_DAY - 4, "the daily total counts every kid");
    assert.equal(await balanceOf(tx, 1, 1), before1 + 2);
    assert.equal(await balanceOf(tx, 1, 4), 2);
    assert.deepEqual(await giveMany({ memberIds: [1, 3] }).then(r => !r.ok && r.status), 404, "a kid from another household undoes it all");
    assert.equal(await balanceOf(tx, 1, 1), before1 + 2, "nothing written for the first kid either");
    assert.deepEqual(await giveMany({ memberIds: [1, 1] }).then(r => !r.ok && r.status), 400);
    assert.deepEqual(await giveMany({ memberIds: [] }).then(r => !r.ok && r.status), 400);
    assert.deepEqual(await giveMany({ memberIds: [1, 2, 3, 4, 5, 6, 7, 8, 9] }).then(r => !r.ok && r.status), 400, "at most 8 kids");

    throw new Rollback();
  });
} catch (err) {
  if (!(err instanceof Rollback)) throw err;
} finally {
  await pool.end();
}
console.log("kiosk stars tests passed");
