import { boolean, customType, integer, pgTable, text, timestamp } from "drizzle-orm/pg-core";
import { householdsTable } from "./households";

const bytea = customType<{ data: Buffer }>({
  dataType() {
    return "bytea";
  },
});

// Frame mode (migration 0091): on a schedule, the wall screen shows one photo
// in a white mat instead of the dashboard. Its own tables, so a deploy before
// the migration runs can't break any other wall-screen setting.
export const kioskFrameSettingsTable = pgTable("kiosk_frame_settings", {
  householdId: integer("household_id").primaryKey().references(() => householdsTable.id, { onDelete: "cascade" }),
  enabled: boolean("enabled").notNull().default(false),
  // Which days the frame starts on, Sunday = 1 (the same mask as reminders).
  // A span that crosses midnight belongs to the day it starts.
  days: integer("days").notNull().default(127),
  // "HH:MM" on the screen's own clock.
  frameFrom: text("frame_from").notNull().default("22:00"),
  frameUntil: text("frame_until").notNull().default("06:00"),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

// The framed photo. In the database, not the repo: the repo is public.
export const kioskFramePhotosTable = pgTable("kiosk_frame_photos", {
  householdId: integer("household_id").primaryKey().references(() => householdsTable.id, { onDelete: "cascade" }),
  mimeType: text("mime_type").notNull(),
  bytes: bytea("bytes").notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});
