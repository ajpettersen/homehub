-- The gym screen's own settings (Settings → Wall screen → Screens, a screen
-- whose role is "workout"): an unlock PIN and the Sonos rooms it plays in.
--
-- - pin_hash: a scrypt hash of a 4-digit PIN (api-server lib/passwords.ts),
--   never the PIN. Its own PIN, separate from the household's exit PIN
--   (kiosk_exit_pins), with its own wrong-try counter in memory. No PIN:
--   the screen works unlocked, as before.
-- - music_room_ids / music_room_names: the Sonos rooms (player ids) this
--   screen plays music in and controls, played together as one group (at most
--   8, e.g. "Sport Court" and "Sport Court 2"). The names are the ones Sonos
--   gave the rooms when a parent ticked them, for when Sonos doesn't answer.
--   The screen never names a room itself; the server reads this row for every
--   gym music request.
--
-- One row per screen, removed with the screen: removing a screen in Settings
-- deletes its row (the screen row itself is only marked removed), and the
-- foreign key takes it with the screen row or the household. A screen
-- switched to Home keeps its row, unused, so switching it back never leaves
-- the workouts without their PIN. Before this is applied the gym screen works
-- as it did (no lock, no music) and saving these settings answers 503.
-- New table, additive only. Safe to run twice.
CREATE TABLE IF NOT EXISTS "kiosk_gym_settings" (
  "screen_id" text PRIMARY KEY REFERENCES "kiosk_screens"("id") ON DELETE CASCADE,
  "household_id" integer NOT NULL REFERENCES "households"("id") ON DELETE CASCADE,
  "pin_hash" text,
  "music_room_ids" text[]
    CONSTRAINT "kiosk_gym_settings_music_room_ids_check" CHECK ("music_room_ids" IS NULL OR (
      cardinality("music_room_ids") BETWEEN 1 AND 8
      AND array_position("music_room_ids", NULL) IS NULL
      AND char_length(array_to_string("music_room_ids", '')) <= 1024)),
  "music_room_names" text[]
    CONSTRAINT "kiosk_gym_settings_music_room_names_check" CHECK ("music_room_names" IS NULL OR (
      array_position("music_room_names", NULL) IS NULL
      AND char_length(array_to_string("music_room_names", '')) <= 800)),
  "updated_at" timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT "kiosk_gym_settings_music_check" CHECK (
    ("music_room_ids" IS NULL) = ("music_room_names" IS NULL)
    AND ("music_room_ids" IS NULL OR cardinality("music_room_ids") = cardinality("music_room_names")))
);
CREATE INDEX IF NOT EXISTS "kiosk_gym_settings_household_idx" ON "kiosk_gym_settings" ("household_id");
