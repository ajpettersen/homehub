import { integer, pgTable, text, timestamp } from "drizzle-orm/pg-core";
import { householdsTable } from "./households";

// When the wall screen is light or dark. Its own table, not columns on
// kiosk_settings, so a deploy before migration 0067 runs can't break saving
// the background or calendars (Drizzle names every column in an insert).
export const kioskDisplaySettingsTable = pgTable("kiosk_display_settings", {
  householdId: integer("household_id").primaryKey().references(() => householdsTable.id, { onDelete: "cascade" }),
  // "auto" (dark from sunset to sunrise), "light", "dark" or "custom".
  themeMode: text("theme_mode").notNull().default("auto"),
  // "HH:MM" on the screen's clock, for "custom": dark from darkFrom until darkUntil.
  darkFrom: text("dark_from"),
  darkUntil: text("dark_until"),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});
