-- Pregame shows for the wall screen's "Hype us up!" button (AJ, 2026-12-26:
-- "Could even be homie talking with someone else like a pregame show?",
-- "Harper could add the games in"). One row is one game of one of the
-- household's Sports teams: the start and an ordered list of lines, each
-- the host's ("host") or the co-host's ("cohost"). Written by a parent or the
-- owner's assistant through /api/game-shows (api-server routes/gameShows.ts,
-- lib/gameShows.ts); the paired home screen gets a game's lines only from
-- shortly before its start.
--
-- show_id is the writer's own id for the game, so sending the same show again
-- replaces it. team is the short name HomeHub uses ("Vikings"). Rows are
-- deleted two weeks after the game. No member ids.
--
-- Until this is applied every game has its usual script and /api/game-shows
-- answers 503. New table, additive only. Safe to run twice.
CREATE TABLE IF NOT EXISTS "game_shows" (
  "id" serial PRIMARY KEY,
  "household_id" integer NOT NULL REFERENCES "households"("id") ON DELETE CASCADE,
  "show_id" text NOT NULL CHECK (char_length("show_id") BETWEEN 1 AND 80),
  "team" text NOT NULL CHECK (char_length("team") BETWEEN 1 AND 40),
  "sport" text NOT NULL CHECK ("sport" IN ('basketball', 'football', 'hockey', 'baseball', 'soccer', 'other')),
  "starts_at" timestamp with time zone NOT NULL,
  "lines" jsonb NOT NULL CHECK (jsonb_typeof("lines") = 'array' AND jsonb_array_length("lines") BETWEEN 2 AND 24),
  "created_at" timestamp with time zone NOT NULL DEFAULT now(),
  "updated_at" timestamp with time zone NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS "game_shows_household_show_idx" ON "game_shows" ("household_id", "show_id");
CREATE INDEX IF NOT EXISTS "game_shows_household_start_idx" ON "game_shows" ("household_id", "starts_at");
