import { sql } from "drizzle-orm";
import { check, date, foreignKey, index, integer, pgTable, primaryKey, serial, text, timestamp } from "drizzle-orm/pg-core";
import { familyMembersTable } from "./familyMembers";
import { householdsTable } from "./households";

/**
 * Kids' routines (morning, after school, bedtime), set up per kid by a parent
 * in the app and shown on the wall screen one step at a time while the
 * window is open. Days are a bit mask (Sunday = 1, as kiosk_reminders.days);
 * times are wall-clock "HH:MM" in the screen's own timezone. A routine marked
 * for the gym (migration 0151) is a kid's workout on the gym screen instead,
 * done in sets, and never shows in the kitchen.
 */
export const kidRoutinesTable = pgTable(
  "kid_routines",
  {
    id: serial("id").primaryKey(),
    householdId: integer("household_id").notNull().references(() => householdsTable.id, { onDelete: "cascade" }),
    memberId: integer("member_id").notNull(),
    name: text("name").notNull(),
    days: integer("days").notNull(),
    startsAt: text("starts_at").notNull(),
    endsAt: text("ends_at").notNull(),
    /** Points for finishing it on a day; 0 = none. */
    points: integer("points").notNull().default(0),
    /**
     * Where it shows (migration 0151): "kitchen" (the wall screen) or "gym" (a kid's workout on the gym
     * screen). Routine reads name it only through lib/kidRoutines.ts, which works before the migration.
     */
    showsOn: text("shows_on").notNull().default("kitchen"),
    /** A gym workout's sets (1–5, migration 0151); kitchen routines ignore it. */
    sets: integer("sets").notNull().default(3),
    // Migration 0154 adds `on_date` (a one-day gym workout) and `external_id` (the owner's assistant's id), plus the
    // table kid_routine_external_days. They're left out here on purpose: Drizzle names every declared column in an
    // insert, and the app must keep saving routines before 0154 is applied. Read and written with SQL in
    // api-server lib/kidRoutines.ts and lib/gymKidWorkoutsApi.ts.
    createdBy: text("created_by").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  table => [
    foreignKey({
      columns: [table.memberId, table.householdId],
      foreignColumns: [familyMembersTable.id, familyMembersTable.householdId],
      name: "kid_routines_member_household_fk",
    }).onDelete("cascade"),
    check("kid_routines_name_length", sql`char_length(${table.name}) BETWEEN 1 AND 40`),
    check("kid_routines_days_range", sql`${table.days} BETWEEN 1 AND 127`),
    check("kid_routines_starts_format", sql`${table.startsAt} ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'`),
    check("kid_routines_ends_format", sql`${table.endsAt} ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'`),
    check("kid_routines_window_order", sql`${table.startsAt} < ${table.endsAt}`),
    check("kid_routines_points_range", sql`${table.points} BETWEEN 0 AND 1000`),
    check("kid_routines_shows_on_check", sql`${table.showsOn} IN ('kitchen', 'gym')`),
    check("kid_routines_sets_range", sql`${table.sets} BETWEEN 1 AND 5`),
    index("kid_routines_household_idx").on(table.householdId),
  ],
);

/** A routine's steps, in order: short text and an icon from a fixed set. */
export const kidRoutineStepsTable = pgTable(
  "kid_routine_steps",
  {
    id: serial("id").primaryKey(),
    routineId: integer("routine_id").notNull().references(() => kidRoutinesTable.id, { onDelete: "cascade" }),
    position: integer("position").notNull(),
    text: text("text").notNull(),
    icon: text("icon").notNull(),
    /** "snow_or_cold": shown only on snowy or cold days (migration 0129); null = every day. */
    onlyWhen: text("only_when"),
  },
  table => [
    check("kid_routine_steps_text_length", sql`char_length(${table.text}) BETWEEN 1 AND 60`),
    check("kid_routine_steps_icon_length", sql`char_length(${table.icon}) BETWEEN 1 AND 30`),
    index("kid_routine_steps_routine_idx").on(table.routineId, table.position),
  ],
);

/** A step done on a household-local day; no row = not done. */
export const kidRoutineStepMarksTable = pgTable(
  "kid_routine_step_marks",
  {
    routineId: integer("routine_id").notNull().references(() => kidRoutinesTable.id, { onDelete: "cascade" }),
    day: date("day", { mode: "string" }).notNull(),
    stepId: integer("step_id").notNull().references(() => kidRoutineStepsTable.id, { onDelete: "cascade" }),
    doneAt: timestamp("done_at", { withTimezone: true }).notNull().defaultNow(),
  },
  table => [primaryKey({ columns: [table.routineId, table.day, table.stepId] })],
);

/** A routine finished on a household-local day. Streaks count these. */
export const kidRoutineDaysTable = pgTable(
  "kid_routine_days",
  {
    routineId: integer("routine_id").notNull().references(() => kidRoutinesTable.id, { onDelete: "cascade" }),
    day: date("day", { mode: "string" }).notNull(),
    finishedAt: timestamp("finished_at", { withTimezone: true }).notNull().defaultNow(),
  },
  table => [primaryKey({ columns: [table.routineId, table.day] })],
);

/**
 * A morning routine a kid started at the wall screen on a day off (migration
 * 0144): the screen's local "HH:MM" it opened. One per routine per day.
 */
export const kidRoutineStartsTable = pgTable(
  "kid_routine_starts",
  {
    routineId: integer("routine_id").notNull().references(() => kidRoutinesTable.id, { onDelete: "cascade" }),
    day: date("day", { mode: "string" }).notNull(),
    startedAt: text("started_at").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  table => [
    primaryKey({ columns: [table.routineId, table.day] }),
    check("kid_routine_starts_time_format", sql`${table.startedAt} ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'`),
  ],
);

/**
 * A gym workout's sets done on a household-local day (migration 0151): a
 * count, since sets are done in order. No row = none yet.
 */
export const kidRoutineSetsTable = pgTable(
  "kid_routine_sets",
  {
    routineId: integer("routine_id").notNull().references(() => kidRoutinesTable.id, { onDelete: "cascade" }),
    day: date("day", { mode: "string" }).notNull(),
    done: integer("done").notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  table => [
    primaryKey({ columns: [table.routineId, table.day] }),
    check("kid_routine_sets_done_range", sql`${table.done} BETWEEN 0 AND 5`),
  ],
);

export type KidRoutine = typeof kidRoutinesTable.$inferSelect;
export type KidRoutineStep = typeof kidRoutineStepsTable.$inferSelect;
