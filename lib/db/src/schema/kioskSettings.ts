import { doublePrecision, integer, pgTable, text, timestamp } from "drizzle-orm/pg-core";
import { householdsTable } from "./households";

// Wall screen choices that aren't big blobs. `background` is a built-in
// preset name or "photo" for the household's own photo in kiosk_photos.
export const kioskSettingsTable = pgTable("kiosk_settings", {
  householdId: integer("household_id").primaryKey().references(() => householdsTable.id, { onDelete: "cascade" }),
  background: text("background").notNull().default("sky"),
  // The calendars' secret iCal links, as encrypted JSON [{label, url}]
  // (AES-GCM, key from SESSION_SECRET). Null = use KIOSK_CALENDAR_ICS_URLS.
  calendarsEncrypted: text("calendars_encrypted"),
  // Weather location, rounded to about a kilometre. Null = use KIOSK_LATITUDE/LONGITUDE.
  locationName: text("location_name"),
  latitude: doublePrecision("latitude"),
  longitude: doublePrecision("longitude"),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export type KioskSettings = typeof kioskSettingsTable.$inferSelect;
