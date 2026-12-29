import { index, integer, jsonb, pgTable, serial, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";
import { householdsTable } from "./households";

/** One line of a pregame show: the host's ("host"), the co-host's ("cohost") or the made-up rookie player's ("rookie"). */
export interface GameShowLine { role: "host" | "cohost" | "rookie"; text: string }

/**
 * A pregame show for one game of one of the household's Sports teams (migration
 * 0159; api-server lib/gameShows.ts). `showId` is the writer's own id for it.
 *
 * Migration 0163's `show_at` is left out here on purpose: a column in this list
 * is in every query, and would break them all until it's applied.
 * lib/gameShows.ts reads and writes it by itself.
 */
export const gameShowsTable = pgTable("game_shows", {
  id: serial("id").primaryKey(),
  householdId: integer("household_id").notNull().references(() => householdsTable.id, { onDelete: "cascade" }),
  showId: text("show_id").notNull(),
  /** The team's short name ("Vikings"). */
  team: text("team").notNull(),
  sport: text("sport").notNull(),
  startsAt: timestamp("starts_at", { withTimezone: true }).notNull(),
  lines: jsonb("lines").$type<GameShowLine[]>().notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, table => [
  uniqueIndex("game_shows_household_show_idx").on(table.householdId, table.showId),
  index("game_shows_household_start_idx").on(table.householdId, table.startsAt),
]);
