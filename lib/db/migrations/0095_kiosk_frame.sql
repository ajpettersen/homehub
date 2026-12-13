-- The wall screen's picture frame (Settings → Wall screen → Picture frame):
-- one photo shown whole inside a warm mat, like a framed print. It comes up
-- after a while with no touch (idle_minutes, 0 = never) and/or during set
-- hours (schedule_on, days, frame_from, frame_until on the screen's own
-- clock; a span past midnight belongs to the day it starts). The photo is
-- its own, separate from the background in kiosk_photos, and lives here
-- rather than in the repo because the repo is public.
-- New table, additive only. Safe to run twice.
CREATE TABLE IF NOT EXISTS "kiosk_frames" (
  "household_id" integer PRIMARY KEY REFERENCES "households"("id") ON DELETE CASCADE,
  "idle_minutes" integer NOT NULL DEFAULT 0
    CONSTRAINT "kiosk_frames_idle_minutes_check" CHECK ("idle_minutes" IN (0, 1, 2, 5, 10, 15, 30, 60)),
  "schedule_on" boolean NOT NULL DEFAULT false,
  "days" integer NOT NULL DEFAULT 127
    CONSTRAINT "kiosk_frames_days_check" CHECK ("days" BETWEEN 1 AND 127),
  "frame_from" text NOT NULL DEFAULT '22:00'
    CONSTRAINT "kiosk_frames_from_check" CHECK ("frame_from" ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
  "frame_until" text NOT NULL DEFAULT '06:00'
    CONSTRAINT "kiosk_frames_until_check" CHECK ("frame_until" ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
  "mime_type" text,
  "photo" bytea,
  "photo_updated_at" timestamp with time zone,
  "updated_at" timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT "kiosk_frames_photo_check" CHECK (("photo" IS NULL) = ("mime_type" IS NULL) AND ("photo" IS NULL) = ("photo_updated_at" IS NULL))
);
