// Which store each grocery item comes from: the name key, store names the
// assistant hears, and the memory itself against a real Postgres (a throwaway
// schema built by migration 0082 inside a transaction that is rolled back).
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { sql } from "drizzle-orm";
import { db, pool } from "@workspace/db";
import { groceryItemKey, matchStoreByName } from "../src/lib/groceryItemKey";
import { forgetStore, rememberStore, rememberedStore, storeForNewItem } from "../src/lib/groceryStoreMemory";

class Rollback extends Error {}

// One item however it's typed; different things stay different.
assert.equal(groceryItemKey("Takis"), "taki");
assert.equal(groceryItemKey("  takis! "), "taki");
assert.equal(groceryItemKey("Taki"), "taki");
assert.equal(groceryItemKey("Tomatoes"), "tomato");
assert.equal(groceryItemKey("Blueberries"), "blueberry");
assert.equal(groceryItemKey("Sandwiches"), "sandwich");
assert.equal(groceryItemKey("Glasses"), "glass");
assert.equal(groceryItemKey("Hummus"), "hummus");
assert.equal(groceryItemKey("Swiss cheese"), "swiss cheese");
assert.equal(groceryItemKey("Mac & cheese (2 boxes)"), "mac cheese 2 box");
assert.equal(groceryItemKey("2% Milk"), "2 milk");
assert.equal(groceryItemKey("!!!"), "");
assert.notEqual(groceryItemKey("Chips"), groceryItemKey("Takis"));
assert.notEqual(groceryItemKey("Whole milk"), groceryItemKey("Oat milk"));

const STORES = [{ id: 1, name: "Trader Joe's" }, { id: 2, name: "Target" }, { id: 3, name: "Costco" }, { id: 4, name: "Cub Foods" }];
assert.equal(matchStoreByName(STORES, "trader joes")?.id, 1);
assert.equal(matchStoreByName(STORES, "Trader Joe's")?.id, 1);
assert.equal(matchStoreByName(STORES, "the Target")?.id, 2);
assert.equal(matchStoreByName(STORES, "cub")?.id, 4);
assert.equal(matchStoreByName(STORES, "Costco Wholesale")?.id, 3);
assert.equal(matchStoreByName(STORES, "Walmart"), null);
assert.equal(matchStoreByName(STORES, ""), null);
// Two stores fit: don't guess.
assert.equal(matchStoreByName([{ id: 1, name: "Target Edina" }, { id: 2, name: "Target Ridgedale" }], "target"), null);
assert.equal(matchStoreByName([{ id: 1, name: "Target" }, { id: 2, name: "Super Target" }], "target")?.id, 1);

const NAMES = [
  "Takis", "TAKIS Fuego", "Tomatoes", "Blueberries", "Sandwiches", "Glasses", "Hummus", "Couscous",
  "Mac & cheese (2 boxes)", "2% Milk", "Jalapeños", "Orange chicken", "Dishes", "Potatoes", "Eggs",
  "String cheese", "Asparagus", "Cookies", "Bell peppers", "  Paper   towels ", "Swiss", "Peas",
];

const schemaName = `grocery_memory_test_${crypto.randomUUID().replaceAll("-", "")}`;
const migration = await readFile(path.resolve(process.cwd(), "../../lib/db/migrations/0082_grocery_store_memory_and_kitchen_setup.sql"), "utf8");

