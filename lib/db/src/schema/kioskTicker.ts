import { boolean, date, integer, jsonb, pgTable, text, timestamp } from "drizzle-orm/pg-core";
import { householdsTable } from "./households";

/** A sports team the ticker follows: ESPN's league slug and team id, plus its name for Settings. */
export interface TickerTeam { league: string; id: string; name: string }

// The wall screen's news ticker settings (migration 0110). Its own table so a
// deploy before the migration only falls back to the defaults.
export const kioskTickerSettingsTable = pgTable("kiosk_ticker_settings", {
  householdId: integer("household_id").primaryKey().references(() => householdsTable.id, { onDelete: "cascade" }),
  enabled: boolean("enabled").notNull().default(true),
  /** Kind → on/off; a missing kind is on. */
  kinds: jsonb("kinds").$type<Record<string, boolean>>().notNull().default({}),
  /** Null = the default teams (lib/tickerTeams.ts); [] = none. */
  teams: jsonb("teams").$type<TickerTeam[] | null>(),
  /** 0 = Sunday … 6 = Saturday. */
  trashWeekday: integer("trash_weekday"),
  /** "none", "weekly" or "biweekly". */
  recycling: text("recycling").notNull().default("none"),
  recyclingStart: date("recycling_start", { mode: "string" }),
  // verse_hours (migration 0118: how many hours the verse shows after the night clock, 1–12, null = 3) is
  // read and written with plain SQL in api-server lib/kioskTickerSettings.ts, not listed here: Drizzle names
  // every listed column in an insert, so listing it would break every save before 0118 is applied.
  /** Set by the server the first day of a snow season the forecast had snow. */
  firstSnowOn: date("first_snow_on", { mode: "string" }),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});
