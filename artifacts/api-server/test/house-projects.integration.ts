// House projects (src/lib/houseProjects.ts), against a real Postgres: a
// throwaway schema built inside a transaction that is rolled back, so the
// database the test points at is left untouched. Covers the page working
// before migration 0101, the ready-made list made once, steps and notes, the
// access rules the routes use, a project owner being an adult, and the voice
// read seeing the House projects list only.
// Run: pnpm --filter @workspace/api-server run test:house-projects
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { sql } from "drizzle-orm";
import { db, pool } from "@workspace/db";
import {
  HOUSE_PROJECTS_NAME,
  ProjectsNeedMigration,
  STEPS_PER_ITEM_MAX,
  addStep,
  cleanNotes,
  cleanStep,
  deleteStep,
  ensureHouseProjectsList,
  houseProjectsForVoice,
  houseProjectsListId,
  isHouseholdAdult,
  loadProject,
  moveStep,
  projectCounts,
  resolveAccessibleItem,
  resolveAccessibleStep,
  saveNotes,
  updateStep,
} from "../src/lib/houseProjects";
import { formatProjects } from "../src/lib/voiceHouseholdReads";

class Rollback extends Error {}
const schemaName = `house_projects_test_${crypto.randomUUID().replaceAll("-", "")}`;
const migration = await readFile(path.resolve(process.cwd(), "../../lib/db/migrations/0101_house_projects.sql"), "utf8");
const TODAY = "2026-12-13";

