import { integer, pgTable, real, smallint, text, timestamp } from "drizzle-orm/pg-core";
import { householdsTable } from "./households";

// The wall tablet's battery temperature and its heat alert (migration 0103).
// Only the latest reading and the alert's state, one row per household.
export const kioskTabletBatteryTable = pgTable("kiosk_tablet_battery", {
  householdId: integer("household_id").primaryKey().references(() => householdsTable.id, { onDelete: "cascade" }),
  // The warning temperature a parent picked, °F (104–122, default 113).
  warnF: integer("warn_f").notNull().default(113),
  temperatureF: real("temperature_f"),
  percent: smallint("percent"),
  // "charging", "full", "not_charging" or "on_battery".
  charging: text("charging"),
  reportedAt: timestamp("reported_at", { withTimezone: true }),
  hotSince: timestamp("hot_since", { withTimezone: true }),
  coolSince: timestamp("cool_since", { withTimezone: true }),
  alertStartedAt: timestamp("alert_started_at", { withTimezone: true }),
  alertPeakF: real("alert_peak_f"),
  alertClearedAt: timestamp("alert_cleared_at", { withTimezone: true }),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});
