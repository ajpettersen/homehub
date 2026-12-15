import { boolean, integer, pgTable, timestamp } from "drizzle-orm/pg-core";
import { householdsTable } from "./households";

// Dimming the wall tablet at night (migration 0118, Settings → Wall screen →
// Dim at night). No row: on, at 8%.
export const kioskNightDimSettingsTable = pgTable("kiosk_night_dim_settings", {
  householdId: integer("household_id").primaryKey().references(() => householdsTable.id, { onDelete: "cascade" }),
  enabled: boolean("enabled").notNull().default(true),
  level: integer("level").notNull().default(8),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});
