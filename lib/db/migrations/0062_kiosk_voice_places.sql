-- Where "play X" goes from the wall screen when nobody names a room and
-- nothing is playing (Settings → Voice). A Sonos room or Spotify speaker name,
-- or "Everywhere"; matched loosely at play time, so renaming ids doesn't matter.
CREATE TABLE IF NOT EXISTS "kiosk_voice_places" (
  "household_id" integer PRIMARY KEY REFERENCES "households"("id") ON DELETE CASCADE,
  "default_place" text,
  "updated_at" timestamp with time zone NOT NULL DEFAULT now()
);
