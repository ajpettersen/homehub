import { boolean, date, index, integer, jsonb, pgTable, primaryKey, serial, text, timestamp } from "drizzle-orm/pg-core";
import { householdsTable } from "./households";

/**
 * A date with another departure time, or none ("time": null = no school).
 * `quick`: set by the app's one-tap "No school today" / "Late start" (api-server lib/departures.ts).
 */
export interface DepartureException { date: string; time: string | null; quick?: true }

/**
 * School-run departures the wall screen counts down to ("Bus in 12 min").
 * Times are the screen's wall-clock times. Migration 0092.
 */
export const kioskDeparturesTable = pgTable("kiosk_departures", {
  id: serial("id").primaryKey(),
  householdId: integer("household_id").notNull().references(() => householdsTable.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  time: text("time").notNull(), // "HH:MM", 24-hour
  /** Sunday = 1 … Saturday = 64, as in kiosk_reminders. */
  days: integer("days").notNull().default(0),
  exceptions: jsonb("exceptions").$type<DepartureException[]>().notNull().default([]),
  /** How long before it the wall screen flips to the full-screen countdown. */
  windowMinutes: integer("window_minutes").notNull().default(10),
  /** A chime and a spoken line when the countdown opens and at 5 minutes; on by default. */
  announce: boolean("announce").notNull().default(true),
  /** Family members it's for (family_members ids), shown in their colours. */
  memberIds: jsonb("member_ids").$type<number[]>().notNull().default([]),
  enabled: boolean("enabled").notNull().default(true),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, table => [index("kiosk_departures_household_idx").on(table.householdId)]);

/** Countdowns a parent adds ("Disney in 23 days"). Migration 0092. */
export const kioskCountdownsTable = pgTable("kiosk_countdowns", {
  id: serial("id").primaryKey(),
  householdId: integer("household_id").notNull().references(() => householdsTable.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  onDate: date("on_date", { mode: "string" }).notNull(),
  emoji: text("emoji"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, table => [index("kiosk_countdowns_household_idx").on(table.householdId)]);

/**
 * A parent's settings for a calendar event series: travel minutes ("Leave by
 * 3:40 for Hockey") and "count down to this". Keyed by the series key
 * (lib/calendarPeople.ts seriesKey: a hash of calendar link + series). Migration 0092.
 */
export const calendarSeriesSettingsTable = pgTable("calendar_series_settings", {
  householdId: integer("household_id").notNull().references(() => householdsTable.id, { onDelete: "cascade" }),
  seriesKey: text("series_key").notNull(),
  travelMinutes: integer("travel_minutes"),
  countDown: boolean("count_down").notNull().default(false),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, table => [primaryKey({ columns: [table.householdId, table.seriesKey] })]);

export type KioskDeparture = typeof kioskDeparturesTable.$inferSelect;
export type KioskCountdown = typeof kioskCountdownsTable.$inferSelect;
