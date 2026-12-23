import { index, integer, pgTable, timestamp } from "drizzle-orm/pg-core";
import { choresTable } from "./chores";
import { householdsTable } from "./households";

/**
 * When a kid's grabbed "up for grabs" copy runs out (migration 0145,
 * api-server lib/choreGrabs.ts): one row per copy, 24 hours after it was
 * grabbed (a fresh 24 hours if a parent reopens it). A copy with no row
 * (grabbed before 0145) never runs out. Deleting the copy deletes the row.
 */
export const choreGrabDeadlinesTable = pgTable(
  "chore_grab_deadlines",
  {
    choreId: integer("chore_id").primaryKey().references(() => choresTable.id, { onDelete: "cascade" }),
    householdId: integer("household_id").notNull().references(() => householdsTable.id, { onDelete: "cascade" }),
    endsAt: timestamp("ends_at", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  table => [
    index("chore_grab_deadlines_ends_idx").on(table.endsAt),
    index("chore_grab_deadlines_household_idx").on(table.householdId, table.endsAt),
  ],
);

export type ChoreGrabDeadline = typeof choreGrabDeadlinesTable.$inferSelect;
