-- Home check (Maintenance → a home → Home check; api-server lib/homeChecks.ts,
-- routes/homeChecks.ts). A parent photographs set spots around a home, answers
-- a few quick questions, and a vision model says what it sees worth fixing.
-- Additive: three new tables, nothing else changed, so Maintenance works
-- before this runs (the card is simply hidden).
--
-- home_checks: one visit to one home. `questions` are the quick questions the
-- model asked after a first look, `answers` what the parent tapped, `summary`
-- the short report. `work_at` is a heartbeat while the model is working, so a
-- visit a restart interrupted can be picked up again.
--
-- home_check_photos: the photos, already made upright and stripped of
-- location in the parent's browser: `image` at the size the model reads,
-- `small` for the first look and for thumbnails. In the database, not the
-- repo (which is public). `review` is the model's findings for that photo.
--
-- home_check_marks: what the parent said about one finding (useful, already
-- knew, wrong) and the maintenance task made from it, if any.
-- Safe to run twice.
CREATE TABLE IF NOT EXISTS "home_checks" (
  "id" serial PRIMARY KEY,
  "household_id" integer NOT NULL REFERENCES "households"("id") ON DELETE CASCADE,
  "property_id" integer NOT NULL REFERENCES "properties"("id") ON DELETE CASCADE,
  "status" text NOT NULL DEFAULT 'taking',
  "problem" text,
  "model" text,
  "questions" jsonb NOT NULL DEFAULT '[]'::jsonb,
  "answers" jsonb NOT NULL DEFAULT '{}'::jsonb,
  "summary" jsonb,
  "compared_to_id" integer REFERENCES "home_checks"("id") ON DELETE SET NULL,
  "started_by" text NOT NULL,
  "work_at" timestamp with time zone,
  "created_at" timestamp with time zone NOT NULL DEFAULT now(),
  "finished_at" timestamp with time zone,
  CONSTRAINT "home_checks_status_known" CHECK ("status" IN ('taking', 'asking', 'questions', 'reviewing', 'done')),
  CONSTRAINT "home_checks_problem_length" CHECK ("problem" IS NULL OR char_length("problem") <= 40)
);
CREATE INDEX IF NOT EXISTS "home_checks_property_idx" ON "home_checks" ("household_id", "property_id", "created_at" DESC);

CREATE TABLE IF NOT EXISTS "home_check_photos" (
  "id" serial PRIMARY KEY,
  "check_id" integer NOT NULL REFERENCES "home_checks"("id") ON DELETE CASCADE,
  "shot" text NOT NULL,
  "width" integer NOT NULL,
  "height" integer NOT NULL,
  "image" bytea NOT NULL,
  "small" bytea NOT NULL,
  "review" jsonb,
  "review_problem" text,
  "created_at" timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT "home_check_photos_shot_length" CHECK (char_length("shot") BETWEEN 1 AND 40),
  CONSTRAINT "home_check_photos_size" CHECK ("width" BETWEEN 1 AND 2576 AND "height" BETWEEN 1 AND 2576),
  CONSTRAINT "home_check_photos_image_bytes" CHECK (octet_length("image") <= 4194304),
  CONSTRAINT "home_check_photos_small_bytes" CHECK (octet_length("small") <= 524288),
  CONSTRAINT "home_check_photos_problem_length" CHECK ("review_problem" IS NULL OR char_length("review_problem") <= 40)
);
CREATE INDEX IF NOT EXISTS "home_check_photos_check_idx" ON "home_check_photos" ("check_id", "id");

CREATE TABLE IF NOT EXISTS "home_check_marks" (
  "photo_id" integer NOT NULL REFERENCES "home_check_photos"("id") ON DELETE CASCADE,
  "finding" integer NOT NULL,
  "mark" text NOT NULL,
  "task_id" integer REFERENCES "maintenance_tasks"("id") ON DELETE SET NULL,
  "marked_at" timestamp with time zone NOT NULL DEFAULT now(),
  PRIMARY KEY ("photo_id", "finding"),
  CONSTRAINT "home_check_marks_mark_known" CHECK ("mark" IN ('useful', 'knew', 'wrong')),
  CONSTRAINT "home_check_marks_finding_range" CHECK ("finding" BETWEEN 0 AND 49)
);
