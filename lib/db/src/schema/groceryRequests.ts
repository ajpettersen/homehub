import { sql } from "drizzle-orm";
import { check, foreignKey, index, integer, pgTable, serial, text, timestamp } from "drizzle-orm/pg-core";
import { familyMembersTable } from "./familyMembers";
import { groceryListsTable } from "./groceryLists";
import { householdsTable } from "./households";

/**
 * A kid asking for something on the grocery list at the wall screen. It joins
 * a real list only when a parent approves it in the app.
 */
export const groceryRequestsTable = pgTable(
  "grocery_requests",
  {
    id: serial("id").primaryKey(),
    householdId: integer("household_id").notNull().references(() => householdsTable.id, { onDelete: "cascade" }),
    // Null: said at the wall screen without a name (migration 0116).
    memberId: integer("member_id"),
    text: text("text").notNull(),
    status: text("status").notNull().default("pending"), // pending | approved | declined
    listId: integer("list_id").references(() => groceryListsTable.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    decidedAt: timestamp("decided_at", { withTimezone: true }),
    decidedBy: text("decided_by"),
  },
  table => [
    foreignKey({
      columns: [table.memberId, table.householdId],
      foreignColumns: [familyMembersTable.id, familyMembersTable.householdId],
      name: "grocery_requests_member_household_fk",
    }).onDelete("cascade"),
    check("grocery_requests_status_check", sql`${table.status} IN ('pending', 'approved', 'declined')`),
    check("grocery_requests_text_length", sql`char_length(${table.text}) BETWEEN 1 AND 60`),
    index("grocery_requests_household_status_idx").on(table.householdId, table.status, table.createdAt),
  ],
);

export type GroceryRequest = typeof groceryRequestsTable.$inferSelect;
