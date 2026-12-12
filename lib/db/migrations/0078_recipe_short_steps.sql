-- A short, plain version of each recipe step for guided cooking (app and wall
-- screen), written once by a cheap AI call. Kept beside the original steps,
-- which stay as they are (shown on tap). `steps_hash` is a hash of the
-- original steps it was made from: when a recipe's steps change, the short
-- version no longer matches and is made again. Its own table, so a deploy
-- before this migration runs just shows the full steps.
CREATE TABLE IF NOT EXISTS "recipe_short_steps" (
  "recipe_id" integer PRIMARY KEY REFERENCES "recipes"("id") ON DELETE CASCADE,
  "steps_hash" text NOT NULL,
  "short_steps" jsonb NOT NULL DEFAULT '[]'::jsonb,
  "updated_at" timestamp with time zone NOT NULL DEFAULT now()
);
