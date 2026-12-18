-- Home check walk-through (api-server lib/homeCheckPlans.ts). The first time
-- a parent starts a home check they can film a walk-through of the home. The
-- browser picks stills from the video (the video itself never leaves the
-- phone), a vision model turns them into that home's own list of photos to
-- take, and every later home check uses that list.
-- Additive: two new tables. Before this runs every home uses the built-in
-- list, as before.
--
-- home_check_plans: one row per home. `status` is where the walk-through is
-- (filming: stills are arriving; planning: the model is at work; ready: the
-- list is made; skipped: the parent chose the built-in list). `spots` is the
-- list itself (null until one is made; an older list stays in use while a new
-- walk-through is filmed). `left_out` are built-in spots this home doesn't
-- have, each with the reason. `work_at` is a heartbeat while the model works.
--
-- home_check_plan_frames: stills from the walk-through, already small and
-- stripped of location. `kept` marks the ones the list in use points at (a
-- picture of where each spot is); every other still is deleted once the list
-- is made, when a new walk-through starts, or a day after it was abandoned.
-- Safe to run twice.
CREATE TABLE IF NOT EXISTS "home_check_plans" (
  "property_id" integer PRIMARY KEY REFERENCES "properties"("id") ON DELETE CASCADE,
  "household_id" integer NOT NULL REFERENCES "households"("id") ON DELETE CASCADE,
  "status" text NOT NULL DEFAULT 'filming',
  "problem" text,
  "model" text,
  "summary" text NOT NULL DEFAULT '',
  "spots" jsonb,
  "left_out" jsonb NOT NULL DEFAULT '[]'::jsonb,
  "started_by" text NOT NULL,
  "work_at" timestamp with time zone,
  "created_at" timestamp with time zone NOT NULL DEFAULT now(),
  "made_at" timestamp with time zone,
  CONSTRAINT "home_check_plans_status_known" CHECK ("status" IN ('filming', 'planning', 'ready', 'skipped')),
  CONSTRAINT "home_check_plans_problem_length" CHECK ("problem" IS NULL OR char_length("problem") <= 40),
  CONSTRAINT "home_check_plans_summary_length" CHECK (char_length("summary") <= 400),
  CONSTRAINT "home_check_plans_ready_has_spots" CHECK ("status" <> 'ready' OR "spots" IS NOT NULL)
);

CREATE TABLE IF NOT EXISTS "home_check_plan_frames" (
  "id" serial PRIMARY KEY,
  "property_id" integer NOT NULL REFERENCES "home_check_plans"("property_id") ON DELETE CASCADE,
  "at_seconds" integer NOT NULL,
  "width" integer NOT NULL,
  "height" integer NOT NULL,
  "image" bytea NOT NULL,
  "kept" boolean NOT NULL DEFAULT false,
  "created_at" timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT "home_check_plan_frames_at_range" CHECK ("at_seconds" BETWEEN 0 AND 86400),
  CONSTRAINT "home_check_plan_frames_image_size" CHECK (octet_length("image") <= 524288)
);
CREATE INDEX IF NOT EXISTS "home_check_plan_frames_property_idx" ON "home_check_plan_frames" ("property_id", "kept", "at_seconds", "id");
