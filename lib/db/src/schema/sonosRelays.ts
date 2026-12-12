import { index, integer, pgTable, serial, text, timestamp } from "drizzle-orm/pg-core";
import { householdsTable } from "./households";

// The wall screen app's Sonos relay (artifacts/wall-screen-android): a device in
// the house that plays Spotify links on Sonos rooms over the home network for
// HomeHub (api-server/src/lib/sonosRelay.ts). A household admin creates one in
// Settings, which gives a short pairing code once; the app trades the code for
// a long-lived token once. Only SHA-256 hashes of the code and token are kept.
// Revoking sets revoked_at; the token then stops working at once.
export const sonosRelaysTable = pgTable("sonos_relays", {
  id: serial("id").primaryKey(),
  householdId: integer("household_id").notNull().references(() => householdsTable.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  createdBy: text("created_by").notNull(),
  pairCodeHash: text("pair_code_hash"),
  pairExpiresAt: timestamp("pair_expires_at", { withTimezone: true }),
  tokenHash: text("token_hash").unique(),
  pairedAt: timestamp("paired_at", { withTimezone: true }),
  lastSeenAt: timestamp("last_seen_at", { withTimezone: true }),
  revokedAt: timestamp("revoked_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, table => [index("sonos_relays_household_idx").on(table.householdId)]);
