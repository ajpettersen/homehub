import { index, integer, pgTable, text, timestamp } from "drizzle-orm/pg-core";
import { householdsTable } from "./households";
import { kioskScreensTable } from "./kioskScreens";

// A gym screen's own settings (migration 0148): its unlock PIN (a scrypt hash
// only) and the Sonos rooms it plays music in, together. One row per screen;
// removing the screen in Settings deletes it. Its voice and style (0152) are
// read and written with plain SQL (api-server lib/gymVoice.ts), and the other
// reads name their columns, so a deploy before 0152 still reads the rest.
export const kioskGymSettingsTable = pgTable("kiosk_gym_settings", {
  screenId: text("screen_id").primaryKey().references(() => kioskScreensTable.id, { onDelete: "cascade" }),
  householdId: integer("household_id").notNull().references(() => householdsTable.id, { onDelete: "cascade" }),
  pinHash: text("pin_hash"),
  // Sonos player ids (1–8) and the names Sonos gave them, in the same order; both null with no music room.
  musicRoomIds: text("music_room_ids").array(),
  musicRoomNames: text("music_room_names").array(),
  // The gym's own voice and Homie's style (0152); null in either is "Same as the kitchen".
  speechVoice: text("speech_voice"),
  speechStyle: text("speech_style"),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, table => [index("kiosk_gym_settings_household_idx").on(table.householdId)]);
