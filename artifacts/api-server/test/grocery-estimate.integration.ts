// The shopping list's cost estimate: the sums on their own, then the whole
// thing against a real Postgres (a throwaway schema built by migration 0083
// inside a transaction that is rolled back) with a made-up model.
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { sql } from "drizzle-orm";
import { db, pool } from "@workspace/db";
import {
  cleanAiRange,
  combineEstimate,
  estimateHash,
  pickKnownPrice,
  planEstimate,
  quantityCount,
  stateFromAddress,
} from "../src/lib/groceryEstimateMath";
import {
  GroceryEstimateNeedsMigration,
  readEstimate,
  refreshEstimate,
  savePrice,
  type AskForRanges,
} from "../src/lib/groceryEstimate";
import { SlidingWindowLimiter, type LimitRule } from "../src/lib/voiceLimits";

class Rollback extends Error {}

// How many of something an amount means. Weights and sizes are one line.
assert.equal(quantityCount(null), 1);
assert.equal(quantityCount(""), 1);
assert.equal(quantityCount("2"), 2);
assert.equal(quantityCount("2 bags"), 2);
assert.equal(quantityCount("x3"), 3);
assert.equal(quantityCount("3 x"), 3);
assert.equal(quantityCount("1 dozen"), 1);
assert.equal(quantityCount("2 lbs"), 1);
assert.equal(quantityCount("12 oz"), 1);
assert.equal(quantityCount("1/2 gallon"), 1);
assert.equal(quantityCount("99 cans"), 1);
assert.equal(quantityCount("a few"), 1);

// The newest price at the item's own store wins, else the newest anywhere.
const prices = [
  { itemKey: "taki", storeId: 2, priceCents: 399 },
  { itemKey: "taki", storeId: 1, priceCents: 349 },
  { itemKey: "taki", storeId: 1, priceCents: 299 },
  { itemKey: "milk", storeId: null, priceCents: 420 },
];
assert.equal(pickKnownPrice(prices, "taki", 1), 349);
assert.equal(pickKnownPrice(prices, "taki", 3), 399);
assert.equal(pickKnownPrice(prices, "taki", null), 399);
assert.equal(pickKnownPrice(prices, "milk", 1), 420);
assert.equal(pickKnownPrice(prices, "bread", 1), null);

// A model's line: whole cents, low ≤ high, not absurd.
assert.deepEqual(cleanAiRange({ lowCents: 300, highCents: 450 }), { lowCents: 300, highCents: 450 });
assert.equal(cleanAiRange({ lowCents: 450, highCents: 300 }), null);
assert.equal(cleanAiRange({ lowCents: 0, highCents: 300 }), null);
assert.equal(cleanAiRange({ lowCents: 3.5, highCents: 4 }), null);
assert.equal(cleanAiRange({ lowCents: 100, highCents: 900 }), null);
assert.equal(cleanAiRange({ lowCents: 20_000, highCents: 40_000 }), null);
assert.equal(cleanAiRange({ lowCents: "300", highCents: 450 }), null);
assert.equal(cleanAiRange(null), null);

const items = [
  { name: "Takis", quantity: "2 bags", storeId: 1 },
  { name: "Bananas", quantity: "1 bunch", storeId: 1 },
  { name: "Paper towels", quantity: null, storeId: 2 },
  { name: "asdfgh", quantity: null, storeId: null },
];
const plan = planEstimate(items, prices);
// 2 bags at $3.49, give or take 10%.
assert.deepEqual(plan.known, [{ index: 0, lowCents: 628, highCents: 768 }]);
assert.deepEqual(plan.unknown, [1, 2, 3]);
const combined = combineEstimate(items, plan.known, new Map([[1, { lowCents: 150, highCents: 250 }], [2, { lowCents: 900, highCents: 1400 }]]));
assert.equal(combined.lowCents, 628 + 150 + 900);
assert.equal(combined.highCents, 768 + 250 + 1400);
assert.equal(combined.knownCount, 1);
assert.equal(combined.guessedCount, 2);
assert.deepEqual(combined.notIncluded, ["asdfgh"]);
assert.deepEqual(combined.stores.find(store => store.storeId === 1), { storeId: 1, lowCents: 778, highCents: 1018, itemCount: 2 });
// Nothing priced: zero, with everything listed as not included.
assert.deepEqual(combineEstimate(items, [], new Map()).notIncluded.length, 4);

