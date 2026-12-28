import { date, index, integer, jsonb, pgTable, serial, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";
import { householdsTable } from "./households";

/**
 * One item a parent or the assistant sent in for a day's family news on the
 * wall screen (migration 0160; api-server lib/newsItems.ts). `itemId` is the
 * writer's own id for it. The source is for parents only.
 */
export const newsItemsTable = pgTable("news_items", {
  id: serial("id").primaryKey(),
  householdId: integer("household_id").notNull().references(() => householdsTable.id, { onDelete: "cascade" }),
  itemId: text("item_id").notNull(),
  /** The day it's read, "2027-01-11". */
  day: date("day", { mode: "string" }).notNull(),
  kind: text("kind").notNull(),
  /** One or two sentences. */
  text: jsonb("text").$type<string[]>().notNull(),
  /** Whose result it is: a child's first name. */
  kid: text("kid"),
  outcome: text("outcome"),
  sourceName: text("source_name"),
  sourceUrl: text("source_url"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, table => [
  uniqueIndex("news_items_household_item_idx").on(table.householdId, table.itemId),
  index("news_items_household_day_idx").on(table.householdId, table.day),
]);
