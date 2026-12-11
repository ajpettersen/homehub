import { boolean, integer, pgTable, text, timestamp } from "drizzle-orm/pg-core";
import { householdsTable } from "./households";

// A household's Honeywell Home (Resideo) account, connected once by a parent in
// Settings → Thermostats. The refresh token is encrypted (see
// api-server/src/lib/hatchCrypto.ts); it is never returned to the browser or
// written to logs. needs_reconnect is set when Resideo stops accepting it.
export const honeywellConnectionsTable = pgTable("honeywell_connections", {
  householdId: integer("household_id").primaryKey().references(() => householdsTable.id, { onDelete: "cascade" }),
  encryptedRefreshToken: text("encrypted_refresh_token").notNull(),
  needsReconnect: boolean("needs_reconnect").notNull().default(false),
  /** Account id of the parent who connected it. */
  connectedBy: text("connected_by"),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export type HoneywellConnection = typeof honeywellConnectionsTable.$inferSelect;
