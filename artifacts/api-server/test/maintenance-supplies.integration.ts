// Maintenance supplies (src/lib/maintenanceSupplies.ts), against a real
// Postgres: a throwaway schema built inside a transaction that is rolled back.
// Covers the input checks, suggestions, Maintenance working before migration
// 0108, marking a linked task done and setting the count, the low point
// putting it on the shopping list (once, household section, never twice while
// it's still there), and who may see and change what.
// Run: pnpm --filter @workspace/api-server run test:maintenance-supplies
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { sql } from "drizzle-orm";
import { db, pool } from "@workspace/db";
import {
  SupplyError,
  SuppliesNeedMigration,
  cleanBuyLink,
  cleanSupplyCount,
  cleanSupplyInput,
  countAfterUse,
  createSupply,
  deleteSupply,
  dismissSuggestion,
  loadSupplies,
  recordSupplyCount,
  setTaskSupply,
  shoppingName,
  shouldGoOnShoppingList,
  suggestSupplyForTask,
  suppliesForAssistant,
  supplyStatus,
  updateSupply,
  type SupplyScope,
} from "../src/lib/maintenanceSupplies";
import { formatLiveSnapshot } from "../src/lib/aiLiveContext";

// ── pure checks ───────────────────────────────────────────────────────────────

assert.equal(countAfterUse(4, 1), 3);
assert.equal(countAfterUse(1, 2), 0, "never below zero");
assert.equal(shouldGoOnShoppingList(3, 1, 1), true, "reaching the low point");
assert.equal(shouldGoOnShoppingList(1, 0, 1), true, "already low and going lower still counts");
assert.equal(shouldGoOnShoppingList(3, 2, 1), false, "above the low point");
assert.equal(shouldGoOnShoppingList(1, 1, 1), false, "not lowered by this completion");
assert.equal(shouldGoOnShoppingList(0, 5, 1), false, "restocked");
assert.equal(shouldGoOnShoppingList(3, 0, null), false, "no low point, never");
assert.equal(supplyStatus({ quantity: 0, lowPoint: 1 }), "out");
assert.equal(supplyStatus({ quantity: 1, lowPoint: 1 }), "low");
assert.equal(supplyStatus({ quantity: 2, lowPoint: 1 }), "ok");
assert.equal(supplyStatus({ quantity: 2, lowPoint: null }), "ok");
assert.equal(cleanSupplyCount(undefined), null, "skip");
assert.equal(cleanSupplyCount(null), null, "skip");
assert.equal(cleanSupplyCount(3), 3);
assert.equal(cleanSupplyCount("3"), 3);
for (const bad of [-1, 1.5, 10000, "three", {}]) assert.equal(cleanSupplyCount(bad), "bad", `count ${String(bad)}`);
assert.equal(cleanBuyLink("https://www.example.com/filter?x=1"), "https://www.example.com/filter?x=1");
for (const bad of ["javascript:alert(1)", "ftp://example.com", "https://user:pw@example.com", "https://localhost/", "not a link"]) {
  assert.equal(cleanBuyLink(bad), "bad", bad);
}
{
  const good = cleanSupplyInput({ name: "  Furnace\nfilter  ", quantity: "4", unit: "filters", lowPoint: 1, partNumber: "16x25x1" }, false);
  assert.ok(good.ok);
  assert.deepEqual(good.value, { name: "Furnace filter", quantity: 4, unit: "filters", lowPoint: 1, partNumber: "16x25x1" });
  assert.equal(cleanSupplyInput({ quantity: 1 }, false).ok, false, "a name is required");
  assert.equal(cleanSupplyInput({ name: "Salt", quantity: -2 }, false).ok, false);
  assert.equal(cleanSupplyInput({ name: "Salt", buyLink: "javascript:x" }, false).ok, false);
  const partial = cleanSupplyInput({ quantity: 2 }, true);
  assert.ok(partial.ok);
  assert.deepEqual(partial.value, { quantity: 2 }, "an edit changes only what it sends");
}
assert.equal(shoppingName({ name: "Furnace filter", partNumber: "16x25x1" }), "Furnace filter (16x25x1)");
assert.equal(shoppingName({ name: "Furnace filter 16x25x1", partNumber: "16x25x1" }), "Furnace filter 16x25x1");
assert.equal(shoppingName({ name: "Softener salt", partNumber: null }), "Softener salt");

