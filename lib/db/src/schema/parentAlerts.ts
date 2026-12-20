import { boolean, integer, pgTable, primaryKey, text, timestamp } from "drizzle-orm/pg-core";
import { familyMembersTable } from "./familyMembers";
import { householdsTable } from "./households";

/** A parent's own phone alerts: a switch per kind and quiet hours (migration 0121). No row = defaults. */
export const parentAlertSettingsTable = pgTable("parent_alert_settings", {
  householdId: integer("household_id").notNull().references(() => householdsTable.id, { onDelete: "cascade" }),
  memberId: integer("member_id").notNull().references(() => familyMembersTable.id, { onDelete: "cascade" }),
  connections: boolean("connections").notNull().default(true),
  tabletHeat: boolean("tablet_heat").notNull().default(true),
  thermostats: boolean("thermostats").notNull().default(true),
  doorbell: boolean("doorbell").notNull().default(false),
  kidsAsks: boolean("kids_asks").notNull().default(false),
  /** Get-ready ideas from the calendar (migration 0130; on by default). */
  calendarIdeas: boolean("calendar_ideas").notNull().default(true),
  /** A home is due for its photo check-up (migration 0136; on by default). */
  homeChecks: boolean("home_checks").notNull().default(true),
  /** A Ring camera's battery is low (migration 0138; on by default). */
  ringBattery: boolean("ring_battery").notNull().default(true),
  /** The AI features' estimated cost passed the owner's line (migration 0140; on by default, household admins only). */
  aiUsage: boolean("ai_usage").notNull().default(true),
  quietHours: boolean("quiet_hours").notNull().default(true),
  quietStart: text("quiet_start").notNull().default("22:00"),
  quietEnd: text("quiet_end").notNull().default("06:30"),
  timezone: text("timezone"),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, table => [primaryKey({ columns: [table.householdId, table.memberId] })]);
