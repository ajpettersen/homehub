// Quick setup's "Add N items" against a real Postgres, in a throwaway schema
// inside one transaction that is rolled back, so the database is left
// untouched: all or nothing, a retry adds nothing twice, duplicates skipped.
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { sql } from "drizzle-orm";
import { db, pool } from "@workspace/db";
import { addHomeSetup, addOtherPlace, HomeSetupInputError } from "../src/lib/homeSetup";

class Rollback extends Error {}

const migrationsDir = path.resolve(process.cwd(), "../../lib/db/migrations");
const [m0058, m0064, m0093, m0096, m0129] = await Promise.all(
  ["0058_chore_points.sql", "0064_kids_requests_and_points_cash.sql", "0093_kid_routines.sql", "0096_home_setup.sql", "0129_wall_morning_rotation_idle.sql"]
    .map(name => readFile(path.join(migrationsDir, name), "utf8")),
);
const schemaName = `home_setup_test_${crypto.randomUUID().replaceAll("-", "")}`;
const TODAY = "2026-12-13";
const scope = { householdId: 1, propertyIds: [10, 11] };
const id = () => crypto.randomUUID().replaceAll("-", "");

try {
  await db.transaction(async tx => {
    await tx.execute(sql.raw(`CREATE SCHEMA "${schemaName}"; SET LOCAL search_path TO "${schemaName}";`));
    await tx.execute(sql.raw(`
      CREATE TABLE households (id serial PRIMARY KEY);
      CREATE TABLE properties (id serial PRIMARY KEY, household_id integer, name text NOT NULL, type text NOT NULL DEFAULT 'house', icon text, address text,
        created_at timestamptz NOT NULL DEFAULT now());
      CREATE TABLE family_members (
        id serial PRIMARY KEY, household_id integer NOT NULL REFERENCES households(id),
        name text NOT NULL, role text NOT NULL, color text NOT NULL DEFAULT '#000', birth_date date,
        CONSTRAINT family_members_id_household_key UNIQUE (id, household_id)
      );
      CREATE TABLE chores (id serial PRIMARY KEY, title text NOT NULL, assignee_id integer, property_id integer NOT NULL,
        frequency text NOT NULL DEFAULT 'weekly', due_date date, start_date date, completed_at timestamptz, completed_by text,
        points integer NOT NULL DEFAULT 10, reward_cents integer NOT NULL DEFAULT 0, bundle_items jsonb NOT NULL DEFAULT '[]',
        status text NOT NULL DEFAULT 'open', completion_note text, up_for_grabs boolean NOT NULL DEFAULT false,
        grab_limit integer, grabbed_from_id integer, created_at timestamptz NOT NULL DEFAULT now());
      CREATE TABLE maintenance_tasks (id serial PRIMARY KEY, title text NOT NULL, canonical_key text, description text,
        property_id integer NOT NULL, category text NOT NULL DEFAULT 'other', assignee_id integer, frequency_days integer,
        schedule_type text NOT NULL DEFAULT 'recurring', is_completed boolean NOT NULL DEFAULT false,
        is_cleaner_task boolean NOT NULL DEFAULT false, last_completed_at timestamptz, last_completed_by text,
        start_date date, next_due_date date NOT NULL, created_at timestamptz NOT NULL DEFAULT now());
      CREATE TABLE wallet_transactions (id serial PRIMARY KEY, household_id integer NOT NULL, member_id integer NOT NULL,
        amount_cents integer NOT NULL, type text NOT NULL, description text NOT NULL, chore_id integer, occurrence_key text,
        created_by text NOT NULL, created_at timestamptz NOT NULL DEFAULT now());
      CREATE TABLE kiosk_reminders (id serial PRIMARY KEY, household_id integer NOT NULL);
      CREATE TABLE grocery_lists (id serial PRIMARY KEY);
      INSERT INTO households (id) VALUES (1), (2);
      INSERT INTO properties (id, household_id, name, type) VALUES (10, 1, 'Home', 'house'), (11, 1, 'Cabin', 'cabin'), (20, 2, 'Theirs', 'house');
      SELECT setval('properties_id_seq', 100);
      INSERT INTO family_members (id, household_id, name, role) VALUES
        (1, 1, 'Ava', 'child'), (2, 1, 'Mom', 'parent'), (3, 2, 'Other kid', 'child'), (4, 1, 'Ben', 'child');
      INSERT INTO maintenance_tasks (title, property_id, category, frequency_days, next_due_date) VALUES ('Change HVAC filter', 10, 'filter', 90, '2026-12-20');
      INSERT INTO chores (title, assignee_id, property_id, frequency) VALUES ('Make your bed', 1, 10, 'daily');
    `));
    for (const migration of [m0058, m0064, m0093, m0096, m0096, m0129]) await tx.execute(sql.raw(migration));

    const task = (title: string, over: Record<string, unknown> = {}) => ({
      title, description: null, category: "yard", frequencyDays: 180, nextDueDate: "2027-05-01", ...over,
    });
    const count = async (table: string, where = "true") =>
      Number((await tx.execute(sql.raw(`SELECT count(*)::int AS n FROM ${table} WHERE ${where}`))).rows[0].n);

    // ── Maintenance ──
    const first = id();
    const added = await addHomeSetup(scope, "parent", {
      part: "home", propertyId: 10, requestId: first,
      maintenance: [
        task("Clean gutters"),
        task("Replace furnace filter", { category: "filter", frequencyDays: 90, nextDueDate: TODAY }),
        task("Clean dryer vent", { category: "cleaning", frequencyDays: 365 }),
        task("Clean the gutters"), // the same job twice in one list
      ],
    }, TODAY, tx);
    assert.deepEqual(added.added, { maintenance: 2, chores: 0, routines: 0 });
    assert.deepEqual(added.skipped.sort(), ["Clean the gutters", "Replace furnace filter"].sort(), "furnace filter = the HVAC filter they have");
    assert.equal(added.repeated, false);
    assert.equal(await count("maintenance_tasks", "property_id = 10"), 3);
    // An untouched catalogue job gets the app's catalogue key.
    assert.equal((await tx.execute(sql.raw("SELECT canonical_key FROM maintenance_tasks WHERE title = 'Clean dryer vent'"))).rows[0].canonical_key, "dryer-vent-cleaning");
    const [{ start_date, next_due_date }] = (await tx.execute(sql.raw("SELECT start_date::text, next_due_date::text FROM maintenance_tasks WHERE title = 'Clean gutters'"))).rows as Array<Record<string, string>>;
    assert.equal(start_date, "2027-05-01");
    assert.equal(next_due_date, "2027-05-01");

    // The response was lost and the browser sends it again: same answer, nothing more.
    const again = await addHomeSetup(scope, "parent", {
      part: "home", propertyId: 10, requestId: first, maintenance: [task("Clean gutters"), task("Wash the deck")],
    }, TODAY, tx);
    assert.equal(again.repeated, true);
    assert.deepEqual(again.added, added.added);
    assert.equal(await count("maintenance_tasks", "property_id = 10"), 3);
    // A new request with the same list: all already there.
    const rerun = await addHomeSetup(scope, "parent", { part: "home", propertyId: 10, requestId: id(), maintenance: [task("Clean gutters")] }, TODAY, tx);
    assert.deepEqual(rerun.added.maintenance, 0);
    assert.deepEqual(rerun.skipped, ["Clean gutters"]);
    // The cabin is its own home.
    assert.equal((await addHomeSetup(scope, "parent", { part: "home", propertyId: 11, requestId: id(), maintenance: [task("Clean gutters")] }, TODAY, tx)).added.maintenance, 1);

    // Someone else's home, bad input: refused before anything is written.
    await assert.rejects(addHomeSetup(scope, "parent", { part: "home", propertyId: 20, requestId: id(), maintenance: [task("X")] }, TODAY, tx), HomeSetupInputError);
    await assert.rejects(addHomeSetup(scope, "parent", { part: "home", propertyId: 10, requestId: id(), maintenance: [task("Y", { frequencyDays: 0 })] }, TODAY, tx), HomeSetupInputError);
    await assert.rejects(addHomeSetup(scope, "parent", { part: "home", propertyId: 10, requestId: id(), maintenance: [task("Y", { nextDueDate: "2040-01-01" })] }, TODAY, tx), HomeSetupInputError);
    await assert.rejects(addHomeSetup(scope, "parent", { part: "home", propertyId: 10, requestId: "short", maintenance: [] }, TODAY, tx), HomeSetupInputError);
    await assert.rejects(addHomeSetup(scope, "parent", { part: "home", propertyId: 10, requestId: id(), maintenance: Array.from({ length: 151 }, (_, i) => task(`T${i}`)) }, TODAY, tx), HomeSetupInputError);

    // ── Chores and routines ──
    const chore = (title: string, memberId: number, over: Record<string, unknown> = {}) => ({
      title, memberId, frequency: "daily", points: 5, rewardCents: 0, dueDate: TODAY, ...over,
    });
    const morning = { memberId: 4, name: "Morning", days: 62, startsAt: "06:45", endsAt: "08:00", points: 5, steps: [{ text: "Get dressed", icon: "shirt" }] };

    // One bad chore (another household's kid) and nothing at all is added.
    await assert.rejects(addHomeSetup(scope, "parent", {
      part: "kids", requestId: id(), chores: [chore("Set the table", 1), chore("Set the table", 3)], routines: [morning],
    }, TODAY, tx), HomeSetupInputError);
    assert.equal(await count("chores"), 1, "all or nothing");
    assert.equal(await count("kid_routines"), 0, "all or nothing");
    // A routine a parent couldn't save either: nothing.
    await assert.rejects(addHomeSetup(scope, "parent", {
      part: "kids", requestId: id(), chores: [chore("Set the table", 1)], routines: [{ ...morning, memberId: 2 }],
    }, TODAY, tx), HomeSetupInputError);
    assert.equal(await count("chores"), 1);

    const kidsRequest = id();
    const kids = await addHomeSetup(scope, "parent", {
      part: "kids", requestId: kidsRequest,
      chores: [chore("Make bed", 1), chore("Make bed", 4), chore("Mow the lawn", 4, { frequency: "weekly", points: 20, rewardCents: 100, dueDate: "2026-12-19" })],
      routines: [morning],
    }, TODAY, tx);
    assert.deepEqual(kids.added, { maintenance: 0, chores: 2, routines: 1 });
    assert.deepEqual(kids.skipped, ["Make bed"], "Ava already makes her bed");
    const mow = (await tx.execute(sql.raw("SELECT * FROM chores WHERE title = 'Mow the lawn'"))).rows[0] as Record<string, unknown>;
    assert.equal(mow.assignee_id, 4);
    assert.equal(mow.property_id, 10, "chores go on the house, not the cabin");
    assert.equal(mow.reward_cents, 100);
    assert.equal(mow.points, 20);
    assert.equal(await count("kid_routine_steps"), 1);

    const kidsAgain = await addHomeSetup(scope, "parent", { part: "kids", requestId: kidsRequest, chores: [chore("Something new", 1)] }, TODAY, tx);
    assert.equal(kidsAgain.repeated, true);
    assert.equal(await count("chores"), 3);
    const rerunId = id();
    const kidsRerun = await addHomeSetup(scope, "parent", { part: "kids", requestId: rerunId, chores: [chore("Make bed", 4)], routines: [morning] }, TODAY, tx);
    assert.deepEqual(kidsRerun.added, { maintenance: 0, chores: 0, routines: 0 });
    assert.equal(await count("kid_routines"), 1);

    const [log] = (await tx.execute(sql.raw("SELECT part, last_add_request_id, added_at IS NOT NULL AS added FROM home_setup_answers WHERE part = 'kids'"))).rows as Array<Record<string, unknown>>;
    assert.equal(log.last_add_request_id, rerunId);
    assert.equal(log.added, true);

    // ── Another place ──
    assert.deepEqual(await addOtherPlace(scope, { name: "Lake place" }, tx), { id: 11, name: "Cabin", created: false }, "an existing cabin is reused");
    const theirs = { householdId: 2, propertyIds: [20] };
    const made = await addOtherPlace(theirs, { name: "  Lake <b>place</b>  " }, tx);
    assert.equal(made.created, true);
    assert.equal(made.name, "Lake bplace/b", "markup characters are dropped");
    assert.deepEqual(await addOtherPlace(theirs, { name: "Another" }, tx), { ...made, created: false }, "a second tap gives the same place");
    assert.equal(await count("properties", "household_id = 2 AND type = 'cabin'"), 1);
    assert.equal((await addOtherPlace({ householdId: 3, propertyIds: [] }, {}, tx)).name, "Cabin", "no name: Cabin");

    throw new Rollback();
  });
} catch (err) {
  if (!(err instanceof Rollback)) throw err;
} finally {
  await pool.end();
}

console.log("home setup add: ok");
