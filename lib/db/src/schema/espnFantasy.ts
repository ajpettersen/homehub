import { sql } from "drizzle-orm";
import { boolean, check, foreignKey, index, integer, pgTable, serial, text, timestamp, unique } from "drizzle-orm/pg-core";
import { familyMembersTable } from "./familyMembers";
import { householdsTable } from "./households";

/**
 * The household's ESPN account (migration 0052): its espn_s2 + SWID cookies,
 * encrypted with ESPN_LOGIN_PURPOSE (api-server/src/lib/hatchCrypto.ts). They
 * are a full ESPN login, so they are never returned to a browser or logged.
 * Every league uses it. needsReconnect is set when ESPN refuses it (it
 * expires after about a year, or when the password changes).
 */
export const espnAccountsTable = pgTable("espn_accounts", {
  householdId: integer("household_id").primaryKey().references(() => householdsTable.id, { onDelete: "cascade" }),
  encryptedLogin: text("encrypted_login").notNull(),
  needsReconnect: boolean("needs_reconnect").notNull().default(false),
  /** Account id of the parent who connected it. */
  connectedBy: text("connected_by"),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

/** ESPN fantasy leagues the wall screen follows. `sport` is ESPN's code: ffl football, fba basketball, flb baseball, fhl hockey. */
export const espnFantasyLeaguesTable = pgTable(
  "espn_fantasy_leagues",
  {
    id: serial("id").primaryKey(),
    householdId: integer("household_id").notNull().references(() => householdsTable.id, { onDelete: "cascade" }),
    sport: text("sport").notNull(),
    leagueId: text("league_id").notNull(),
    /** ESPN's league name, saved so Settings can show it while ESPN is down. */
    name: text("name").notNull().default(""),
    /** Account id of the parent who added it. */
    addedBy: text("added_by"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  table => [
    check("espn_fantasy_leagues_sport", sql`${table.sport} IN ('ffl', 'fba', 'flb', 'fhl')`),
    check("espn_fantasy_leagues_league_id", sql`${table.leagueId} ~ '^[0-9]{1,12}$'`),
    unique("espn_fantasy_leagues_unique").on(table.householdId, table.sport, table.leagueId),
  ],
);

/** Which ESPN team (`teamId`, ESPN's number within the league) is which kid's. */
export const espnFantasyTeamsTable = pgTable(
  "espn_fantasy_teams",
  {
    id: serial("id").primaryKey(),
    leagueRowId: integer("league_row_id").notNull().references(() => espnFantasyLeaguesTable.id, { onDelete: "cascade" }),
    householdId: integer("household_id").notNull().references(() => householdsTable.id, { onDelete: "cascade" }),
    familyMemberId: integer("family_member_id").notNull(),
    teamId: integer("team_id").notNull(),
    /** The team's name when it was picked, for Settings while ESPN is down. */
    teamName: text("team_name").notNull().default(""),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  table => [
    foreignKey({
      columns: [table.familyMemberId, table.householdId],
      foreignColumns: [familyMembersTable.id, familyMembersTable.householdId],
      name: "espn_fantasy_teams_member_household_fk",
    }).onDelete("cascade"),
    check("espn_fantasy_teams_team_id", sql`${table.teamId} BETWEEN 1 AND 999`),
    unique("espn_fantasy_teams_one_per_kid").on(table.leagueRowId, table.familyMemberId),
    index("espn_fantasy_teams_household_idx").on(table.householdId),
  ],
);

export type EspnFantasyLeague = typeof espnFantasyLeaguesTable.$inferSelect;
export type EspnFantasyTeam = typeof espnFantasyTeamsTable.$inferSelect;
