import { date, integer, pgTable, timestamp } from "drizzle-orm/pg-core";
import { householdsTable } from "./households";

// The school rotation day's fallback (migration 0129): "today is Day N" as a
// parent said it, moved forward by the server. Read by api-server
// lib/schoolRotation.ts. No row: no fallback.
export const kioskSchoolRotationTable = pgTable("kiosk_school_rotation", {
  householdId: integer("household_id").primaryKey().references(() => householdsTable.id, { onDelete: "cascade" }),
  anchorDate: date("anchor_date", { mode: "string" }).notNull(),
  anchorDay: integer("anchor_day").notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

// The wall screen's resting clock (migration 0129): minutes it stays awake
// after the last touch. No row: 15.
export const kioskIdleClockSettingsTable = pgTable("kiosk_idle_clock_settings", {
  householdId: integer("household_id").primaryKey().references(() => householdsTable.id, { onDelete: "cascade" }),
  awakeMinutes: integer("awake_minutes").notNull().default(15),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});
