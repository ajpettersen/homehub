import { boolean, integer, pgTable, text, timestamp } from "drizzle-orm/pg-core";
import { householdsTable } from "./households";

// A household's SimpliSafe account (the cabin's security system), connected
// once by a parent in Settings → Cabin security. Read-only in HomeHub. The
// refresh token is encrypted (see api-server/src/lib/hatchCrypto.ts) and is
// never returned to the browser or logged. HomeHub never sees the SimpliSafe
// password: the parent signs in on SimpliSafe's own page.
export const simplisafeConnectionsTable = pgTable("simplisafe_connections", {
  householdId: integer("household_id").primaryKey().references(() => householdsTable.id, { onDelete: "cascade" }),
  encryptedRefreshToken: text("encrypted_refresh_token").notNull(),
  /** SimpliSafe's numeric account id, as text; needed to list the account's systems. */
  simplisafeUserId: text("simplisafe_user_id").notNull(),
  needsReconnect: boolean("needs_reconnect").notNull().default(false),
  /** Account id of the parent who connected it. */
  connectedBy: text("connected_by"),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export type SimplisafeConnection = typeof simplisafeConnectionsTable.$inferSelect;
