import { integer, pgTable, primaryKey, real, text, timestamp } from "drizzle-orm/pg-core";
import { householdsTable } from "./households";

/** Something still happening that came back to a parent's Home after they read it (migration 0153, lib/comeBackRules.ts). */
export const homeItemReturnsTable = pgTable("home_item_returns", {
  householdId: integer("household_id").notNull().references(() => householdsTable.id, { onDelete: "cascade" }),
  clerkId: text("clerk_id").notNull(),
  itemKey: text("item_key").notNull(),
  cameBackAt: timestamp("came_back_at", { withTimezone: true }).notNull(),
  readingF: real("reading_f"),
}, table => [primaryKey({ columns: [table.householdId, table.clerkId, table.itemKey] })]);
