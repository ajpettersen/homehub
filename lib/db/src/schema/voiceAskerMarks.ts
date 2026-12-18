import { sql } from "drizzle-orm";
import { check, index, integer, pgTable, serial, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";
import { groceryRequestsTable } from "./groceryRequests";
import { householdsTable } from "./households";
import { kioskRemindersTable } from "./kioskReminders";

/**
 * How the wall screen knew who a voice grocery ask is from, or a voice
 * reminder is for (migration 0135): the name was said, guessed from a taught
 * voice, or answered when asked. A label for parents only; nothing reads it
 * to decide anything.
 */
export const voiceAskerMarksTable = pgTable("voice_asker_marks", {
  id: serial("id").primaryKey(),
  householdId: integer("household_id").notNull().references(() => householdsTable.id, { onDelete: "cascade" }),
  groceryRequestId: integer("grocery_request_id").references(() => groceryRequestsTable.id, { onDelete: "cascade" }),
  reminderId: integer("reminder_id").references(() => kioskRemindersTable.id, { onDelete: "cascade" }),
  source: text("source").notNull(), // said | voice | answer
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, table => [
  check("voice_asker_marks_source_check", sql`${table.source} IN ('said', 'voice', 'answer')`),
  check("voice_asker_marks_one_target", sql`(${table.groceryRequestId} IS NULL) <> (${table.reminderId} IS NULL)`),
  uniqueIndex("voice_asker_marks_grocery_idx").on(table.groceryRequestId),
  uniqueIndex("voice_asker_marks_reminder_idx").on(table.reminderId),
  index("voice_asker_marks_household_idx").on(table.householdId),
]);

export type VoiceAskerSource = "said" | "voice" | "answer";
