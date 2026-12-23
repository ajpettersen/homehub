// Undo for a chore checked off at the wall screen (lib/kioskChoreUndo.ts),
// against a real Postgres: a throwaway schema inside one transaction that is
// rolled back, so the database the test points at is left untouched.
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { eq, sql } from "drizzle-orm";
import { db, pool, choresTable } from "@workspace/db";
import { awardChorePoints, balanceOf } from "../src/lib/chorePoints";
import {
  UNDO_WINDOW_MS, forgetScreenCompletion, rememberScreenCompletion, resetScreenCompletions, screenCompletionFor, undoScreenChoreCompletion,
} from "../src/lib/kioskChoreUndo";

class Rollback extends Error {}

// ── What the screen may undo: its own completion, only for a few seconds ──
{
  resetScreenCompletions();
  const at = new Date("2026-12-15T13:00:00Z");
  const t = at.getTime();
  rememberScreenCompletion(1, "screen-a", 7, at, t);
  assert.deepEqual(screenCompletionFor(1, "screen-a", 7, t + 9_000), at, "the same screen, 9 s later");
  assert.deepEqual(screenCompletionFor(1, "screen-a", 7, t + UNDO_WINDOW_MS), at, "up to the window's end");
  assert.equal(screenCompletionFor(1, "screen-a", 7, t + UNDO_WINDOW_MS + 1), null, "never after it");
  assert.equal(screenCompletionFor(1, "screen-b", 7, t + 1_000), null, "never another screen");
  assert.equal(screenCompletionFor(2, "screen-a", 7, t + 1_000), null, "never another household");
  assert.equal(screenCompletionFor(1, "screen-a", 8, t + 1_000), null, "never another chore");
  assert.equal(screenCompletionFor(1, null, 7, t + 1_000), null, "an old-style cookie is its own screen");
  forgetScreenCompletion(1, "screen-a", 7);
  assert.equal(screenCompletionFor(1, "screen-a", 7, t + 1_000), null, "forgotten once used");
  // Memory stays small: hundreds of completions in a burst keep at most 500.
  for (let i = 0; i < 700; i++) rememberScreenCompletion(1, "screen-a", 1000 + i, at, t);
  assert.equal(screenCompletionFor(1, "screen-a", 1000, t + 1), null, "the oldest go first");
  assert.deepEqual(screenCompletionFor(1, "screen-a", 1699, t + 1), at);
  resetScreenCompletions();
}

const migrations = await Promise.all(["0058_chore_points.sql", "0064_kids_requests_and_points_cash.sql", "0077_chores_up_for_grabs.sql", "0093_kid_routines.sql", "0126_chore_start_date.sql", "0145_chore_grab_expiry_drop.sql"]
  .map(file => readFile(path.resolve(process.cwd(), `../../lib/db/migrations/${file}`), "utf8")));
const schemaName = `chore_undo_test_${crypto.randomUUID().replaceAll("-", "")}`;

