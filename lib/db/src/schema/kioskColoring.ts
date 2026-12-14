import { boolean, customType, index, integer, pgTable, text, timestamp } from "drizzle-orm/pg-core";
import { householdsTable } from "./households";

const bytea = customType<{ data: Buffer }>({
  dataType() {
    return "bytea";
  },
});

// Coloring pages at the wall screen (migration 0103). Off until a household
// admin turns them on in Settings → Wall screen → Coloring pages.
export const kioskColoringSettingsTable = pgTable("kiosk_coloring_settings", {
  householdId: integer("household_id").primaryKey().references(() => householdsTable.id, { onDelete: "cascade" }),
  enabled: boolean("enabled").notNull().default(false),
  // Pages the screen may make in a day, 1–30.
  dailyLimit: integer("daily_limit").notNull().default(10),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

// The pages themselves, kept 24 hours for printing again (the last few per
// household), then deleted. Only the picture: never the words asked for.
export const kioskColoringPagesTable = pgTable("kiosk_coloring_pages", {
  id: text("id").primaryKey(),
  householdId: integer("household_id").notNull().references(() => householdsTable.id, { onDelete: "cascade" }),
  png: bytea("png").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, table => [index("kiosk_coloring_pages_household_created_idx").on(table.householdId, table.createdAt)]);