// The hash ignores order and changes with an item, an amount, a store or a price used.
const hash = estimateHash(items, prices);
assert.equal(estimateHash([...items].reverse(), prices), hash);
assert.notEqual(estimateHash(items.slice(1), prices), hash);
assert.notEqual(estimateHash([{ ...items[0], quantity: "3 bags" }, ...items.slice(1)], prices), hash);
assert.notEqual(estimateHash([{ ...items[0], storeId: 2 }, ...items.slice(1)], prices), hash);
assert.notEqual(estimateHash(items, [{ itemKey: "taki", storeId: 1, priceCents: 379 }, ...prices]), hash);
assert.equal(estimateHash(items, [...prices, { itemKey: "unrelated", storeId: 1, priceCents: 100 }]), hash);

// Only the state leaves the address.
assert.equal(stateFromAddress("123 Main St, Edina, MN 55424"), "MN");
assert.equal(stateFromAddress("9 Lake Rd, Hayward, WI 54843-1234"), "WI");
assert.equal(stateFromAddress("123 Main St"), null);
assert.equal(stateFromAddress(null), null);

const schemaName = `grocery_estimate_test_${crypto.randomUUID().replaceAll("-", "")}`;
const migration = await readFile(path.resolve(process.cwd(), "../../lib/db/migrations/0083_grocery_prices_and_estimates.sql"), "utf8");
const limits = (perDay: number): LimitRule[] => [{ limiter: new SlidingWindowLimiter(perDay, 86_400_000), perHousehold: true }];

