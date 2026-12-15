import { integer, pgTable, primaryKey, text, timestamp } from "drizzle-orm/pg-core";
import { householdsTable } from "./households";

// Whose Hatch light is whose (migration 0127, api-server lib/hatchLightOwners.ts).
// `deviceKey` is an HMAC of the light's MAC address, never the MAC itself. The
// member foreign key (with household_id) deletes the row with the member.
export const hatchLightOwnersTable = pgTable("hatch_light_owners", {
  householdId: integer("household_id").notNull().references(() => householdsTable.id, { onDelete: "cascade" }),
  deviceKey: text("device_key").notNull(),
  familyMemberId: integer("family_member_id").notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, table => [primaryKey({ columns: [table.householdId, table.deviceKey] })]);

export type HatchLightOwner = typeof hatchLightOwnersTable.$inferSelect;
