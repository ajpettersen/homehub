-- The household's colour theme (Settings → Look & feel), shared by the app and
-- the wall screen. No row means the default theme.
CREATE TABLE IF NOT EXISTS "household_themes" (
  "household_id" integer PRIMARY KEY REFERENCES "households"("id") ON DELETE CASCADE,
  "theme" text NOT NULL,
  "updated_at" timestamp with time zone NOT NULL DEFAULT now()
);
