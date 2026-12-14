import { boolean, integer, pgTable, timestamp } from "drizzle-orm/pg-core";
import { householdsTable } from "./households";

// Falling snow and rain behind the wall screen's Home (migration 0111,
// Settings → Wall screen → Snow and rain). No row: on.
export const kioskWeatherEffectSettingsTable = pgTable("kiosk_weather_effect_settings", {
  householdId: integer("household_id").primaryKey().references(() => householdsTable.id, { onDelete: "cascade" }),
  enabled: boolean("enabled").notNull().default(true),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});
