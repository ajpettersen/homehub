import { integer, jsonb, pgTable, text, timestamp } from "drizzle-orm/pg-core";
import { householdsTable } from "./households";
import { userProfilesTable } from "./userProfiles";

// Meal & shopping setup questions (migration 0082). Their own tables, so a
// deploy before the migration can't break anything else.

/** One row per account: how often they've been asked, "Never", their own answers. */
export const kitchenSetupProgressTable = pgTable("kitchen_setup_progress", {
  clerkId: text("clerk_id").primaryKey().references(() => userProfilesTable.clerkId, { onDelete: "cascade" }),
  promptsShown: integer("prompts_shown").notNull().default(0),
  lastPromptedAt: timestamp("last_prompted_at", { withTimezone: true }),
  neverAt: timestamp("never_at", { withTimezone: true }),
  completedAt: timestamp("completed_at", { withTimezone: true }),
  householdReviewedAt: timestamp("household_reviewed_at", { withTimezone: true }),
  answers: jsonb("answers").notNull().default({}),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

/** The household's shared answers: who cooks, nights out, shopping day, budget, kids. */
export const householdMealProfileTable = pgTable("household_meal_profile", {
  householdId: integer("household_id").primaryKey().references(() => householdsTable.id, { onDelete: "cascade" }),
  answers: jsonb("answers").notNull().default({}),
  completedBy: text("completed_by"),
  completedAt: timestamp("completed_at", { withTimezone: true }),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});
