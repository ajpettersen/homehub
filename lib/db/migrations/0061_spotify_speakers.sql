-- Spotify Connect ids of the household's speakers (Sonos rooms, Echos…), as Spotify last listed them.
-- An idle Sonos room drops out of Spotify's list; its old id still lets HomeHub reach it after a restart.
-- Names and ids only: no tokens, nothing about what played.
CREATE TABLE IF NOT EXISTS "spotify_speakers" (
  "household_id" integer NOT NULL REFERENCES "households"("id") ON DELETE CASCADE,
  "spotify_id" text NOT NULL,
  "name" text NOT NULL,
  "type" text NOT NULL DEFAULT '',
  "seen_at" timestamp with time zone NOT NULL DEFAULT now(),
  PRIMARY KEY ("household_id", "spotify_id")
);
