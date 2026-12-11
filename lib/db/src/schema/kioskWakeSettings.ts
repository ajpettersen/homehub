import { boolean, integer, pgTable, smallint, text, timestamp } from "drizzle-orm/pg-core";
import { householdsTable } from "./households";

// The wall screen's wake word (migration 0060). Its own table, so nothing
// else breaks before the migration is applied.
export const kioskWakeSettingsTable = pgTable("kiosk_wake_settings", {
  householdId: integer("household_id").primaryKey().references(() => householdsTable.id, { onDelete: "cascade" }),
  enabled: boolean("enabled").notNull().default(false),
  // What people say to wake the screen ("Hey Homie"); listened for on the tablet only.
  wakeName: text("wake_name"),
  // 1 (fewest false wakes) to 10 (wakes most easily).
  sensitivity: smallint("sensitivity").notNull().default(5),
  // Optional nightly pause, as the screen's wall-clock "HH:MM".
  quietStart: text("quiet_start"),
  quietEnd: text("quiet_end"),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});