assert.deepEqual(suggestSupplyForTask("Change furnace filter"), { name: "Furnace filter", unit: "filters", uses: 1 });
assert.deepEqual(suggestSupplyForTask("Replace HVAC air filter"), { name: "Furnace filter", unit: "filters", uses: 1 });
assert.deepEqual(suggestSupplyForTask("Replace refrigerator water filter"), { name: "Fridge water filter", unit: "filters", uses: 1 });
assert.deepEqual(suggestSupplyForTask("Add softener salt"), { name: "Water softener salt", unit: "bags", uses: 1 });
assert.deepEqual(suggestSupplyForTask("Test smoke detector batteries"), { name: "9V batteries", unit: "batteries", uses: 1 });
assert.deepEqual(suggestSupplyForTask("Replace porch light bulb"), { name: "Light bulbs", unit: "bulbs", uses: 1 });
assert.equal(suggestSupplyForTask("Clean dishwasher filter"), null, "cleaned, not replaced");
assert.equal(suggestSupplyForTask("Clean range hood filter"), null);
assert.equal(suggestSupplyForTask("Clean gutters"), null);

// ── against Postgres ──────────────────────────────────────────────────────────

class Rollback extends Error {}
const schemaName = `maintenance_supplies_test_${crypto.randomUUID().replaceAll("-", "")}`;
const migration = await readFile(path.resolve(process.cwd(), "../../lib/db/migrations/0108_maintenance_supplies.sql"), "utf8");

const family: SupplyScope = { householdId: 1, propertyIds: [1, 2], role: "family" };
const cleaner: SupplyScope = { householdId: 1, propertyIds: [2], role: "cleaner" };
const stranger: SupplyScope = { householdId: 2, propertyIds: [3], role: "family" };

async function rejects(work: Promise<unknown>, status: number, label: string) {
  await assert.rejects(work, (err: unknown) => err instanceof SupplyError && err.status === status, label);
}

