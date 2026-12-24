import { boolean, integer, pgTable, text, timestamp } from "drizzle-orm/pg-core";
import { householdsTable } from "./households";

// Wall screen voice choices. Its own table, not columns on kiosk_settings,
// so a deploy before migration 0048 runs can't break saving the background
// or calendars (Drizzle names every column in an insert).
export const kioskVoiceSettingsTable = pgTable("kiosk_voice_settings", {
  householdId: integer("household_id").primaryKey().references(() => householdsTable.id, { onDelete: "cascade" }),
  // Whether voice answers general questions ("how do you spell necessary") with AI.
  generalQuestions: boolean("general_questions").notNull().default(true),
  // The voice the screen speaks in (lib/voiceSpeech.ts SPEECH_VOICES); null means the default. Migration 0054.
  speechVoice: text("speech_voice"),
  // Homie's style (api-server lib/voiceSpeech.ts SPEECH_STYLES): null means calm. Migration 0149.
  // Read and written with plain SQL (lib/kioskVoiceSettings.ts), so a deploy before 0149 still reads.
  speechStyle: text("speech_style"),
  // Whether voice may look things up online (lib/voiceWebLookup.ts). Migration 0100.
  webLookups: boolean("web_lookups").notNull().default(true),
  // Whether voice may say when rental guests arrive (cabin_stays). Migration 0117.
  guestArrivals: boolean("guest_arrivals").notNull().default(true),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});