try {
  await db.transaction(async tx => {
    await tx.execute(sql.raw(`CREATE SCHEMA "${schemaName}"; SET LOCAL search_path TO "${schemaName}";`));
    await tx.execute(sql.raw(`
      CREATE TABLE households (id serial PRIMARY KEY);
      CREATE TABLE properties (id serial PRIMARY KEY, household_id integer, name text NOT NULL DEFAULT 'Home',
        type text NOT NULL DEFAULT 'house', icon text NOT NULL DEFAULT 'home', address text, created_at timestamptz NOT NULL DEFAULT now());
      CREATE TABLE household_stores (
        id serial PRIMARY KEY, household_id integer NOT NULL REFERENCES households(id) ON DELETE CASCADE,
        name text NOT NULL, address text, notes text, is_default boolean NOT NULL DEFAULT false,
        created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE TABLE grocery_lists (id serial PRIMARY KEY, name text NOT NULL, property_id integer NOT NULL, store_id integer, created_at timestamptz NOT NULL DEFAULT now());
      CREATE TABLE grocery_items (
        id serial PRIMARY KEY, list_id integer NOT NULL REFERENCES grocery_lists(id) ON DELETE CASCADE, name text NOT NULL,
        quantity text, category text, checked boolean NOT NULL DEFAULT false, added_by text,
        store_id integer, created_at timestamptz NOT NULL DEFAULT now()
      );
      INSERT INTO households (id) VALUES (1), (2);
      INSERT INTO properties (id, household_id, address) VALUES (1, 1, '123 Main St, Edina, MN 55424'), (2, 2, NULL);
      INSERT INTO household_stores (id, household_id, name) VALUES (1, 1, 'Trader Joe''s'), (2, 1, 'Target'), (3, 2, 'Their store');
      INSERT INTO grocery_lists (id, name, property_id) VALUES (1, 'Groceries', 1), (2, 'Theirs', 2);
      INSERT INTO grocery_items (list_id, name, quantity, store_id, checked) VALUES
        (1, 'Takis', '2 bags', 1, false),
        (1, 'Bananas', '1 bunch', 1, false),
        (1, 'Paper towels', NULL, 2, false),
        (1, 'asdfgh', NULL, NULL, false),
        (1, 'Already bought', NULL, 1, true),
        (2, 'Their milk', NULL, 3, false);
    `));

    // Before the migration: a clear "not yet", and the transaction still works.
    await assert.rejects(readEstimate(1, [1], tx), GroceryEstimateNeedsMigration);
    await tx.execute(sql.raw(migration));
    await tx.execute(sql.raw(migration));

    // Someone else's list is simply not found.
    assert.equal(await readEstimate(2, [1], tx), null);
    assert.deepEqual(await refreshEstimate(2, [1], async () => [], limits(5), tx), { kind: "missing" });
    assert.deepEqual(await readEstimate(1, [1], tx), { status: "none", estimate: null, createdAt: null, itemCount: 4 });

    // A typed price for Takis at Trader Joe's; junk is refused.
    assert.equal(await savePrice({ householdId: 1, name: "Takis", storeId: 1, priceCents: 349, source: "typed", createdBy: "parent" }, tx), true);
    assert.equal(await savePrice({ householdId: 1, name: "!!!", storeId: 1, priceCents: 349, source: "typed", createdBy: "parent" }, tx), false);
    assert.equal(await savePrice({ householdId: 1, name: "Takis", storeId: 1, priceCents: 0, source: "typed", createdBy: "parent" }, tx), false);

    let calls = 0;
    let lastAsk: Parameters<AskForRanges> | null = null;
    const model: AskForRanges = async (lines, region) => {
      calls += 1;
      lastAsk = [lines, region];
      return [
        { index: 1, canPrice: true, lowCents: 150, highCents: 250 },
        { index: 2, canPrice: true, lowCents: 900, highCents: 1400 },
        { index: 3, canPrice: false, lowCents: 0, highCents: 0 },
        // Things the model must not be able to do: price a line it wasn't asked
        // about (Takis has a real price), answer twice, or return nonsense.
        { index: 0, canPrice: true, lowCents: 1, highCents: 2 },
        { index: 1, canPrice: true, lowCents: 9000, highCents: 9900 },
        { index: 99, canPrice: true, lowCents: 100, highCents: 200 },
        "junk",
      ];
    };
    const rules = limits(2);
    const first = await refreshEstimate(1, [1], model, rules, tx);
    assert.equal(first.kind, "ok");
    assert.equal(calls, 1);
    // Only lines without a known price were sent, with the store's name and the state: never the checked item, never the address.
    assert.deepEqual(lastAsk![0], [
      { index: 1, name: "Bananas", amount: "1 bunch", store: "Trader Joe's" },
      { index: 2, name: "Paper towels", amount: null, store: "Target" },
      { index: 3, name: "asdfgh", amount: null, store: null },
    ]);
    assert.equal(lastAsk![1], "MN");
    const view = first.kind === "ok" ? first.view : null;
    assert.equal(view?.status, "fresh");
    assert.equal(view?.estimate?.lowCents, 628 + 150 + 900);
    assert.equal(view?.estimate?.highCents, 768 + 250 + 1400);
    assert.equal(view?.estimate?.knownCount, 1);
    assert.equal(view?.estimate?.guessedCount, 2);
    assert.deepEqual(view?.estimate?.notIncluded, ["asdfgh"]);
    assert.deepEqual(view?.estimate?.stores.map(store => store.storeName), ["Target", "Trader Joe's"]);

    // Opening the list again, or pressing refresh with nothing changed, is free.
    assert.equal((await readEstimate(1, [1], tx))?.status, "fresh");
    assert.equal((await refreshEstimate(1, [1], model, rules, tx)).kind, "ok");
    assert.equal(calls, 1);

    // The list changed: stale until refreshed, which is one more call.
    await tx.execute(sql`INSERT INTO grocery_items (list_id, name, store_id) VALUES (1, 'Eggs', 2)`);
    const stale = await readEstimate(1, [1], tx);
    assert.equal(stale?.status, "stale");
    assert.equal(stale?.estimate?.lowCents, 628 + 150 + 900);
    assert.equal((await refreshEstimate(1, [1], model, rules, tx)).kind, "ok");
    assert.equal(calls, 2);

    // Over the day's limit: no call, the old estimate comes back marked stale.
    await tx.execute(sql`INSERT INTO grocery_items (list_id, name, store_id) VALUES (1, 'Butter', 2)`);
    const limited = await refreshEstimate(1, [1], model, rules, tx);
    assert.equal(limited.kind, "limited");
    assert.equal(limited.kind === "limited" && limited.view.status, "stale");
    assert.equal(calls, 2);

    // A model that fails saves nothing and the transaction carries on.
    await assert.rejects(refreshEstimate(1, [1], async () => { throw new Error("down"); }, limits(5), tx));
    assert.equal((await readEstimate(1, [1], tx))?.status, "stale");

    // Every line has a known price: no call at all, even with no allowance left.
    await tx.execute(sql`DELETE FROM grocery_items WHERE list_id = 1 AND name <> 'Takis'`);
    const free = await refreshEstimate(1, [1], async () => { throw new Error("must not be called"); }, limits(0), tx);
    assert.equal(free.kind, "ok");
    assert.equal(free.kind === "ok" && free.view.estimate?.guessedCount, 0);
    assert.equal(free.kind === "ok" && free.view.estimate?.lowCents, 628);

    throw new Rollback();
  });
} catch (err) {
  if (!(err instanceof Rollback)) throw err;
} finally {
  await pool.end();
}

console.log("grocery estimate: ok");