try {
  await db.transaction(async tx => {
    await tx.execute(sql.raw(`CREATE SCHEMA "${schemaName}"; SET LOCAL search_path TO "${schemaName}";`));
    await tx.execute(sql.raw(`
      CREATE TABLE households (id serial PRIMARY KEY);
      CREATE TABLE properties (id serial PRIMARY KEY, household_id integer NOT NULL REFERENCES households(id), name text NOT NULL);
      CREATE TABLE family_members (
        id serial PRIMARY KEY,
        household_id integer NOT NULL REFERENCES households(id),
        name text NOT NULL,
        role text NOT NULL DEFAULT 'child'
      );
      CREATE TABLE todo_lists (
        id serial PRIMARY KEY,
        household_id integer NOT NULL REFERENCES households(id) ON DELETE CASCADE,
        name text NOT NULL,
        assignee_id integer REFERENCES family_members(id) ON DELETE SET NULL,
        property_id integer REFERENCES properties(id) ON DELETE SET NULL,
        sort_order integer NOT NULL DEFAULT 0,
        created_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE TABLE todo_items (
        id serial PRIMARY KEY,
        list_id integer NOT NULL REFERENCES todo_lists(id) ON DELETE CASCADE,
        content text NOT NULL,
        completed boolean NOT NULL DEFAULT false,
        due_date date,
        assignee_id integer REFERENCES family_members(id) ON DELETE SET NULL,
        created_at timestamptz NOT NULL DEFAULT now()
      );
      INSERT INTO households (id) VALUES (1), (2);
      INSERT INTO properties (id, household_id, name) VALUES (1, 1, 'Home'), (2, 1, 'Cabin');
      INSERT INTO family_members (id, household_id, name, role) VALUES
        (1, 1, 'Mom', 'parent'), (2, 1, 'Sam', 'child'), (3, 2, 'Other parent', 'parent');
      INSERT INTO todo_lists (id, household_id, name, assignee_id, property_id) VALUES
        (10, 1, 'Mom''s errands', 1, NULL),
        (11, 1, 'Cabin packing', NULL, 2),
        (20, 2, 'Other household', NULL, NULL);
      SELECT setval('todo_lists_id_seq', 100);
      INSERT INTO todo_items (id, list_id, content, due_date) VALUES
        (1, 10, 'Call the dentist', '2026-12-15'),
        (2, 11, 'Pack towels', NULL),
        (3, 20, 'Their thing', NULL);
      SELECT setval('todo_items_id_seq', 100);
    `));

    // Before the migration: nothing to read, nothing made, writes say so.
    // Each check runs in its own savepoint, since a missing table aborts the transaction.
    const before = async <T>(work: () => Promise<T>): Promise<T> => {
      await tx.execute(sql.raw("SAVEPOINT before_migration"));
      try {
        return await work();
      } finally {
        await tx.execute(sql.raw("ROLLBACK TO SAVEPOINT before_migration"));
      }
    };
    assert.equal(await before(() => houseProjectsListId(1, tx)), null);
    assert.equal(await before(() => ensureHouseProjectsList(1, tx)), null);
    assert.equal((await before(() => projectCounts([1], tx))).size, 0);
    assert.deepEqual(await before(() => loadProject(1, tx)), { available: false, notes: null, steps: [] });
    assert.deepEqual(await before(() => houseProjectsForVoice(1, tx)), { open: [], doneCount: 0 });
    await assert.rejects(before(() => addStep(1, "Buy wood", tx)), ProjectsNeedMigration);
    await assert.rejects(before(() => saveNotes(1, "x", tx)), ProjectsNeedMigration);
    await assert.rejects(before(() => resolveAccessibleStep(1, { householdId: 1, propertyIds: [1, 2] }, tx)), ProjectsNeedMigration);
    const [{ lists }] = (await tx.execute(sql.raw("SELECT count(*)::int AS lists FROM todo_lists"))).rows as Array<{ lists: number }>;
    assert.equal(lists, 3, "no list was made before the migration");

    await tx.execute(sql.raw(migration));
    await tx.execute(sql.raw(migration)); // Safe to run twice.

    // The ready-made list: made once per household, never duplicated.
    assert.equal(await houseProjectsListId(1, tx), null, "reading never makes the list");
    const listId = await ensureHouseProjectsList(1, tx);
    assert.ok(listId);
    assert.equal(await ensureHouseProjectsList(1, tx), listId);
    assert.equal(await houseProjectsListId(1, tx), listId);
    const otherListId = await ensureHouseProjectsList(2, tx);
    assert.ok(otherListId && otherListId !== listId);
    const made = (await tx.execute(sql.raw(`SELECT name, household_id, property_id, assignee_id FROM todo_lists WHERE id = ${listId}`))).rows[0] as Record<string, unknown>;
    assert.deepEqual(made, { name: HOUSE_PROJECTS_NAME, household_id: 1, property_id: null, assignee_id: null });
    await assert.rejects(tx.transaction(async sp => {
      await sp.execute(sql.raw(`INSERT INTO todo_lists (id, household_id, name) VALUES (500, 1, 'Second')`));
      await sp.execute(sql.raw(`INSERT INTO todo_project_lists (household_id, list_id) VALUES (1, 500)`));
    }), "a second House projects list for a household is refused");

    // A project with steps and notes.
    await tx.execute(sql.raw(`INSERT INTO todo_items (id, list_id, content, due_date) VALUES
      (50, ${listId}, 'Build the wall-screen frame', '2026-12-20'),
      (51, ${listId}, 'Paint the hallway', NULL),
      (52, ${listId}, 'Fix the gate', NULL)`));
    await tx.execute(sql.raw(`UPDATE todo_items SET completed = true WHERE id = 52`));
    const wood = await addStep(50, "Buy wood", tx);
    const cut = await addStep(50, "Cut", tx);
    const stain = await addStep(50, "Stain", tx);
    const mount = await addStep(50, "Mount the tablet", tx);
    assert.ok(wood !== "too_many" && cut !== "too_many" && stain !== "too_many" && mount !== "too_many");
    await updateStep(wood.id, { completed: true }, tx);
    await updateStep(cut.id, { completed: true }, tx);
    await moveStep(mount.id, "up", tx);
    await moveStep(wood.id, "up", tx); // Already first: no change.
    await saveNotes(50, "Oak, 1x3, from the lumber yard", tx);
    let project = await loadProject(50, tx);
    assert.equal(project.available, true);
    assert.equal(project.notes, "Oak, 1x3, from the lumber yard");
    assert.deepEqual(project.steps.map(step => step.content), ["Buy wood", "Cut", "Mount the tablet", "Stain"]);
    const counts = await projectCounts([50, 51, 1], tx);
    assert.deepEqual(counts.get(50), { total: 4, done: 2, hasNotes: true });
    assert.equal(counts.get(51), undefined);
    await saveNotes(50, null, tx);
    project = await loadProject(50, tx);
    assert.equal(project.notes, null);
    await deleteStep(stain.id, tx);
    assert.equal((await loadProject(50, tx)).steps.length, 3);

    // Steps are capped per item.
    for (let index = 0; index < STEPS_PER_ITEM_MAX; index++) await addStep(51, `Step ${index + 1}`, tx);
    assert.equal(await addStep(51, "One too many", tx), "too_many");

    // Input cleaning.
    assert.equal(cleanStep("  Buy\n wood  "), "Buy wood");
    assert.equal(cleanStep(""), null);
    assert.equal(cleanStep("x".repeat(201)), null);
    assert.equal(cleanStep(42), null);
    assert.equal(cleanNotes("  line one\nline two  "), "line one\nline two");
    assert.equal(cleanNotes("   "), null);
    assert.equal(cleanNotes(null), null);
    assert.equal(cleanNotes("x".repeat(4001)), undefined);
    assert.equal(cleanNotes(5), undefined);

    // Access: the household, and the list's property when it has one.
    const everything = { householdId: 1, propertyIds: [1, 2] };
    const homeOnly = { householdId: 1, propertyIds: [1] };
    assert.deepEqual(await resolveAccessibleItem(50, everything, tx), { id: 50, listId });
    assert.equal(await resolveAccessibleItem(3, everything, tx), null, "another household's item");
    assert.equal(await resolveAccessibleItem(2, homeOnly, tx), null, "a property the person can't reach");
    assert.ok(await resolveAccessibleItem(2, everything, tx));
    assert.equal(await resolveAccessibleItem(9999, everything, tx), null);
    assert.ok(await resolveAccessibleStep(cut.id, everything, tx));
    assert.equal(await resolveAccessibleStep(cut.id, { householdId: 2, propertyIds: [] }, tx), null, "another household's step");
    const packStep = await addStep(2, "Beach towels", tx);
    assert.ok(packStep !== "too_many");
    assert.equal(await resolveAccessibleStep(packStep.id, homeOnly, tx), null, "a step on a property list the person can't reach");

    // A project's owner is an adult in the household.
    assert.equal(await isHouseholdAdult(1, 1, tx), true);
    assert.equal(await isHouseholdAdult(2, 1, tx), false, "a child");
    assert.equal(await isHouseholdAdult(3, 1, tx), false, "another household's parent");

    // The voice read: open projects on the House projects list only.
    await addStep(1, "SECRET personal step", tx);
    await saveNotes(1, "SECRET personal note", tx);
    await tx.execute(sql.raw(`UPDATE todo_items SET assignee_id = 1 WHERE id = 50`));
    const voice = await houseProjectsForVoice(1, tx);
    assert.deepEqual(voice.open.map(item => item.title), ["Build the wall-screen frame", "Paint the hallway"]);
    assert.equal(voice.doneCount, 1);
    assert.deepEqual(Object.keys(voice.open[0]).sort(), ["dueDate", "steps", "title"]);
    const spoken = formatProjects(voice, TODAY);
    assert.match(spoken, /Build the wall-screen frame, due Sun Dec 20: 2 of 3 steps done; left: Mount the tablet/);
    for (const hidden of ["Call the dentist", "SECRET", "Pack towels", "Beach towels", "Oak", "Mom", "Their thing"]) {
      assert.ok(!spoken.includes(hidden), `the voice read included ${hidden}`);
    }
    assert.deepEqual(await houseProjectsForVoice(2, tx), { open: [], doneCount: 0 }, "another household sees only its own list");

    // Deleting the item takes its steps and notes with it.
    await tx.execute(sql.raw(`DELETE FROM todo_items WHERE id = 1`));
    const [{ leftover }] = (await tx.execute(sql.raw(`SELECT (SELECT count(*) FROM todo_item_steps WHERE item_id = 1) + (SELECT count(*) FROM todo_item_notes WHERE item_id = 1) AS leftover`))).rows as Array<{ leftover: string }>;
    assert.equal(Number(leftover), 0);

    throw new Rollback();
  });
} catch (err) {
  if (!(err instanceof Rollback)) {
    await pool.end();
    throw err;
  }
}
await pool.end();
console.log("house projects tests passed");
