import { db, groceryCatalogItemsTable, type GroceryCategoryKey } from "@workspace/db";
import { sql } from "drizzle-orm";
import { CATALOG_GROUPS } from "./groceryCatalogNames";

export const GROCERY_CATALOG_SEED = Object.entries(CATALOG_GROUPS).flatMap(([categoryKey, names]) =>
  names.split("|").map(name => ({
    name,
    normalizedName: name.toLocaleLowerCase(),
    categoryKey: categoryKey as GroceryCategoryKey,
    searchTerms: name.toLocaleLowerCase(),
  })),
);

let catalogSeedPromise: Promise<void> | undefined;

export function ensureGroceryCatalogSeeded(): Promise<void> {
  catalogSeedPromise ??= (async () => {
    const [{ count }] = await db
      .select({ count: sql<number>`count(*)::int` })
      .from(groceryCatalogItemsTable);
    if (count > 0) return;

    for (let index = 0; index < GROCERY_CATALOG_SEED.length; index += 100) {
      await db
        .insert(groceryCatalogItemsTable)
        .values(GROCERY_CATALOG_SEED.slice(index, index + 100))
        .onConflictDoNothing({ target: groceryCatalogItemsTable.normalizedName });
    }
  })().catch(error => {
    catalogSeedPromise = undefined;
    throw error;
  });
  return catalogSeedPromise;
}