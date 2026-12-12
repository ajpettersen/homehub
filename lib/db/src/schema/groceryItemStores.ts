import { integer, pgTable, primaryKey, text, timestamp } from "drizzle-orm/pg-core";
import { householdsTable } from "./households";
import { householdStoresTable, type GroceryCategoryKey } from "./householdStores";

// Which store an item usually comes from, per household (migration 0082).
// item_key is groceryItemKey(name) from the API server.
export const groceryItemStoresTable = pgTable("grocery_item_stores", {
  householdId: integer("household_id").notNull().references(() => householdsTable.id, { onDelete: "cascade" }),
  itemKey: text("item_key").notNull(),
  storeId: integer("store_id").notNull().references(() => householdStoresTable.id, { onDelete: "cascade" }),
  categoryKey: text("category_key").$type<GroceryCategoryKey>(),
  timesUsed: integer("times_used").notNull().default(1),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, table => [primaryKey({ columns: [table.householdId, table.itemKey] })]);

export type GroceryItemStore = typeof groceryItemStoresTable.$inferSelect;
