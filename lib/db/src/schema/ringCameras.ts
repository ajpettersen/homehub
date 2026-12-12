import { boolean, integer, pgTable, primaryKey, text, timestamp } from "drizzle-orm/pg-core";
import { householdsTable } from "./households";

// The household's Ring doorbells and cameras, as far as live view needs
// them: a random key the browser uses (Ring's own id never leaves the
// server), what the family calls each one, and whether the wall screen may
// show it. Off until a household admin turns it on.
export const ringCamerasTable = pgTable("ring_cameras", {
  householdId: integer("household_id").notNull().references(() => householdsTable.id, { onDelete: "cascade" }),
  ringDeviceId: text("ring_device_id").notNull(),
  cameraKey: text("camera_key").notNull().unique(),
  /** Ring's own name for it, refreshed whenever the list is read. */
  name: text("name").notNull(),
  /** "doorbell" or "camera". */
  kind: text("kind").notNull(),
  /** What the family says ("sport court"); null = Ring's name. */
  spokenName: text("spoken_name"),
  onWallScreen: boolean("on_wall_screen").notNull().default(false),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, table => [primaryKey({ columns: [table.householdId, table.ringDeviceId] })]);

/** How many live views the wall screen may open in a day. No row = the default. */
export const ringWallSettingsTable = pgTable("ring_wall_settings", {
  householdId: integer("household_id").primaryKey().references(() => householdsTable.id, { onDelete: "cascade" }),
  dailyViews: integer("daily_views").notNull().default(40),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});