try {
  await db.transaction(async tx => {
    await tx.execute(sql.raw(`CREATE SCHEMA "${schemaName}"; SET LOCAL search_path TO "${schemaName}";`));
    await tx.execute(sql.raw(`
      CREATE TABLE households (id serial PRIMARY KEY);
      CREATE TABLE properties (id serial PRIMARY KEY, household_id integer);
      CREATE TABLE family_members (
        id serial PRIMARY KEY, household_id integer NOT NULL REFERENCES households(id), name text NOT NULL, role text NOT NULL,
        color text NOT NULL DEFAULT '#000', birth_date date, CONSTRAINT family_members_id_household_key UNIQUE (id, household_id)
      );
      CREATE TABLE chores (
        id serial PRIMARY KEY, title text NOT NULL, assignee_id integer, property_id integer NOT NULL,
        frequency text NOT NULL DEFAULT 'weekly', due_date date, completed_at timestamptz, completed_by text,
        points integer NOT NULL DEFAULT 10, reward_cents integer NOT NULL DEFAULT 0, bundle_items jsonb NOT NULL DEFAULT '[]',
        status text NOT NULL DEFAULT 'open', completion_note text, created_at timestamptz NOT NULL DEFAULT now()
      );
      INSERT INTO households (id) VALUES (1), (2);
      INSERT INTO properties (id, household_id) VALUES (1, 1), (2, 2);
      INSERT INTO family_members (id, household_id, name, role) VALUES (1, 1, 'Nora', 'child'), (2, 1, 'Mom', 'parent');
      CREATE TABLE wallet_transactions (
        id serial PRIMARY KEY, household_id integer NOT NULL, member_id integer NOT NULL, amount_cents integer NOT NULL, type text NOT NULL,
        description text NOT NULL, chore_id integer, occurrence_key text, created_by text NOT NULL, created_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE TABLE kiosk_reminders (id serial PRIMARY KEY, household_id integer NOT NULL);
      CREATE TABLE grocery_lists (id serial PRIMARY KEY);
    `));
    for (const migration of migrations) await tx.execute(sql.raw(migration));

    const H = 1;
    const NORA = 1;
    const scope = { householdId: H, propertyIds: [1] };
    // What the complete route does: check it off, credit the points.
    async function checkOff(id: number, at: Date) {
      const [chore] = await tx.update(choresTable).set({ completedAt: at, completedBy: "Nora", status: "approved" })
        .where(eq(choresTable.id, id)).returning();
      await awardChorePoints(tx, { householdId: H, chore, createdBy: "Nora" });
      return chore;
    }

    // ── Undo: reopens the chore and takes its points back, exactly once ──
    const [bed] = await tx.insert(choresTable).values({ title: "Make your bed", assigneeId: NORA, propertyId: 1, points: 5 }).returning();
    const done = await checkOff(bed.id, new Date());
    assert.equal(await balanceOf(tx, H, NORA), 5);
    const undone = await undoScreenChoreCompletion(tx, { ...scope, choreId: bed.id, completedAt: done.completedAt! });
    assert.deepEqual(undone, { kind: "ok", points: 5, title: "Make your bed", assigneeId: 1 });
    assert.equal(await balanceOf(tx, H, NORA), 0, "points back");
    const [reopened] = await tx.select().from(choresTable).where(eq(choresTable.id, bed.id));
    assert.equal(reopened.completedAt, null, "open again");
    assert.equal(reopened.status, "open");
    const ledger = await tx.execute<{ type: string; points: number; created_by: string }>(sql`SELECT type, points, created_by FROM point_transactions WHERE chore_id = ${bed.id} ORDER BY id`).then(result => result.rows);
    assert.deepEqual(ledger.map(row => [row.type, row.points]), [["chore", 5], ["chore_undo", -5]], "the ledger's own reversal");
    assert.equal(ledger[1].created_by, "wall-screen");
    // Twice: nothing more.
    assert.equal((await undoScreenChoreCompletion(tx, { ...scope, choreId: bed.id, completedAt: done.completedAt! })).kind, "changed");
    assert.equal(await balanceOf(tx, H, NORA), 0);

    // ── Only that completion: checked off again since, the old one can't be undone ──
    const again = await checkOff(bed.id, new Date(Date.now() + 5));
    assert.equal(await balanceOf(tx, H, NORA), 5, "earned again");
    assert.equal((await undoScreenChoreCompletion(tx, { ...scope, choreId: bed.id, completedAt: done.completedAt! })).kind, "changed");
    assert.equal(await balanceOf(tx, H, NORA), 5, "the newer completion stays");
    assert.equal((await undoScreenChoreCompletion(tx, { ...scope, choreId: bed.id, completedAt: again.completedAt! })).kind, "ok");

    // ── Never a paid chore, nor one waiting for a parent ──
    const [paid] = await tx.insert(choresTable).values({ title: "Wash the car", assigneeId: NORA, propertyId: 1, points: 20, rewardCents: 500 }).returning();
    const [paidDone] = await tx.update(choresTable).set({ completedAt: new Date(), status: "pending" }).where(eq(choresTable.id, paid.id)).returning();
    assert.equal((await undoScreenChoreCompletion(tx, { ...scope, choreId: paid.id, completedAt: paidDone.completedAt! })).kind, "changed");
    const [paidApproved] = await tx.update(choresTable).set({ status: "approved" }).where(eq(choresTable.id, paid.id)).returning();
    assert.equal((await undoScreenChoreCompletion(tx, { ...scope, choreId: paid.id, completedAt: paidApproved.completedAt! })).kind, "changed");

    // ── Only this household's chores ──
    const [theirs] = await tx.insert(choresTable).values({ title: "Their chore", propertyId: 2, points: 0 }).returning();
    const [theirsDone] = await tx.update(choresTable).set({ completedAt: new Date(), status: "approved" }).where(eq(choresTable.id, theirs.id)).returning();
    assert.equal((await undoScreenChoreCompletion(tx, { ...scope, choreId: theirs.id, completedAt: theirsDone.completedAt! })).kind, "missing");

    // ── A chore worth nothing (or a parent's) just reopens ──
    const [free] = await tx.insert(choresTable).values({ title: "Pick up toys", assigneeId: 2, propertyId: 1, points: 10 }).returning();
    const freeDone = await checkOff(free.id, new Date());
    assert.deepEqual(await undoScreenChoreCompletion(tx, { ...scope, choreId: free.id, completedAt: freeDone.completedAt! }), { kind: "ok", points: 0, title: "Pick up toys", assigneeId: 2 });
    const [freeAfter] = await tx.select().from(choresTable).where(eq(choresTable.id, free.id));
    assert.equal(freeAfter.completedAt, null);

    throw new Rollback();
  });
} catch (err) {
  if (!(err instanceof Rollback)) throw err;
} finally {
  await pool.end();
}

console.log("wall screen chore undo tests passed");
