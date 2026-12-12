import { boolean, integer, pgTable, primaryKey, real, serial, text, timestamp } from "drizzle-orm/pg-core";
import { householdsTable } from "./households";

// Settings → Thermostats: per thermostat, whether it is the wall screen's
// main one and its alert limits (°F). Migration 0087. `thermostat_key` is
// HomeHub's HMAC of the device id (api-server lib/thermostats.ts).
export const thermostatSettingsTable = pgTable("thermostat_settings", {
  householdId: integer("household_id").notNull().references(() => householdsTable.id, { onDelete: "cascade" }),
  thermostatKey: text("thermostat_key").notNull(),
  showOnWall: boolean("show_on_wall").notNull().default(false),
  alertsEnabled: boolean("alerts_enabled").notNull().default(true),
  lowLimitF: real("low_limit_f"),
  highLimitF: real("high_limit_f"),
  updatedBy: text("updated_by"),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, table => [primaryKey({ columns: [table.householdId, table.thermostatKey] })]);

// Alerts raised by the server's check (api-server lib/thermostatAlerts.ts).
// Active while clearedAt is null.
export const thermostatAlertsTable = pgTable("thermostat_alerts", {
  id: serial("id").primaryKey(),
  householdId: integer("household_id").notNull().references(() => householdsTable.id, { onDelete: "cascade" }),
  thermostatKey: text("thermostat_key").notNull(),
  kind: text("kind").$type<"low" | "high" | "offline">().notNull(),
  name: text("name").notNull(),
  place: text("place").notNull(),
  temperatureF: real("temperature_f"),
  limitF: real("limit_f"),
  startedAt: timestamp("started_at", { withTimezone: true }).notNull().defaultNow(),
  clearedAt: timestamp("cleared_at", { withTimezone: true }),
});
