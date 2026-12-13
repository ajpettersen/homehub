import { boolean, customType, integer, pgTable, text, timestamp } from "drizzle-orm/pg-core";
import { householdsTable } from "./households";

const bytea = customType<{ data: Buffer }>({
  dataType() {
    return "bytea";
  },
});

// The wall screen's picture frame (migration 0095): one photo in a warm mat,
// after a while untouched and/or during set hours. Its own table, so a deploy
// before the migration runs can't break any other wall-screen setting.
export const kioskFramesTable = pgTable("kiosk_frames", {
  householdId: integer("household_id").primaryKey().references(() => householdsTable.id, { onDelete: "cascade" }),
  // Minutes without a touch before the frame shows. 0 = never.
  idleMinutes: integer("idle_minutes").notNull().default(0),
  // The schedule: days the frame starts on (Sunday = 1, the reminders' mask),
  // "HH:MM" on the screen's own clock; a span past midnight belongs to the day it starts.
  scheduleOn: boolean("schedule_on").notNull().default(false),
  days: integer("days").notNull().default(127),
  frameFrom: text("frame_from").notNull().default("22:00"),
  frameUntil: text("frame_until").notNull().default("06:00"),
  // In the database, not the repo: the repo is public and this is a family photo.
  mimeType: text("mime_type"),
  photo: bytea("photo"),
  photoUpdatedAt: timestamp("photo_updated_at", { withTimezone: true }),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});
