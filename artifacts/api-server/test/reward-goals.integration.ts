// Reward goals against a real Postgres: a throwaway schema inside one
// transaction that is rolled back, so the database is left untouched.
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { sql } from "drizzle-orm";
import { db, pool, rewardsTable } from "@workspace/db";
import { requestReward, rewardGoals, setRewardGoal } from "../src/lib/chorePoints";

class Rollback extends Error {}
const migrationsDir = path.resolve(process.cwd(), "../../lib/db/migrations");
const [m0058, m0064, m0093, m0094, m0157] = await Promise.all(["0058_chore_points.sql", "0064_kids_requests_and_points_cash.sql", "0093_kid_routines.sql", "0094_reward_goals.sql", "0157_money_rewards.sql"]
  .map(name => readFile(path.join(migrationsDir, name), "utf8")));
const schemaName = `goals_test_${crypto.randomUUID().replaceAll("-", "")}`;

try {
  await db.transaction(async tx => {
    await tx.execute(sql.raw(`CREATE SCHEMA "${schemaName}"; SET LOCAL search_path TO "${schemaName}";`));
    await tx.execute(sql.raw(`
      CREATE TABLE households (id serial PRIMARY KEY);
      CREATE TABLE family_members (
        id serial PRIMARY KEY, household_id integer NOT NULL REFERENCES households(id),
        name text NOT NULL, role text NOT NULL, color text NOT NULL DEFAULT '#000', birth_date date,
        CONSTRAINT family_members_id_household_key UNIQUE (id, household_id)
      );
      CREATE TABLE chores (id serial PRIMARY KEY, title text NOT NULL, points integer NOT NULL DEFAULT 0);
      CREATE TABLE wallet_transactions (id serial PRIMARY KEY, household_id integer NOT NULL, member_id integer NOT NULL,
        amount_cents integer NOT NULL, type text NOT NULL, description text NOT NULL, chore_id integer, occurrence_key text,
        created_by text NOT NULL, created_at timestamptz NOT NULL DEFAULT now());
      CREATE TABLE kiosk_reminders (id serial PRIMARY KEY, household_id integer NOT NULL);
      CREATE TABLE grocery_lists (id serial PRIMARY KEY);
      INSERT INTO households (id) VALUES (1), (2);
      INSERT INTO family_members (id, household_id, name, role) VALUES
        (1, 1, 'Ava', 'child'), (2, 1, 'Mom', 'parent'), (3, 2, 'Other kid', 'child');
    `));
    await tx.execute(sql.raw(m0058));
    await tx.execute(sql.raw(m0064));
    await tx.execute(sql.raw(m0093));
    await tx.execute(sql.raw(m0094));
    await tx.execute(sql.raw(m0094)); // safe to run twice
    await tx.execute(sql.raw(m0157));

    const [bike] = await tx.insert(rewardsTable).values({ householdId: 1, title: "New bike", cost: 400, createdBy: "p" }).returning();
    const [movie] = await tx.insert(rewardsTable).values({ householdId: 1, title: "Movie night", cost: 50, createdBy: "p" }).returning();
    const [elsewhere] = await tx.insert(rewardsTable).values({ householdId: 2, title: "Theirs", cost: 10, createdBy: "p" }).returning();

    // Only this household's kids, and only this household's rewards.
    assert.equal((await setRewardGoal(tx, { householdId: 1, memberId: 2, rewardId: bike.id, by: "p" })).kind, "missing", "a parent has no goal");
    assert.equal((await setRewardGoal(tx, { householdId: 1, memberId: 3, rewardId: bike.id, by: "p" })).kind, "missing", "another household's kid");
    assert.equal((await setRewardGoal(tx, { householdId: 1, memberId: 1, rewardId: elsewhere.id, by: "p" })).kind, "missing", "another household's reward");
    assert.equal((await setRewardGoal(tx, { householdId: 2, memberId: 1, rewardId: elsewhere.id, by: "p" })).kind, "missing");

    assert.deepEqual(await setRewardGoal(tx, { householdId: 1, memberId: 1, rewardId: bike.id, by: "p" }), { kind: "ok", goal: { rewardId: String(bike.id), title: "New bike", cost: 400 } });
    assert.deepEqual((await rewardGoals(tx, 1)).get(1), { rewardId: String(bike.id), title: "New bike", cost: 400 });
    assert.equal((await rewardGoals(tx, 2)).size, 0, "the other household sees none");
    // Changing it replaces it (one goal per kid).
    await setRewardGoal(tx, { householdId: 1, memberId: 1, rewardId: movie.id, by: "p" });
    assert.equal((await rewardGoals(tx, 1)).get(1)?.title, "Movie night");
    // Asking for it is the ordinary request: refused without enough points.
    assert.equal((await requestReward(tx, { householdId: 1, memberId: 1, rewardId: movie.id, source: "screen" })).kind, "notEnough");
    // Clearing it; deleting the reward clears it too.
    assert.deepEqual(await setRewardGoal(tx, { householdId: 1, memberId: 1, rewardId: null, by: "p" }), { kind: "ok", goal: null });
    assert.equal((await rewardGoals(tx, 1)).size, 0);
    await setRewardGoal(tx, { householdId: 1, memberId: 1, rewardId: bike.id, by: "p" });
    await tx.execute(sql`DELETE FROM rewards WHERE id = ${bike.id}`);
    assert.equal((await rewardGoals(tx, 1)).size, 0, "deleting the reward clears the goal");

    throw new Rollback();
  });
} catch (err) {
  if (!(err instanceof Rollback)) throw err;
} finally {
  await pool.end();
}

console.log("reward goals tests passed");
