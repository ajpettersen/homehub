-- When each cookbook recipe is eaten (breakfast, lunch, dinner, snack) and
-- whether it's a favorite. Its own table, not columns on recipes, so a deploy
-- before this migration runs can't break the cookbook (Drizzle names every
-- column in a select). Until it's applied, every recipe counts as untagged
-- and the planner guesses from past meals and the name.
CREATE TABLE IF NOT EXISTS "recipe_tags" (
  "recipe_id" integer PRIMARY KEY REFERENCES "recipes"("id") ON DELETE CASCADE,
  "meal_types" text[] NOT NULL DEFAULT '{}',
  -- 'auto' (guessed from past meals, the name or AI) or 'parent' (set by hand).
  "meal_types_source" text NOT NULL DEFAULT 'auto',
  "favorite" boolean NOT NULL DEFAULT false,
  "updated_at" timestamp with time zone NOT NULL DEFAULT now()
);
