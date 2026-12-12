import { integer, pgTable, text, timestamp } from "drizzle-orm/pg-core";
import { householdsTable } from "./households";

// The household's colour theme (Settings → Look & feel), for the app and the
// wall screen. Its own table so a deploy before migration 0073 can't break
// anything else; a missing row means the default theme.
export const householdThemesTable = pgTable("household_themes", {
  householdId: integer("household_id").primaryKey().references(() => householdsTable.id, { onDelete: "cascade" }),
  // An id from api-server lib/householdTheme.ts THEME_IDS.
  theme: text("theme").notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});
