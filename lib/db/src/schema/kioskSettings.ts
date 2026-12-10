import { integer, pgTable, text, timestamp } from "drizzle-orm/pg-core";
import { householdsTable } from "./households";

// Wall screen choices that aren't big blobs. `background` is a built-in
// preset name or "photo" for the household's own photo in kiosk_photos.
export const kioskSettingsTable = pgTable("kiosk_settings", {
  householdId: integer("household_id").primaryKey().references(() => householdsTable.id, { onDelete: "cascade" }),
  background: text("background").notNull().default("sky"),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export type KioskSettings = typeof kioskSettingsTable.$inferSelect;
