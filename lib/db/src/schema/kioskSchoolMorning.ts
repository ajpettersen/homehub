import { boolean, integer, pgTable, text, timestamp } from "drizzle-orm/pg-core";
import { householdsTable } from "./households";

// The wall screen's School morning view (migration 0109, Settings → Wall
// screen → School morning). No row: on, starting at the kids' first Hatch
// wake-up, else an hour before the morning departure.
export const kioskSchoolMorningSettingsTable = pgTable("kiosk_school_morning_settings", {
  householdId: integer("household_id").primaryKey().references(() => householdsTable.id, { onDelete: "cascade" }),
  enabled: boolean("enabled").notNull().default(true),
  // "HH:MM" on the screen's clock, used when there's no Hatch wake-up today; null: an hour before the bus.
  startTime: text("start_time"),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});