try {
  await db.transaction(async tx => {
    await tx.execute(sql.raw(`CREATE SCHEMA "${schemaName}"; SET LOCAL search_path TO "${schemaName}";`));
    await tx.execute(sql.raw(`
      CREATE TABLE households (id serial PRIMARY KEY);
      CREATE TABLE properties (id serial PRIMARY KEY, household_id integer REFERENCES households(id), name text NOT NULL);
      CREATE TABLE maintenance_tasks (
        id serial PRIMARY KEY, title text NOT NULL,
        property_id integer NOT NULL REFERENCES properties(id) ON DELETE CASCADE
      );
      CREATE TABLE household_stores (
        id serial PRIMARY KEY, household_id integer NOT NULL REFERENCES households(id),
        name text NOT NULL, is_default boolean NOT NULL DEFAULT false
      );
      CREATE TABLE grocery_lists (
        id serial PRIMARY KEY, name text NOT NULL,
        property_id integer NOT NULL REFERENCES properties(id) ON DELETE CASCADE,
        store_id integer REFERENCES household_stores(id) ON DELETE SET NULL,
        created_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE TABLE grocery_items (
        id serial PRIMARY KEY,
        list_id integer NOT NULL REFERENCES grocery_lists(id) ON DELETE CASCADE,
        name text NOT NULL, quantity text, category text,
        checked boolean NOT NULL DEFAULT false, added_by text,
        store_id integer REFERENCES household_stores(id) ON DELETE SET NULL,
        created_at timestamptz NOT NULL DEFAULT now()
      );
      INSERT INTO households (id) VALUES (1), (2);
      INSERT INTO properties (id, household_id, name) VALUES (1, 1, 'Home'), (2, 1, 'Cabin'), (3, 2, 'Elsewhere');
      INSERT INTO maintenance_tasks (id, title, property_id) VALUES
        (1, 'Change furnace filter', 1), (2, 'Add softener salt', 1), (3, 'Cabin furnace filter', 2), (4, 'Their filter', 3);
      INSERT INTO household_stores (id, household_id, name, is_default) VALUES (7, 1, 'Menards', true);
      INSERT INTO grocery_lists (id, name, property_id) VALUES (20, 'Costco run', 1), (21, 'Groceries', 1);
    `));

    // Before 0108: reads say "not switched on", completing a task never trips on it.
    await assert.rejects(tx.transaction(sp => loadSupplies(family, sp)), SuppliesNeedMigration);
    assert.equal(await recordSupplyCount(family, { id: 1, propertyId: 1 }, 3, tx), null);
    assert.deepEqual(await suppliesForAssistant(family, tx), []);

    await tx.execute(sql.raw(migration));
    await tx.execute(sql.raw(migration)); // safe to run twice

    // Adding: family only, own places only.
    const filter = await createSupply(family, { name: "Furnace filter", partNumber: "16x25x1", quantity: 3, unit: "filters", lowPoint: 1, propertyId: 1 }, tx);
    const salt = await createSupply(family, { name: "Water softener salt", quantity: 4, unit: "bags", lowPoint: 2, propertyId: null }, tx);
    const cabinFilter = await createSupply(family, { name: "Cabin filter", quantity: 2, unit: "filters", propertyId: 2 }, tx);
    assert.equal(cabinFilter.lowPoint, 1, "a new supply's low point defaults to 1");
    await rejects(createSupply(cleaner, { name: "Rags", propertyId: 2 }, tx), 403, "a cleaner can't add supplies");
    await rejects(createSupply(family, { name: "Theirs", propertyId: 3 }, tx), 403, "another household's place");

    // Linking: the supply must be the task's place's or the whole household's.
    await setTaskSupply(family, 1, filter.id, 1, tx);
    await setTaskSupply(family, 2, salt.id, 2, tx);
    await rejects(setTaskSupply(family, 3, filter.id, 1, tx), 400, "Home's filter on a cabin task");
    await rejects(setTaskSupply(family, 4, salt.id, 1, tx), 404, "another household's task");
    await rejects(setTaskSupply(family, 1, filter.id, 0, tx), 400, "uses 0");
    await rejects(setTaskSupply(cleaner, 3, cabinFilter.id, 1, tx), 403, "a cleaner can't link");
    await rejects(setTaskSupply(stranger, 1, filter.id, 1, tx), 404, "a stranger can't link our task");

    // Who sees what.
    const seen = await loadSupplies(family, tx);
    assert.deepEqual(seen.supplies.map(s => s.name).sort(), ["Cabin filter", "Furnace filter", "Water softener salt"]);
    assert.deepEqual(seen.links.map(l => [l.taskId, l.supplyId, l.uses]).sort(), [["1", String(filter.id), 1], ["2", String(salt.id), 2]]);
    assert.deepEqual((await loadSupplies(cleaner, tx)).supplies.map(s => s.name), ["Cabin filter"], "a cleaner sees their place's only, not household-wide ones");
    assert.deepEqual((await loadSupplies(stranger, tx)).supplies, [], "another household sees nothing");
    await rejects(updateSupply(stranger, filter.id, { quantity: 99 }, tx), 404, "a stranger can't edit");
    await rejects(deleteSupply(cleaner, cabinFilter.id, tx), 403, "a cleaner can't delete");

    // Done, with "how many now?": 3 filters, uses 1, prefill 2, answer 2.
    const first = await recordSupplyCount(family, { id: 1, propertyId: 1 }, 2, tx);
    assert.ok(first);
    assert.equal(first.previous, 3);
    assert.equal(first.supply.quantity, 2);
    assert.equal(first.supply.status, "ok");
    assert.equal(first.shoppingList, null, "still above the low point: nothing added");

    // Next change: 1 left reaches the low point and goes on the shopping list.
    const second = await recordSupplyCount(family, { id: 1, propertyId: 1 }, 1, tx);
    assert.ok(second?.shoppingList);
    assert.equal(second.supply.status, "low");
    assert.equal(second.shoppingList.listName, "Groceries", "the list called Groceries over the older Costco run");
    assert.equal(second.shoppingList.added, true);
    const items = (await tx.execute(sql.raw(`SELECT list_id, name, category, checked, added_by, store_id FROM grocery_items`))).rows;
    assert.deepEqual(items, [{ list_id: 21, name: "Furnace filter (16x25x1)", category: "household", checked: false, added_by: "Maintenance supplies", store_id: 7 }]);

    // Still on the list: going lower doesn't add it twice.
    const third = await recordSupplyCount(family, { id: 1, propertyId: 1 }, 0, tx);
    assert.equal(third?.shoppingList?.added, false);
    assert.equal(third?.supply.status, "out");
    assert.equal(Number((await tx.execute(sql.raw(`SELECT count(*) AS n FROM grocery_items`))).rows[0].n), 1);

    // Bought (checked off), restocked, used again down to low: it comes back unchecked.
    await tx.execute(sql.raw(`UPDATE grocery_items SET checked = true`));
    await updateSupply(family, filter.id, { quantity: 2 }, tx);
    const again = await recordSupplyCount(family, { id: 1, propertyId: 1 }, 1, tx);
    assert.equal(again?.shoppingList?.added, true);
    assert.deepEqual((await tx.execute(sql.raw(`SELECT checked FROM grocery_items`))).rows, [{ checked: false }]);

    // The cabin has no list: a cleaner using its last filter puts it on the
    // family's Groceries list at Home, never a new list at the cabin.
    await setTaskSupply(family, 3, cabinFilter.id, 1, tx);
    const cabin = await recordSupplyCount(cleaner, { id: 3, propertyId: 2 }, 0, tx);
    assert.equal(cabin?.supply.quantity, 0, "a cleaner who did the task can say how many are left");
    assert.equal(cabin?.shoppingList?.listName, "Groceries");
    assert.equal(Number((await tx.execute(sql.raw(`SELECT count(*) AS n FROM grocery_lists`))).rows[0].n), 2, "no new list");
    // A cleaner can't count a supply on a task they can't see.
    assert.equal(await recordSupplyCount(cleaner, { id: 2, propertyId: 1 }, 0, tx), null);

    // A household with no list at all gets one "Shopping List" at the place.
    await tx.execute(sql.raw(`INSERT INTO maintenance_tasks (id, title, property_id) VALUES (5, 'Their salt', 3)`));
    const theirSalt = await createSupply(stranger, { name: "Salt", quantity: 1, unit: "bags", lowPoint: 0, propertyId: 3 }, tx);
    await setTaskSupply(stranger, 5, theirSalt.id, 1, tx);
    const theirs = await recordSupplyCount(stranger, { id: 5, propertyId: 3 }, 0, tx);
    assert.equal(theirs?.shoppingList?.listName, "Shopping List");
    assert.deepEqual((await tx.execute(sql.raw(`SELECT property_id FROM grocery_lists WHERE name = 'Shopping List'`))).rows, [{ property_id: 3 }]);

    // A task with no supply: nothing happens.
    assert.equal(await recordSupplyCount(family, { id: 4, propertyId: 3 }, 1, tx), null);

    // Moving a supply to another place unlinks tasks at the old place.
    await updateSupply(family, salt.id, { propertyId: 2 }, tx);
    assert.ok(!(await loadSupplies(family, tx)).links.some(l => l.supplyId === String(salt.id)));

    // Suggestions: Home's salt task lost its link when the salt moved to the
    // cabin, so it's suggested again (a new supply: the cabin's salt can't be
    // used at Home). Linked tasks and non-supply tasks get nothing.
    assert.deepEqual((await loadSupplies(family, tx)).suggestions, [{ taskId: "2", name: "Water softener salt", unit: "bags", uses: 1, existingSupplyId: null }]);
    await updateSupply(family, salt.id, { propertyId: null }, tx);
    assert.equal((await loadSupplies(family, tx)).suggestions[0].existingSupplyId, String(salt.id), "a household-wide salt is offered");
    await setTaskSupply(family, 2, salt.id, 2, tx);
    assert.deepEqual((await loadSupplies(family, tx)).suggestions, []);
    await tx.execute(sql.raw(`INSERT INTO maintenance_tasks (id, title, property_id) VALUES (6, 'Replace smoke detector batteries', 1), (7, 'Mow the lawn', 1)`));
    assert.deepEqual((await loadSupplies(family, tx)).suggestions, [{ taskId: "6", name: "9V batteries", unit: "batteries", uses: 1, existingSupplyId: null }]);
    assert.deepEqual((await loadSupplies(cleaner, tx)).suggestions, [], "cleaners get no suggestions");
    await dismissSuggestion(family, 6, tx);
    assert.deepEqual((await loadSupplies(family, tx)).suggestions, []);

    // Dismissed once, for our own tasks only.
    await dismissSuggestion(family, 2, tx);
    await dismissSuggestion(family, 2, tx);
    assert.deepEqual((await loadSupplies(family, tx)).dismissedTaskIds.sort(), ["2", "6"]);
    await rejects(dismissSuggestion(family, 4, tx), 404, "another household's task");

    // The assistant's snapshot line.
    const forAi = await suppliesForAssistant(family, tx);
    const text = formatLiveSnapshot({ weekStart: "2026-12-14", meals: [], maintenance: [], chores: [], supplies: forAi }, new Date("2026-12-14T12:00:00Z"));
    assert.match(text, /Maintenance supplies on hand/);
    assert.match(text, /- Furnace filter \(16x25x1\): 1 filters \[Home\] — low/);
    assert.deepEqual((await suppliesForAssistant(stranger, tx)).map(s => s.name), ["Salt"], "another household's assistant sees only its own");

    // Deleting a supply drops its links; deleting a task drops its link.
    await deleteSupply(family, filter.id, tx);
    assert.ok(!(await loadSupplies(family, tx)).links.some(l => l.taskId === "1"));

    throw new Rollback();
  });
} catch (err) {
  if (!(err instanceof Rollback)) {
    await pool.end();
    throw err;
  }
}
await pool.end();
console.log("maintenance supplies tests passed");
