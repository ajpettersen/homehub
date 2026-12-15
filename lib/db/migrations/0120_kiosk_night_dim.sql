-- Dimming the wall tablet's screen at night (Settings → Wall screen → Dim at
-- night; lib/kioskNightDim.ts). While the night clock is up, the wall screen
-- app (11 and later) turns the backlight down to `level` percent; the page
-- tells it when. No row means on, at 8%. New table, additive only. Safe to
-- run twice. Until it's applied the server reads the defaults and saving says
-- it needs this.
CREATE TABLE IF NOT EXISTS "kiosk_night_dim_settings" (
  "household_id" integer PRIMARY KEY REFERENCES "households"("id") ON DELETE CASCADE,
  "enabled" boolean NOT NULL DEFAULT true,
  "level" integer NOT NULL DEFAULT 8 CHECK ("level" BETWEEN 1 AND 30),
  "updated_at" timestamp with time zone NOT NULL DEFAULT now()
);
