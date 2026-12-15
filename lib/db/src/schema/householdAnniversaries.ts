import { date, integer, pgTable, timestamp } from "drizzle-orm/pg-core";
import { familyMembersTable } from "./familyMembers";
import { householdsTable } from "./households";

/** The couple's wedding anniversary: one per household, linked to the two parents (migration 0122). */
export const householdAnniversariesTable = pgTable("household_anniversaries", {
  householdId: integer("household_id").primaryKey().references(() => householdsTable.id, { onDelete: "cascade" }),
  onDate: date("on_date", { mode: "string" }).notNull(),
  partnerAId: integer("partner_a_id").references(() => familyMembersTable.id, { onDelete: "set null" }),
  partnerBId: integer("partner_b_id").references(() => familyMembersTable.id, { onDelete: "set null" }),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});
