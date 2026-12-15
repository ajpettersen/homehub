import { sql } from "drizzle-orm";
import { boolean, check, pgTable, serial, text, integer, timestamp, date, jsonb, type AnyPgColumn } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";
import { familyMembersTable } from "./familyMembers";
import { propertiesTable } from "./properties";

export const choresTable = pgTable(
  "chores",
  {
    id: serial("id").primaryKey(),
    title: text("title").notNull(),
    assigneeId: integer("assignee_id").references(() => familyMembersTable.id, { onDelete: "set null" }),
    propertyId: integer("property_id").notNull().references(() => propertiesTable.id, { onDelete: "cascade" }),
    frequency: text("frequency").notNull().default("weekly"), // daily | weekly | biweekly | monthly | custom
    dueDate: date("due_date", { mode: "string" }),
    /** Migration 0126: not on the screen, read out or checked off before this day (household's local date). Null: started. */
    startDate: date("start_date", { mode: "string" }),
    completedAt: timestamp("completed_at", { withTimezone: true }),
    completedBy: text("completed_by"),
    points: integer("points").notNull().default(10),
    rewardCents: integer("reward_cents").notNull().default(0),
    bundleItems: jsonb("bundle_items").$type<string[]>().notNull().default([]),
    status: text("status").notNull().default("open"), // open | pending | approved
    completionNote: text("completion_note"),
    // "Up for grabs" (migration 0077): a parent's bonus chore any kid can take.
    upForGrabs: boolean("up_for_grabs").notNull().default(false),
    /** How many kids may take it; null means 1. */
    grabLimit: integer("grab_limit"),
    /** On a kid's copy: the posting it was grabbed from. */
    grabbedFromId: integer("grabbed_from_id").references((): AnyPgColumn => choresTable.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  table => [
    check("chores_reward_nonnegative", sql`${table.rewardCents} >= 0`),
    check("chores_bundle_items_array", sql`jsonb_typeof(${table.bundleItems}) = 'array'`),
    check("chores_status_check", sql`${table.status} IN ('open', 'pending', 'approved')`),
    check("chores_grab_limit_check", sql`${table.grabLimit} IS NULL OR ${table.grabLimit} BETWEEN 1 AND 10`),
    check("chores_up_for_grabs_check", sql`NOT ${table.upForGrabs} OR (${table.assigneeId} IS NULL AND ${table.grabbedFromId} IS NULL)`),
  ],
);

export const insertChoreSchema = createInsertSchema(choresTable).omit({ id: true, createdAt: true, completedAt: true, completedBy: true });
export type InsertChore = z.infer<typeof insertChoreSchema>;
export type Chore = typeof choresTable.$inferSelect;
