import { boolean, date, index, integer, pgTable, primaryKey, serial, text, timestamp } from "drizzle-orm/pg-core";
import { familyMembersTable } from "./familyMembers";
import { householdsTable } from "./households";
import { workoutsTable } from "./workouts";

/** Each time a planned workout moved to another day (migration 0114). */
export const workoutMovesTable = pgTable("workout_moves", {
  id: serial("id").primaryKey(),
  householdId: integer("household_id").notNull().references(() => householdsTable.id, { onDelete: "cascade" }),
  workoutId: integer("workout_id").notNull().references(() => workoutsTable.id, { onDelete: "cascade" }),
  fromDate: date("from_date", { mode: "string" }).notNull(),
  toDate: date("to_date", { mode: "string" }).notNull(),
  movedAt: timestamp("moved_at", { withTimezone: true }).notNull().defaultNow(),
}, table => [
  index("workout_moves_workout_idx").on(table.workoutId),
  index("workout_moves_household_from_idx").on(table.householdId, table.fromDate),
]);

/** An adult's own "mark your workout" reminder; off until turned on (migration 0114). */
export const workoutReminderSettingsTable = pgTable("workout_reminder_settings", {
  householdId: integer("household_id").notNull().references(() => householdsTable.id, { onDelete: "cascade" }),
  memberId: integer("member_id").notNull().references(() => familyMembersTable.id, { onDelete: "cascade" }),
  enabled: boolean("enabled").notNull().default(false),
  remindAt: text("remind_at").notNull().default("19:00"),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, table => [primaryKey({ columns: [table.householdId, table.memberId] })]);
