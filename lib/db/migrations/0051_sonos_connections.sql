-- Sonos Control API login for the wall screen's Rooms (additive; numbered 0051
-- because 0050 is taken by kiosk_music_settings in the Spotify search change).
CREATE TABLE IF NOT EXISTS "sonos_connections" (
  "household_id" integer PRIMARY KEY REFERENCES "households"("id") ON DELETE CASCADE,
  "sonos_household_id" text NOT NULL,
  "encrypted_refresh_token" text NOT NULL,
  "needs_reconnect" boolean NOT NULL DEFAULT false,
  "connected_by" text,
  "updated_at" timestamp with time zone NOT NULL DEFAULT now()
);
