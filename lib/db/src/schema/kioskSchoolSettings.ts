import { integer, jsonb, pgTable, text, timestamp } from "drizzle-orm/pg-core";
import { householdsTable } from "./households";

/** One school on the wall screen: a name ("Brody") and one of its public Nutrislice menu links (its breakfast is what's read). */
export interface KioskSchoolMenu { label: string; url: string }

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
  // The schools' Nutrislice links (lib/schoolMenus.ts). Named for school lunch,
  // which the wall screen no longer shows (2026-12-17); kept as is so stored
  // links still work: each stands for its school, and only its breakfast is read.
  lunchMenus: jsonb("lunch_menus").$type<KioskSchoolMenu[]>().notNull().default([]),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});
