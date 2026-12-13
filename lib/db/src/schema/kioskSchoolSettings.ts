import { integer, jsonb, pgTable, text, timestamp } from "drizzle-orm/pg-core";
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
  // Each kid's recess times (migration 0099): family member id → up to two "HH:MM".
  // A kid with no entry falls back to recess_time above; [] means none.
  kidRecesses: jsonb("kid_recesses").$type<Record<string, string[]>>().notNull().default({}),
  lunchMenus: jsonb("lunch_menus").$type<KioskLunchMenu[]>().notNull().default([]),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});
