-- The household's playlists for the wall screen and voice (Settings → Music →
-- Playlists). A row is either a playlist a parent added by its Spotify link
-- (from any account, as long as Spotify shows it to HomeHub's account) or one
-- of the connected account's own playlists given spoken names. Whose it is
-- stays in spotify_playlist_tags (migration 0063), plus for_family here.
-- Stored only in HomeHub; nothing is written to Spotify.
CREATE TABLE IF NOT EXISTS "household_playlists" (
  "household_id" integer NOT NULL REFERENCES "households"("id") ON DELETE CASCADE,
  "playlist_id" text NOT NULL,
  -- true: added by link (not one of the connected account's own playlists).
  "added" boolean NOT NULL DEFAULT true,
  "name" text NOT NULL,
  "image_url" text,
  "track_count" integer,
  -- Spotify's display name for the playlist's owner. Settings only, never the wall screen.
  "owner_name" text,
  -- Whether Spotify shows HomeHub the playlist's songs (needed to leave out explicit ones).
  "songs_visible" boolean NOT NULL DEFAULT false,
  "for_family" boolean NOT NULL DEFAULT false,
  -- What people call it out loud ("Emily's workout", "dinner music").
  "spoken_names" jsonb NOT NULL DEFAULT '[]'::jsonb,
  "position" integer NOT NULL DEFAULT 0,
  "created_at" timestamp with time zone NOT NULL DEFAULT now(),
  "updated_at" timestamp with time zone NOT NULL DEFAULT now(),
  PRIMARY KEY ("household_id", "playlist_id"),
  CHECK ("playlist_id" ~ '^[A-Za-z0-9]{1,64}$'),
  CHECK (jsonb_typeof("spoken_names") = 'array')
);
