-- Whose each household Spotify playlist is (Settings → Wall Screen → Playlists),
-- so the wall screen can show "Holden's", "Daphne's"… Stored only here, never
-- written to Spotify. A playlist may belong to more than one person.
CREATE TABLE IF NOT EXISTS "spotify_playlist_tags" (
  "household_id" integer NOT NULL REFERENCES "households"("id") ON DELETE CASCADE,
  "playlist_id" text NOT NULL,
  "family_member_id" integer NOT NULL,
  "created_at" timestamp with time zone NOT NULL DEFAULT now(),
  PRIMARY KEY ("household_id", "playlist_id", "family_member_id"),
  -- The person must be in the same household.
  FOREIGN KEY ("family_member_id", "household_id") REFERENCES "family_members"("id", "household_id") ON DELETE CASCADE
);
