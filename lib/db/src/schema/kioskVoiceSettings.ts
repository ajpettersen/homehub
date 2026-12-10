import { boolean, integer, pgTable, timestamp } from "drizzle-orm/pg-core";
import { householdsTable } from "./households";

// Wall screen voice choices. Its own table, not columns on kiosk_settings,
// so a deploy before migration 0048 runs can't break saving the background
// or calendars (Drizzle names every column in an insert).
export const kioskVoiceSettingsTable = pgTable("kiosk_voice_settings", {
  householdId: integer("household_id").primaryKey().references(() => householdsTable.id, { onDelete: "cascade" }),
  // Whether voice answers general questions ("how do you spell necessary") with AI.
  generalQuestions: boolean("general_questions").notNull().default(true),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});
