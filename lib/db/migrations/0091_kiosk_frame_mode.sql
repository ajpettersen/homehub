-- Frame mode (Settings → Wall screen → Frame mode): on a schedule the wall
-- screen shows one photo in a white mat, like a framed picture, instead of
-- the dashboard. Two tables so reading the schedule never pulls the photo.
CREATE TABLE IF NOT EXISTS "kiosk_frame_settings" (
  "household_id" integer PRIMARY KEY REFERENCES "households"("id") ON DELETE CASCADE,
  "enabled" boolean NOT NULL DEFAULT false,
  "days" integer NOT NULL DEFAULT 127,
  "frame_from" text NOT NULL DEFAULT '22:00',
  "frame_until" text NOT NULL DEFAULT '06:00',
  "updated_at" timestamp with time zone NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS "kiosk_frame_photos" (
  "household_id" integer PRIMARY KEY REFERENCES "households"("id") ON DELETE CASCADE,
  "mime_type" text NOT NULL,
  "bytes" bytea NOT NULL,
  "updated_at" timestamp with time zone NOT NULL DEFAULT now()
);
