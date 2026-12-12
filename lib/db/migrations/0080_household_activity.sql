-- Home → Activity: a household's recent "who did what" (Holden added 3 items
-- to Groceries, Brody did "Feed the dog"). Rows are short structured facts,
-- never transcripts or free text beyond a title the household already
-- stored elsewhere. Kept about 30 days (pruned by the app). Additive only;
-- safe to run twice.
CREATE TABLE IF NOT EXISTS "household_activity" (
  "id" serial PRIMARY KEY,
  "household_id" integer NOT NULL REFERENCES "households"("id") ON DELETE CASCADE,
  "kind" text NOT NULL,
  -- Who did it: a family member when known, else a short label ("Wall screen").
  "actor_member_id" integer REFERENCES "family_members"("id") ON DELETE SET NULL,
  "actor_label" text,
  -- Whom it was about, when that's someone else (a parent gave Brody points).
  "subject_member_id" integer REFERENCES "family_members"("id") ON DELETE SET NULL,
  "count" integer NOT NULL DEFAULT 1,
  "target" text,
  "detail" text,
  "link" text,
  -- 'everyone' in the family, or 'adults' only (money, points, kids' asks).
  "audience" text NOT NULL DEFAULT 'everyone',
  -- Repeats with the same key within a short window become one row ("3 items").
  "group_key" text,
  "created_at" timestamp with time zone NOT NULL DEFAULT now(),
  "updated_at" timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT "household_activity_audience_check" CHECK ("audience" IN ('everyone', 'adults')),
  CONSTRAINT "household_activity_count_check" CHECK ("count" >= 1),
  CONSTRAINT "household_activity_link_check" CHECK ("link" IS NULL OR "link" ~ '^/[A-Za-z0-9/_?=&.-]*$'),
  CONSTRAINT "household_activity_text_check" CHECK (
    char_length(coalesce("target", '')) <= 120 AND char_length(coalesce("detail", '')) <= 120
    AND char_length(coalesce("actor_label", '')) <= 40 AND char_length("kind") <= 40
  )
);
CREATE INDEX IF NOT EXISTS "household_activity_recent"
  ON "household_activity" ("household_id", "updated_at" DESC);
CREATE INDEX IF NOT EXISTS "household_activity_group"
  ON "household_activity" ("household_id", "group_key", "updated_at" DESC) WHERE "group_key" IS NOT NULL;

-- When each signed-in account last looked, for the unread dot.
CREATE TABLE IF NOT EXISTS "household_activity_reads" (
  "household_id" integer NOT NULL REFERENCES "households"("id") ON DELETE CASCADE,
  "clerk_id" text NOT NULL,
  "read_at" timestamp with time zone NOT NULL DEFAULT now(),
  PRIMARY KEY ("household_id", "clerk_id")
);
