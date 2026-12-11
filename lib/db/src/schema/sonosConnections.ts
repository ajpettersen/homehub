import { boolean, integer, pgTable, text, timestamp } from "drizzle-orm/pg-core";
import { householdsTable } from "./households";

// A household's Sonos system, connected once by a parent in Settings through
// the Sonos Control API. The refresh token is encrypted (see
// api-server/src/lib/hatchCrypto.ts, purpose "sonos-refresh-token-v1"); it is
// never returned to the browser or written to logs. needs_reconnect is set
// when Sonos stops accepting the token (revoked access, expired after a year).
export const sonosConnectionsTable = pgTable("sonos_connections", {
  householdId: integer("household_id").primaryKey().references(() => householdsTable.id, { onDelete: "cascade" }),
  /** Sonos's own household id (one Sonos system); the first one the account has. */
  sonosHouseholdId: text("sonos_household_id").notNull(),
  encryptedRefreshToken: text("encrypted_refresh_token").notNull(),
  needsReconnect: boolean("needs_reconnect").notNull().default(false),
  /** Account id of the parent who connected it. */
  connectedBy: text("connected_by"),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export type SonosConnection = typeof sonosConnectionsTable.$inferSelect;
