import { integer, jsonb, pgTable, primaryKey, text, timestamp } from "drizzle-orm/pg-core";
import { householdsTable } from "./households";

/**
 * Quick setup answers (migration 0096): one row per household and part,
 * "home:<propertyId>" for a home's maintenance questions or "kids" for the
 * kids' chores. The last Add's request id and result make a retry safe.
 */
export const homeSetupAnswersTable = pgTable("home_setup_answers", {
  householdId: integer("household_id").notNull().references(() => householdsTable.id, { onDelete: "cascade" }),
  part: text("part").notNull(),
  answers: jsonb("answers").notNull().default({}),
  updatedBy: text("updated_by"),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  addedAt: timestamp("added_at", { withTimezone: true }),
  lastAddRequestId: text("last_add_request_id"),
  lastAddResult: jsonb("last_add_result"),
}, table => [primaryKey({ columns: [table.householdId, table.part] })]);
