import {
  db,
  GROCERY_CATEGORY_KEYS,
  groceryItemStoresTable,
  householdStoresTable,
  propertiesTable,
  type GroceryCategoryKey,
} from "@workspace/db";
import { and, eq, sql } from "drizzle-orm";
import { groceryItemKey } from "./groceryItemKey";
import { guessGroceryCategory } from "./groceryCategoryGuess";

/**
 * Which store each grocery item usually comes from, per household
 * (`grocery_item_stores`, migration 0082). Written when someone picks a store
 * for an item, read when an item is added without one. Before the migration
 * is applied every read finds nothing and every write is skipped.
 */
type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
type Executor = typeof db | Tx;

export interface RememberedStore {
  storeId: number;
  categoryKey: GroceryCategoryKey | null;
}

function missingTable(err: unknown): boolean {
  const e = err as { code?: string; cause?: { code?: string } };
  return e?.code === "42P01" || e?.cause?.code === "42P01";
}

function cleanCategory(value: unknown): GroceryCategoryKey | null {
  return typeof value === "string" && (GROCERY_CATEGORY_KEYS as readonly string[]).includes(value)
    ? value as GroceryCategoryKey
    : null;
}

/**
 * Runs inside its own transaction (a savepoint when `ex` is already one), so
 * a missing table before migration 0082 can't break the caller's transaction.
 */
async function guarded<T>(ex: Executor, fallback: T, run: (tx: Tx) => Promise<T>): Promise<T> {
  try {
    return await ex.transaction(run);
  } catch (err) {
    if (missingTable(err)) return fallback;
    throw err;
  }
}

/** The store this household usually buys `name` at, if it still exists. */
export async function rememberedStore(householdId: number, name: string, ex: Executor = db): Promise<RememberedStore | null> {
  const itemKey = groceryItemKey(name);
  if (!itemKey) return null;
  return guarded(ex, null, async tx => {
    const [row] = await tx.select({
      storeId: groceryItemStoresTable.storeId,
      categoryKey: groceryItemStoresTable.categoryKey,
    }).from(groceryItemStoresTable)
      // The join keeps a store from another household from ever being handed back.
      .innerJoin(householdStoresTable, and(
        eq(householdStoresTable.id, groceryItemStoresTable.storeId),
        eq(householdStoresTable.householdId, householdId),
      ))
      .where(and(
        eq(groceryItemStoresTable.householdId, householdId),
        eq(groceryItemStoresTable.itemKey, itemKey),
      )).limit(1);
    return row ? { storeId: row.storeId, categoryKey: cleanCategory(row.categoryKey) } : null;
  });
}

/**
 * Remember that `name` comes from this store. The caller has already checked
 * the store belongs to the household.
 */
export async function rememberStore(
  householdId: number,
  name: string,
  storeId: number,
  category?: unknown,
  ex: Executor = db,
): Promise<void> {
  const itemKey = groceryItemKey(name);
  if (!itemKey) return;
  const categoryKey = cleanCategory(category);
  await guarded(ex, undefined, async tx => {
    await tx.insert(groceryItemStoresTable)
      .values({ householdId, itemKey, storeId, categoryKey })
      .onConflictDoUpdate({
        target: [groceryItemStoresTable.householdId, groceryItemStoresTable.itemKey],
        set: {
          storeId,
          ...(categoryKey ? { categoryKey } : {}),
          timesUsed: sql`${groceryItemStoresTable.timesUsed} + 1`,
          updatedAt: new Date(),
        },
      });
  });
}

/** Forget where `name` comes from (someone filed it under no store). */
export async function forgetStore(householdId: number, name: string, ex: Executor = db): Promise<void> {
  const itemKey = groceryItemKey(name);
  if (!itemKey) return;
  await guarded(ex, undefined, async tx => {
    await tx.delete(groceryItemStoresTable).where(and(
      eq(groceryItemStoresTable.householdId, householdId),
      eq(groceryItemStoresTable.itemKey, itemKey),
    ));
  });
}

/** The household a property (and so its grocery lists) belongs to. */
export async function householdOfProperty(propertyId: number, ex: Executor = db): Promise<number | null> {
  const [property] = await ex.select({ householdId: propertiesTable.householdId })
    .from(propertiesTable).where(eq(propertiesTable.id, propertyId)).limit(1);
  return property?.householdId ?? null;
}

/** The household's main (starred) store, if it has one. */
async function mainStoreId(householdId: number, ex: Executor): Promise<number | null> {
  const [store] = await ex.select({ id: householdStoresTable.id }).from(householdStoresTable)
    .where(and(eq(householdStoresTable.householdId, householdId), eq(householdStoresTable.isDefault, true)))
    .limit(1);
  return store?.id ?? null;
}

/**
 * The store a new item goes under when nobody picked one: the remembered
 * store, else the list's own store, else the household's main store (what
 * the list has always shown such items under). Also the section for items
 * added without a category: the remembered one, else the built-in guess
 * (groceryCategoryGuess.ts), else null.
 */
export async function storeForNewItem(
  householdId: number | null,
  name: string,
  listStoreId: number | null,
  ex: Executor = db,
): Promise<{ storeId: number | null; categoryKey: GroceryCategoryKey | null; remembered: boolean }> {
  const memory = householdId === null ? null : await rememberedStore(householdId, name, ex);
  if (memory) return { storeId: memory.storeId, categoryKey: memory.categoryKey ?? guessGroceryCategory(name), remembered: true };
  const storeId = listStoreId ?? (householdId === null ? null : await mainStoreId(householdId, ex));
  return { storeId, categoryKey: guessGroceryCategory(name), remembered: false };
}
