import { boolean, integer, pgTable, text, timestamp } from "drizzle-orm/pg-core";
import { householdsTable } from "./households";

// The wall screen's School morning view (migration 0109, Settings → Wall
// screen → School morning). No row: on, starting an hour before the morning
// departure, or at the kids' first Hatch wake-up if that's earlier.
export const kioskSchoolMorningSettingsTable = pgTable("kiosk_school_morning_settings", {
  householdId: integer("household_id").primaryKey().references(() => householdsTable.id, { onDelete: "cascade" }),
  enabled: boolean("enabled").notNull().default(true),
  // The older clock-time start ("HH:MM" on the screen's clock), used only while start_lead_min is null.
  startTime: text("start_time"),
  // Minutes before the first morning departure (15–180, migration 0115); null: start_time, else 60.
  startLeadMin: integer("start_lead_min"),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});
