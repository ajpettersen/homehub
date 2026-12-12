import { date, index, integer, jsonb, pgTable, serial, text, timestamp } from "drizzle-orm/pg-core";
import { groceryListsTable } from "./groceryLists";
import { householdsTable } from "./households";
import { householdStoresTable } from "./householdStores";

// Prices the family paid (from confirmed receipts or typed) and the last cost
// estimate per shopping list (migration 0083). Their own tables, so a deploy
// before the migration can't break the shopping list.
export const groceryPricesTable = pgTable("grocery_prices", {
  id: serial("id").primaryKey(),
  householdId: integer("household_id").notNull().references(() => householdsTable.id, { onDelete: "cascade" }),
  storeId: integer("store_id").references(() => householdStoresTable.id, { onDelete: "cascade" }),
  // groceryItemKey(name) from the API server.
  itemKey: text("item_key").notNull(),
  priceCents: integer("price_cents").notNull(),
  sizeText: text("size_text"),
  source: text("source").$type<"receipt" | "typed">().notNull(),
  boughtOn: date("bought_on").notNull().defaultNow(),
  createdBy: text("created_by"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, table => [
  index("grocery_prices_lookup_idx").on(table.householdId, table.itemKey, table.boughtOn, table.id),
]);

export const groceryEstimatesTable = pgTable("grocery_estimates", {
  listId: integer("list_id").primaryKey().references(() => groceryListsTable.id, { onDelete: "cascade" }),
  contentHash: text("content_hash").notNull(),
  result: jsonb("result").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export type GroceryPrice = typeof groceryPricesTable.$inferSelect;
