import { boolean, integer, pgTable, text, timestamp } from "drizzle-orm/pg-core";
import { householdsTable } from "./households";

// A household's Spotify account, connected once by a parent in Settings. The
// refresh token is encrypted (see api-server/src/lib/hatchCrypto.ts); it is
// never returned to the browser or written to logs. needs_reconnect is set
// when Spotify stops accepting the token (revoked access, changed password).
export const spotifyConnectionsTable = pgTable("spotify_connections", {
  householdId: integer("household_id").primaryKey().references(() => householdsTable.id, { onDelete: "cascade" }),
  spotifyUserId: text("spotify_user_id").notNull(),
  displayName: text("display_name"),
  encryptedRefreshToken: text("encrypted_refresh_token").notNull(),
  scopes: text("scopes").notNull().default(""),
  needsReconnect: boolean("needs_reconnect").notNull().default(false),
  /** Account id of the parent who connected it. */
  connectedBy: text("connected_by"),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export type SpotifyConnection = typeof spotifyConnectionsTable.$inferSelect;
