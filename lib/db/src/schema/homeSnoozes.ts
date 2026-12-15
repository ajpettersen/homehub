import { integer, pgTable, primaryKey, text, timestamp } from "drizzle-orm/pg-core";
import { householdsTable } from "./households";

/** Home "Needs a look" items a person hid until the end of their day (migration 0123, routes/homeSnoozes.ts). */
export const homeItemSnoozesTable = pgTable("home_item_snoozes", {
  householdId: integer("household_id").notNull().references(() => householdsTable.id, { onDelete: "cascade" }),
  clerkId: text("clerk_id").notNull(),
  itemKey: text("item_key").notNull(),
  hiddenUntil: timestamp("hidden_until", { withTimezone: true }).notNull(),
}, table => [primaryKey({ columns: [table.householdId, table.clerkId, table.itemKey] })]);
