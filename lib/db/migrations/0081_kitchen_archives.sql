-- Kitchen history: a snapshot of a grocery list when it's cleared (all of it,
-- or the "in cart" items after shopping) and of a week's meal plan when it's
-- cleared, so either can be used again later. Past weeks that were never
-- cleared stay in meal_plans and are read from there. Its own table, so a
-- deploy before this migration runs only loses the history (clearing still
-- works, without a copy).
CREATE TABLE IF NOT EXISTS "kitchen_archives" (
  "id" serial PRIMARY KEY,
  "property_id" integer NOT NULL REFERENCES "properties"("id") ON DELETE CASCADE,
  "kind" text NOT NULL CHECK ("kind" IN ('groceries', 'meals')),
  "reason" text NOT NULL DEFAULT 'cleared' CHECK ("reason" IN ('cleared', 'finished')),
  "label" text NOT NULL,
  "week_start" date,
  "entries" jsonb NOT NULL DEFAULT '[]'::jsonb,
  "entry_count" integer NOT NULL DEFAULT 0,
  "created_at" timestamp with time zone NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS "kitchen_archives_property_kind_created_idx"
  ON "kitchen_archives" ("property_id", "kind", "created_at" DESC);
