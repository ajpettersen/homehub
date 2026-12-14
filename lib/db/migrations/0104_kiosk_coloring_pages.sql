-- Coloring pages at the wall screen (Kids → Coloring, lib/coloringPages.ts).
-- A parent turns them on and picks a daily limit in Settings → Wall screen →
-- Coloring pages (off until then). Each page made is kept for 24 hours so it
-- can be printed again, then deleted; only the picture is stored, never what
-- the kid asked for.
-- New tables, additive only. Safe to run twice.
CREATE TABLE IF NOT EXISTS "kiosk_coloring_settings" (
  "household_id" integer PRIMARY KEY REFERENCES "households"("id") ON DELETE CASCADE,
  "enabled" boolean NOT NULL DEFAULT false,
  "daily_limit" integer NOT NULL DEFAULT 10
    CONSTRAINT "kiosk_coloring_settings_daily_limit_check" CHECK ("daily_limit" BETWEEN 1 AND 30),
  "updated_at" timestamp with time zone NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS "kiosk_coloring_pages" (
  -- A random 32-character hex id: the page's address, unguessable.
  "id" text PRIMARY KEY CONSTRAINT "kiosk_coloring_pages_id_check" CHECK ("id" ~ '^[0-9a-f]{32}$'),
  "household_id" integer NOT NULL REFERENCES "households"("id") ON DELETE CASCADE,
  "png" bytea NOT NULL,
  "created_at" timestamp with time zone NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS "kiosk_coloring_pages_household_created_idx"
  ON "kiosk_coloring_pages" ("household_id", "created_at" DESC);

-- Pages made per household per local day, against the daily limit. Kept in
-- the database so a deploy doesn't hand out a fresh allowance. Rows older
-- than a few days are deleted with the pages.
CREATE TABLE IF NOT EXISTS "kiosk_coloring_usage" (
  "household_id" integer NOT NULL REFERENCES "households"("id") ON DELETE CASCADE,
  "day" date NOT NULL,
  "count" integer NOT NULL DEFAULT 0,
  PRIMARY KEY ("household_id", "day")
);
