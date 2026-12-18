import { boolean, customType, index, integer, jsonb, pgTable, primaryKey, serial, text, timestamp, type AnyPgColumn } from "drizzle-orm/pg-core";
import { householdsTable } from "./households";
import { propertiesTable } from "./properties";
import { maintenanceTasksTable } from "./maintenanceTasks";

const bytea = customType<{ data: Buffer }>({
  dataType() {
    return "bytea";
  },
});

// Migration 0133. Home check (api-server lib/homeChecks.ts): a parent
// photographs set spots around a home and a vision model says what's worth
// fixing. Photos live in the database, not the repo (which is public).
export const homeChecksTable = pgTable("home_checks", {
  id: serial("id").primaryKey(),
  householdId: integer("household_id").notNull().references(() => householdsTable.id, { onDelete: "cascade" }),
  propertyId: integer("property_id").notNull().references(() => propertiesTable.id, { onDelete: "cascade" }),
  /** taking | asking | questions | reviewing | done */
  status: text("status").notNull().default("taking"),
  /** A short code for what went wrong at the last step, never an error's text. */
  problem: text("problem"),
  model: text("model"),
  questions: jsonb("questions").notNull().default([]),
  answers: jsonb("answers").notNull().default({}),
  summary: jsonb("summary"),
  /** The earlier visit this one's photos were compared with. */
  comparedToId: integer("compared_to_id").references((): AnyPgColumn => homeChecksTable.id, { onDelete: "set null" }),
  startedBy: text("started_by").notNull(),
  /** Heartbeat while the model works. */
  workAt: timestamp("work_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  finishedAt: timestamp("finished_at", { withTimezone: true }),
}, table => [
  index("home_checks_property_idx").on(table.householdId, table.propertyId, table.createdAt.desc()),
]);

export const homeCheckPhotosTable = pgTable("home_check_photos", {
  id: serial("id").primaryKey(),
  checkId: integer("check_id").notNull().references(() => homeChecksTable.id, { onDelete: "cascade" }),
  shot: text("shot").notNull(),
  width: integer("width").notNull(),
  height: integer("height").notNull(),
  /** JPEG at the size the model reads. Never select this in a list. */
  image: bytea("image").notNull(),
  /** A small JPEG for the first look and thumbnails. */
  small: bytea("small").notNull(),
  review: jsonb("review"),
  reviewProblem: text("review_problem"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, table => [
  index("home_check_photos_check_idx").on(table.checkId, table.id),
]);

export const homeCheckMarksTable = pgTable("home_check_marks", {
  photoId: integer("photo_id").notNull().references(() => homeCheckPhotosTable.id, { onDelete: "cascade" }),
  finding: integer("finding").notNull(),
  /** useful | knew | wrong */
  mark: text("mark").notNull(),
  taskId: integer("task_id").references(() => maintenanceTasksTable.id, { onDelete: "set null" }),
  markedAt: timestamp("marked_at", { withTimezone: true }).notNull().defaultNow(),
}, table => [
  primaryKey({ columns: [table.photoId, table.finding] }),
]);

// Migration 0134. A home's own list of photos to take, made from stills of a
// filmed walk-through (api-server lib/homeCheckPlans.ts). One row per home.
export const homeCheckPlansTable = pgTable("home_check_plans", {
  propertyId: integer("property_id").primaryKey().references(() => propertiesTable.id, { onDelete: "cascade" }),
  householdId: integer("household_id").notNull().references(() => householdsTable.id, { onDelete: "cascade" }),
  /** filming | planning | ready | skipped */
  status: text("status").notNull().default("filming"),
  problem: text("problem"),
  model: text("model"),
  summary: text("summary").notNull().default(""),
  /** The list in use, or null while this home uses the built-in one. */
  spots: jsonb("spots"),
  leftOut: jsonb("left_out").notNull().default([]),
  startedBy: text("started_by").notNull(),
  workAt: timestamp("work_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  madeAt: timestamp("made_at", { withTimezone: true }),
});

export const homeCheckPlanFramesTable = pgTable("home_check_plan_frames", {
  id: serial("id").primaryKey(),
  propertyId: integer("property_id").notNull().references(() => homeCheckPlansTable.propertyId, { onDelete: "cascade" }),
  atSeconds: integer("at_seconds").notNull(),
  width: integer("width").notNull(),
  height: integer("height").notNull(),
  /** A small JPEG still. Never select this in a list. */
  image: bytea("image").notNull(),
  /** The list in use shows this still as where a spot is. */
  kept: boolean("kept").notNull().default(false),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, table => [
  index("home_check_plan_frames_property_idx").on(table.propertyId, table.kept, table.atSeconds, table.id),
]);

export type HomeCheck = typeof homeChecksTable.$inferSelect;
export type HomeCheckPlan = typeof homeCheckPlansTable.$inferSelect;

/** How often a home is due for its photo check-up (migration 0136). No row = no reminder. */
export const homeCheckRemindersTable = pgTable("home_check_reminders", {
  propertyId: integer("property_id").primaryKey().references(() => propertiesTable.id, { onDelete: "cascade" }),
  householdId: integer("household_id").notNull().references(() => householdsTable.id, { onDelete: "cascade" }),
  /** 1, 3, 6 or 12. */
  everyMonths: integer("every_months").notNull(),
  setBy: text("set_by").notNull(),
  /** Where the count starts for a home with no finished check yet. */
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, table => [index("home_check_reminders_household_idx").on(table.householdId)]);
