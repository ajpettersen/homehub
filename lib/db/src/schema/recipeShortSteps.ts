import { integer, jsonb, pgTable, text, timestamp } from "drizzle-orm/pg-core";
import { recipesTable } from "./recipes";

// Short versions of a recipe's steps for guided cooking (migration 0078).
// Valid only while steps_hash matches the recipe's current steps.
export const recipeShortStepsTable = pgTable("recipe_short_steps", {
  recipeId: integer("recipe_id").primaryKey().references(() => recipesTable.id, { onDelete: "cascade" }),
  stepsHash: text("steps_hash").notNull(),
  shortSteps: jsonb("short_steps").$type<string[]>().notNull().default([]),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});
