// Which chores the wall screen shows, against a real Postgres: a throwaway
// schema inside a transaction that is rolled back, so nothing is left behind.
// The bug: chores made in the app have no due date, and the screen asked only
// for due_date <= today, so they never showed.
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { and, isNull, sql } from "drizzle-orm";
import { db, pool, choresTable } from "@workspace/db";
import { SCREEN_CHORE_ORDER, choreOnScreenBy } from "../src/lib/kioskChores";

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
    `));
    const add = (title: string, frequency: string, dueDate: string | null, completedAt: Date | null = null) =>
      tx.insert(choresTable).values({ title, propertyId: 1, frequency, dueDate, completedAt, status: completedAt ? "approved" : "open" });
    await add("Clean room (made in the app, no date)", "once", null);
    await add("Feed the dog (daily, no date)", "daily", null);
    await add("Dishes (due today)", "daily", today);
    await add("Trash (overdue)", "weekly", "2026-12-10");
    await add("Science project (one-off, due Friday)", "once", "2026-12-18");
    await add("Mow (weekly, next one later)", "weekly", "2026-12-15");
    await add("Already done", "once", null, new Date());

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
    throw new Rollback();
  });
} catch (err) {
  if (!(err instanceof Rollback)) throw err;
} finally {
  await pool.end();
}
console.log("kiosk chores tests passed");
