import { boolean, integer, pgTable, timestamp } from "drizzle-orm/pg-core";
import { householdsTable } from "./households";

// Music choices for the wall screen and the desktop player. Its own table, like
// kiosk_voice_settings, so a deploy before migration 0050 runs breaks nothing.
export const kioskMusicSettingsTable = pgTable("kiosk_music_settings", {
  householdId: integer("household_id").primaryKey().references(() => householdsTable.id, { onDelete: "cascade" }),
  // Whether search results and playback may include songs Spotify marks explicit. Off (kid-safe) by default.
  allowExplicit: boolean("allow_explicit").notNull().default(false),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});
