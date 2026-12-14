import { integer, pgTable, primaryKey, text, timestamp } from "drizzle-orm/pg-core";
import { householdsTable } from "./households";

/** Settings suggestions a person has hidden (migration 0107, routes/settingsSuggestions.ts). */
export const settingsSuggestionDismissalsTable = pgTable("settings_suggestion_dismissals", {
  householdId: integer("household_id").notNull().references(() => householdsTable.id, { onDelete: "cascade" }),
  clerkId: text("clerk_id").notNull(),
  suggestion: text("suggestion").notNull(),
  dismissedAt: timestamp("dismissed_at", { withTimezone: true }).notNull().defaultNow(),
}, table => [primaryKey({ columns: [table.householdId, table.clerkId, table.suggestion] })]);
