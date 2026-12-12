import { boolean, integer, pgTable, text, timestamp } from "drizzle-orm/pg-core";
import { householdsTable } from "./households";

// A household's Ring account (doorbells, cameras, chimes), connected once by
// a parent in Settings → Ring. Read-only in HomeHub. The refresh token is
// encrypted (see api-server/src/lib/hatchCrypto.ts) and is never returned to
// the browser or logged. The Ring password is never stored.
export const ringConnectionsTable = pgTable("ring_connections", {
  householdId: integer("household_id").primaryKey().references(() => householdsTable.id, { onDelete: "cascade" }),
  /** Ring replaces this on every refresh; the newest one is saved at once. */
  encryptedRefreshToken: text("encrypted_refresh_token").notNull(),
  /** The "device" this login is to Ring. Stays the same for the life of the connection. */
  hardwareId: text("hardware_id").notNull(),
  needsReconnect: boolean("needs_reconnect").notNull().default(false),
  /** Account id of the parent who connected it. */
  connectedBy: text("connected_by"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export type RingConnection = typeof ringConnectionsTable.$inferSelect;
