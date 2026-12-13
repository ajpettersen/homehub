import { customType, integer, pgTable, text, timestamp } from "drizzle-orm/pg-core";
import { householdsTable } from "./households";

const bytea = customType<{ data: Buffer }>({
  dataType() {
    return "bytea";
  },
});

// The wall screen's picture frame: after no one has touched it for a while,
// it fades to one photo inside a white mat, like an art-mode TV. Its own
// table (with its own photo, separate from the background in kiosk_photos)
// so a deploy before migration 0091 runs can't break anything else.
export const kioskFrameSettingsTable = pgTable("kiosk_frame_settings", {
  householdId: integer("household_id").primaryKey().references(() => householdsTable.id, { onDelete: "cascade" }),
  // Minutes without a touch before the frame shows. 0 = off.
  idleMinutes: integer("idle_minutes").notNull().default(0),
  // Kept in the database, not the repo: the repo is public and this is a family photo.
  mimeType: text("mime_type"),
  photo: bytea("photo"),
  photoUpdatedAt: timestamp("photo_updated_at", { withTimezone: true }),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});
