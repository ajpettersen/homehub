import { boolean, integer, pgTable, text, timestamp } from "drizzle-orm/pg-core";
import { householdsTable } from "./households";

// A household's ecobee account, connected once by a parent in Settings →
// Thermostats with their ecobee.com email and password. Only the refresh token
// is kept, encrypted (see api-server/src/lib/hatchCrypto.ts); the password is
// never stored. needs_reconnect is set when ecobee stops accepting the token.
export const ecobeeConnectionsTable = pgTable("ecobee_connections", {
  householdId: integer("household_id").primaryKey().references(() => householdsTable.id, { onDelete: "cascade" }),
  encryptedRefreshToken: text("encrypted_refresh_token").notNull(),
  needsReconnect: boolean("needs_reconnect").notNull().default(false),
  /** The parent allowed changing the temperature (smartWrite) when connecting. Migration 0084. */
  allowChanges: boolean("allow_changes").notNull().default(false),
  /** Account id of the parent who connected it. */
  connectedBy: text("connected_by"),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export type EcobeeConnection = typeof ecobeeConnectionsTable.$inferSelect;