try {
  await db.transaction(async tx => {
    await tx.execute(sql.raw(`CREATE SCHEMA "${schemaName}"; SET LOCAL search_path TO "${schemaName}";`));
    await tx.execute(sql.raw(`
      CREATE TABLE households (id serial PRIMARY KEY);
      CREATE TABLE properties (id serial PRIMARY KEY, household_id integer);
      CREATE TABLE user_profiles (id serial PRIMARY KEY, clerk_id text UNIQUE NOT NULL);
      CREATE TABLE household_stores (
        id serial PRIMARY KEY, household_id integer NOT NULL REFERENCES households(id) ON DELETE CASCADE,
        name text NOT NULL, address text, notes text, is_default boolean NOT NULL DEFAULT false,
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
      INSERT INTO household_stores (id, household_id, name) VALUES (1, 1, 'Cub'), (2, 1, 'Trader Joe''s'), (3, 2, 'Their store');
      INSERT INTO grocery_lists (id, name, property_id, store_id) VALUES (1, 'Groceries', 1, 1), (2, 'Theirs', 2, 3), (3, 'No store', 1, NULL);
      -- Filed by hand under Trader Joe's (twice; the newer one wins), one left to the list's store.
      INSERT INTO grocery_items (list_id, name, category, store_id, created_at) VALUES
        (1, 'Takis', 'snacks', 1, now() - interval '2 days'),
        (1, 'takis!', 'snacks', 2, now() - interval '1 day'),
        (1, 'Bananas', 'produce', NULL, now()),
        (3, 'Ice', NULL, NULL, now()),
        -- Another household's store on this household's list is never learned.
        (1, 'Sneaky', NULL, 3, now()),
        (2, 'Takis', 'made-up', 3, now());
    `));
    for (const name of NAMES) {
      await tx.execute(sql`INSERT INTO grocery_items (list_id, name, store_id) VALUES (1, ${`key check ${name}`}, 2)`);
    }
    await tx.execute(sql.raw(migration));
    // Running it twice must be harmless.
    await tx.execute(sql.raw(migration));

    // The SQL seed and groceryItemKey() make the same key for every name.
    const seeded = await tx.execute(sql`SELECT item_key FROM grocery_item_stores WHERE household_id = 1`);
    const keys = new Set((seeded.rows as Array<{ item_key: string }>).map(row => row.item_key));
    for (const name of NAMES) assert.ok(keys.has(groceryItemKey(`key check ${name}`)), `SQL key differs for "${name}"`);

    // Seeded from hand-filed items only, newest choice first.
    assert.deepEqual(await rememberedStore(1, "Takis", tx), { storeId: 2, categoryKey: "snacks" });
    assert.equal(await rememberedStore(1, "Bananas", tx), null);
    assert.equal(await rememberedStore(1, "Sneaky", tx), null);
    // An unknown category isn't kept; households don't see each other's.
    assert.deepEqual(await rememberedStore(2, "takis", tx), { storeId: 3, categoryKey: null });

    // Items that meant "the list's store" now say so; a list with no store stays empty.
    const backfilled = await tx.execute(sql`SELECT name, store_id FROM grocery_items WHERE name IN ('Bananas', 'Ice') ORDER BY name`);
    assert.deepEqual(backfilled.rows, [{ name: "Bananas", store_id: 1 }, { name: "Ice", store_id: null }]);

    // Nothing remembered: the list's store and the built-in aisle guess. Remembered: that store and its section.
    assert.deepEqual(await storeForNewItem(1, "Bananas", 1, tx), { storeId: 1, categoryKey: "produce", remembered: false });
    assert.deepEqual(await storeForNewItem(1, "TAKIS", 1, tx), { storeId: 2, categoryKey: "snacks", remembered: true });
    assert.deepEqual(await storeForNewItem(null, "Takis", 1, tx), { storeId: 1, categoryKey: "snacks", remembered: false });
    // A list with no store of its own: the household's main store, once one is starred.
    assert.deepEqual(await storeForNewItem(1, "Ice", null, tx), { storeId: null, categoryKey: "other", remembered: false });
    await tx.execute(sql`UPDATE household_stores SET is_default = true WHERE id IN (2, 3)`);
    assert.deepEqual(await storeForNewItem(1, "Ice", null, tx), { storeId: 2, categoryKey: "other", remembered: false });
    assert.deepEqual(await storeForNewItem(1, "Ice", 1, tx), { storeId: 1, categoryKey: "other", remembered: false });

    // Moving an item teaches; a move without a section keeps the old one.
    await rememberStore(1, "Bananas", 2, "produce", tx);
    assert.deepEqual(await rememberedStore(1, "banana", tx), { storeId: 2, categoryKey: "produce" });
    await rememberStore(1, "bananas", 1, "not-a-section", tx);
    assert.deepEqual(await rememberedStore(1, "Bananas", tx), { storeId: 1, categoryKey: "produce" });
    const [{ times_used }] = (await tx.execute(sql`SELECT times_used FROM grocery_item_stores WHERE household_id = 1 AND item_key = 'banana'`)).rows as Array<{ times_used: number }>;
    assert.equal(times_used, 2);
    await rememberStore(1, "!!!", 1, null, tx);
    assert.equal(await rememberedStore(1, "!!!", tx), null);

    await forgetStore(1, "Bananas", tx);
    assert.equal(await rememberedStore(1, "Bananas", tx), null);

    // A memory pointing at another household's store is never handed back.
    await tx.execute(sql`INSERT INTO grocery_item_stores (household_id, item_key, store_id) VALUES (1, 'wrong', 3)`);
    assert.equal(await rememberedStore(1, "wrong", tx), null);

    // Deleting a store forgets what was bought there.
    await tx.execute(sql`DELETE FROM household_stores WHERE id = 2`);
    assert.equal(await rememberedStore(1, "Takis", tx), null);

    // Before the migration (no table): reads find nothing, writes are skipped,
    // and the surrounding transaction still works.
    await tx.execute(sql`DROP TABLE grocery_item_stores`);
    assert.equal(await rememberedStore(1, "Takis", tx), null);
    await rememberStore(1, "Takis", 1, "snacks", tx);
    await forgetStore(1, "Takis", tx);
    assert.deepEqual(await storeForNewItem(1, "Takis", 1, tx), { storeId: 1, categoryKey: "snacks", remembered: false });
    assert.equal((await tx.execute(sql`SELECT count(*)::int AS n FROM grocery_lists`)).rows[0]?.n, 3);

    throw new Rollback();
  });
} catch (err) {
  if (!(err instanceof Rollback)) throw err;
} finally {
  await pool.end();
}

console.log("grocery store memory: ok");
