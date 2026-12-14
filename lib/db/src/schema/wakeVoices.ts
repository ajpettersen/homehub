import { foreignKey, index, integer, pgTable, smallint, text, timestamp } from "drizzle-orm/pg-core";
import { familyMembersTable } from "./familyMembers";
import { householdsTable } from "./households";

// Taught voices for the wall screen's wake name (migration 0104). Only the
// numbers the browser made from each recording, sealed (AES-GCM); never audio.
export const wakeVoicesTable = pgTable("wake_voices", {
  familyMemberId: integer("family_member_id").primaryKey(),
  householdId: integer("household_id").notNull().references(() => householdsTable.id, { onDelete: "cascade" }),
  wakeName: text("wake_name").notNull(),
  takes: smallint("takes").notNull(),
  sealed: text("sealed").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, table => [
  foreignKey({ name: "wake_voices_member_fk", columns: [table.familyMemberId, table.householdId], foreignColumns: [familyMembersTable.id, familyMembersTable.householdId] }).onDelete("cascade"),
  index("wake_voices_household_idx").on(table.householdId),
]);
