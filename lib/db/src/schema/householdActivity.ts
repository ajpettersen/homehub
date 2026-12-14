import { sql } from "drizzle-orm";
import { check, index, integer, pgTable, primaryKey, serial, text, timestamp } from "drizzle-orm/pg-core";
import { familyMembersTable } from "./familyMembers";
import { householdsTable } from "./households";

/** Home → Activity (migration 0080). See lib/householdActivity.ts in the API. */
export const householdActivityTable = pgTable(
  "household_activity",
  {
    id: serial("id").primaryKey(),
    householdId: integer("household_id").notNull().references(() => householdsTable.id, { onDelete: "cascade" }),
    kind: text("kind").notNull(),
    actorMemberId: integer("actor_member_id").references(() => familyMembersTable.id, { onDelete: "set null" }),
    actorLabel: text("actor_label"),
    subjectMemberId: integer("subject_member_id").references(() => familyMembersTable.id, { onDelete: "set null" }),
    count: integer("count").notNull().default(1),
    target: text("target"),
    detail: text("detail"),
    link: text("link"),
    audience: text("audience").notNull().default("everyone"),
    groupKey: text("group_key"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  table => [
    check("household_activity_audience_check", sql`${table.audience} IN ('everyone', 'adults')`),
    check("household_activity_count_check", sql`${table.count} >= 1`),
    index("household_activity_recent").on(table.householdId, table.updatedAt),
  ],
);

export const householdActivityReadsTable = pgTable(
  "household_activity_reads",
  {
    householdId: integer("household_id").notNull().references(() => householdsTable.id, { onDelete: "cascade" }),
    clerkId: text("clerk_id").notNull(),
    readAt: timestamp("read_at", { withTimezone: true }).notNull().defaultNow(),
  },
  table => [primaryKey({ columns: [table.householdId, table.clerkId] })],
);

/** One item a person marked read on its own (migration 0113, routes/activity.ts). */
export const householdActivityItemReadsTable = pgTable(
  "household_activity_item_reads",
  {
    householdId: integer("household_id").notNull().references(() => householdsTable.id, { onDelete: "cascade" }),
    clerkId: text("clerk_id").notNull(),
    activityId: integer("activity_id").notNull().references(() => householdActivityTable.id, { onDelete: "cascade" }),
    readAt: timestamp("read_at", { withTimezone: true }).notNull().defaultNow(),
  },
  table => [
    primaryKey({ columns: [table.householdId, table.clerkId, table.activityId] }),
    index("household_activity_item_reads_activity").on(table.activityId),
  ],
);
