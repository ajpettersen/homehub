import { boolean, date, integer, pgTable, text, timestamp } from "drizzle-orm/pg-core";
import { householdsTable } from "./households";
import { familyMembersTable } from "./familyMembers";
import { maintenanceTasksTable } from "./maintenanceTasks";
import { choresTable } from "./chores";

// Migration 0147. Kids' maintenance jobs: a parent marks a maintenance task
// "Kids can do this" (stars, one kid or any kid); the job itself is a chore
// row, listed in maintenance_kid_job_chores (api-server lib/maintenanceKidJobs.ts).
export const maintenanceKidJobsTable = pgTable("maintenance_kid_jobs", {
  taskId: integer("task_id").primaryKey().references(() => maintenanceTasksTable.id, { onDelete: "cascade" }),
  householdId: integer("household_id").notNull().references(() => householdsTable.id, { onDelete: "cascade" }),
  points: integer("points").notNull(),
  /** Null: any kid. */
  memberId: integer("member_id").references(() => familyMembersTable.id, { onDelete: "set null" }),
  updatedBy: text("updated_by"),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

/** Every chore that is (or was) a kids' maintenance job. `open` until a parent approves it; one open per task. */
export const maintenanceKidJobChoresTable = pgTable("maintenance_kid_job_chores", {
  choreId: integer("chore_id").primaryKey().references(() => choresTable.id, { onDelete: "cascade" }),
  /** Null once the task was deleted. */
  taskId: integer("task_id").references(() => maintenanceTasksTable.id, { onDelete: "set null" }),
  householdId: integer("household_id").notNull().references(() => householdsTable.id, { onDelete: "cascade" }),
  open: boolean("open").notNull().default(true),
  /** The kid's own day when they checked it off (the task's next due date counts from it). */
  doneOn: date("done_on", { mode: "string" }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export type MaintenanceKidJob = typeof maintenanceKidJobsTable.$inferSelect;
