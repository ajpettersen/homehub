import { date, integer, pgTable, primaryKey, timestamp } from "drizzle-orm/pg-core";
import { householdsTable } from "./households";

// A kid staying home from school on one household-local day (migration 0142,
// api-server lib/kidHomeToday.ts). Only today's row counts; the member foreign
// key (with household_id) deletes the row with the kid.
export const kidHomeTodayTable = pgTable("kid_home_today", {
  householdId: integer("household_id").notNull().references(() => householdsTable.id, { onDelete: "cascade" }),
  familyMemberId: integer("family_member_id").notNull(),
  onDate: date("on_date", { mode: "string" }).notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, table => [primaryKey({ columns: [table.householdId, table.familyMemberId, table.onDate] })]);

export type KidHomeToday = typeof kidHomeTodayTable.$inferSelect;
