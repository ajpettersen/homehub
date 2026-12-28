-- The cartoon shows, kept so a parent can watch one again (the owner,
-- 2026-12-28: "are you able to give me a link to the news from this morning").
-- api-server lib/savedShows.ts, routes/savedShows.ts.
--
-- show_lines: the server's own copy of each line it made and cleared for the
-- news or a pregame show, by an opaque id the wall screen can name but not
-- choose. "audio" is 24 kHz 4-bit ADPCM (null: too long to keep). A line that
-- no saved show uses goes after "keep_until".
--
-- saved_shows: one row per show played to its end: who says what and when
-- ("timeline", words from show_lines), and what the stage needs. Fourteen
-- days, thirty per household. "removed_at": a parent deleted it, so playing it
-- again that day doesn't bring it back. "share_hash" is the SHA-256 of a share
-- link's token, never the token.
--
-- Until this is applied the shows play as before, nothing is saved and the
-- list says it isn't switched on yet. New tables, additive only. Safe to run
-- twice.
CREATE TABLE IF NOT EXISTS "show_lines" (
  "household_id" integer NOT NULL REFERENCES "households"("id") ON DELETE CASCADE,
  "line_id" text NOT NULL CHECK ("line_id" ~ '^[0-9a-f]{32}$'),
  "text" text NOT NULL CHECK (char_length("text") BETWEEN 1 AND 600),
  "audio" bytea CHECK (octet_length("audio") <= 262144),
  "samples" integer NOT NULL CHECK ("samples" >= 0),
  "keep_until" timestamp with time zone NOT NULL,
  "created_at" timestamp with time zone NOT NULL DEFAULT now(),
  PRIMARY KEY ("household_id", "line_id")
);
CREATE TABLE IF NOT EXISTS "saved_shows" (
  "id" serial PRIMARY KEY,
  "household_id" integer NOT NULL REFERENCES "households"("id") ON DELETE CASCADE,
  "show_key" text NOT NULL CHECK (char_length("show_key") BETWEEN 1 AND 80),
  "kind" text NOT NULL CHECK ("kind" IN ('news', 'game')),
  "day" date NOT NULL,
  "family_name" text,
  "font" text NOT NULL,
  "team" text,
  "sport" text NOT NULL,
  "starts_at" timestamp with time zone,
  "duration_ms" integer NOT NULL,
  "timeline" jsonb NOT NULL,
  "line_ids" text[] NOT NULL DEFAULT '{}',
  "audio_bytes" integer NOT NULL DEFAULT 0,
  "removed_at" timestamp with time zone,
  "share_hash" text CHECK (char_length("share_hash") = 64),
  "share_expires_at" timestamp with time zone,
  "created_at" timestamp with time zone NOT NULL DEFAULT now(),
  CHECK (("share_hash" IS NULL) = ("share_expires_at" IS NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS "saved_shows_household_key_idx" ON "saved_shows" ("household_id", "show_key");
CREATE UNIQUE INDEX IF NOT EXISTS "saved_shows_share_hash_idx" ON "saved_shows" ("share_hash");
CREATE INDEX IF NOT EXISTS "saved_shows_created_idx" ON "saved_shows" ("created_at");
CREATE INDEX IF NOT EXISTS "show_lines_keep_until_idx" ON "show_lines" ("keep_until");
