import { index, integer, pgTable, text, timestamp } from "drizzle-orm/pg-core";
import { householdsTable } from "./households";

// Paired screens and their role (migration 0106). The id is random and sits in
// the screen's signed pairing cookie; the role is only ever read from here.
export const kioskScreensTable = pgTable("kiosk_screens", {
  id: text("id").primaryKey(),
  householdId: integer("household_id").notNull().references(() => householdsTable.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  // "home" (the kitchen wall screen) or "workout" (the gym screen).
  role: text("role").notNull().default("home"),
  // Workout screens: the parents whose workouts it shows.
  memberIds: integer("member_ids").array().notNull().default([]),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  lastSeenAt: timestamp("last_seen_at", { withTimezone: true }),
  removedAt: timestamp("removed_at", { withTimezone: true }),
}, table => [index("kiosk_screens_household_idx").on(table.householdId)]);
