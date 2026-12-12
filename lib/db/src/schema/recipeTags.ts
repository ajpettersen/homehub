import { boolean, integer, pgTable, text, timestamp } from "drizzle-orm/pg-core";
import { recipesTable } from "./recipes";

// When a cookbook recipe is eaten and whether it's a favorite (migration 0068).
// Its own table so a deploy before the migration can't break reading recipes.
export const recipeTagsTable = pgTable("recipe_tags", {
  recipeId: integer("recipe_id").primaryKey().references(() => recipesTable.id, { onDelete: "cascade" }),
  // Any of breakfast | lunch | dinner | snack.
  mealTypes: text("meal_types").array().notNull().default([]),
  // auto (guessed) | parent (set by hand; never re-guessed).
  mealTypesSource: text("meal_types_source").notNull().default("auto"),
  favorite: boolean("favorite").notNull().default(false),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export type RecipeTags = typeof recipeTagsTable.$inferSelect;
