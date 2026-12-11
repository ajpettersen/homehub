import { boolean, integer, pgTable, text, timestamp } from "drizzle-orm/pg-core";
import { householdsTable } from "./households";

// A household's Amazon Alexa sign-in, connected by a parent in Settings, used
// only to play music on its Echos (api-server/src/lib/alexaClient.ts). The
// login (refresh token and Alexa cookies, as JSON) is encrypted (see
// api-server/src/lib/hatchCrypto.ts, purpose "alexa-login-v1"); it is never
// returned to the browser or written to logs. The Amazon password is never
// seen. needs_reconnect is set when Amazon stops accepting the sign-in.
export const alexaConnectionsTable = pgTable("alexa_connections", {
  householdId: integer("household_id").primaryKey().references(() => householdsTable.id, { onDelete: "cascade" }),
  encryptedLogin: text("encrypted_login").notNull(),
  needsReconnect: boolean("needs_reconnect").notNull().default(false),
  /** Account id of the parent who connected it. */
  connectedBy: text("connected_by"),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export type AlexaConnection = typeof alexaConnectionsTable.$inferSelect;
