import { boolean, integer, pgTable, text, timestamp } from "drizzle-orm/pg-core";
import { householdsTable } from "./households";

// A household's Roborock account, connected once by a household admin in
// Settings → Home & devices → Roborock with the account's email and the code
// Roborock emails. The password and the code are never stored. What HomeHub
// needs to sign in again and reach each vacuum (Roborock's user data with its
// token and MQTT keys, the home's id, each vacuum's id, name and local key,
// and the home's room names) is one sealed JSON blob, encrypted with the
// AES-GCM helper under the purpose "roborock-login-v1"
// (api-server/src/lib/hatchCrypto.ts). Never the map. needs_reconnect is set
// when Roborock stops accepting the login.
export const roborockConnectionsTable = pgTable("roborock_connections", {
  householdId: integer("household_id").primaryKey().references(() => householdsTable.id, { onDelete: "cascade" }),
  encryptedLogin: text("encrypted_login").notNull(),
  needsReconnect: boolean("needs_reconnect").notNull().default(false),
  /** Account id of the admin who connected it. */
  connectedBy: text("connected_by"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export type RoborockConnection = typeof roborockConnectionsTable.$inferSelect;
