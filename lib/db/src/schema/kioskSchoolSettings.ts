import { boolean, integer, jsonb, pgTable, text, timestamp } from "drizzle-orm/pg-core";
import { householdsTable } from "./households";

/** One school lunch menu on the wall screen: a name ("Brody") and its public Nutrislice menu link. */
export interface KioskLunchMenu { label: string; url: string }

// School things on the wall screen (migration 0066). Its own table, like the
// voice settings, so a deploy before the migration can't break kiosk_settings.
export const kioskSchoolSettingsTable = pgTable("kiosk_school_settings", {
  householdId: integer("household_id").primaryKey().references(() => householdsTable.id, { onDelete: "cascade" }),
  // "Brody's recess"; with recess_time, shown with the weather at that hour.
  recessLabel: text("recess_label"),
  // "HH:MM", the screen's wall-clock time.
  recessTime: text("recess_time"),
  // An optional second recess (migration 0098), same form.
  recess2Label: text("recess2_label"),
  recess2Time: text("recess2_time"),
  // A parent turned recess off: no 11:30 default (migration 0098).
  recessOff: boolean("recess_off").notNull().default(false),
  lunchMenus: jsonb("lunch_menus").$type<KioskLunchMenu[]>().notNull().default([]),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});
