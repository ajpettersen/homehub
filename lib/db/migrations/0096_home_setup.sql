-- Quick setup for home maintenance and kids' chores (/home-setup): the
-- answers a parent gave, kept so the questions can be reviewed and rerun, and
-- the last "Add" request's result, so a retry after a lost response returns
-- the same answer instead of adding again. One row per household and part
-- ("home:<propertyId>" or "kids"). Additive only. Safe to run twice.
CREATE TABLE IF NOT EXISTS "home_setup_answers" (
  "household_id" integer NOT NULL REFERENCES "households"("id") ON DELETE CASCADE,
  "part" text NOT NULL,
  "answers" jsonb NOT NULL DEFAULT '{}'::jsonb,
  "updated_by" text,
  "updated_at" timestamp with time zone NOT NULL DEFAULT now(),
  "added_at" timestamp with time zone,
  "last_add_request_id" text,
  "last_add_result" jsonb,
  PRIMARY KEY ("household_id", "part"),
  CONSTRAINT "home_setup_answers_part_check" CHECK ("part" ~ '^(kids|home:[0-9]{1,10})$')
);
