-- The wall screen's picture frame (Settings → Wall screen → Picture frame):
-- after a while with no touch, the screen fades to one photo in a white mat.
-- idle_minutes 0 means off. The photo is separate from the background photo.
CREATE TABLE IF NOT EXISTS "kiosk_frame_settings" (
  "household_id" integer PRIMARY KEY REFERENCES "households"("id") ON DELETE CASCADE,
  "idle_minutes" integer NOT NULL DEFAULT 0 CHECK ("idle_minutes" BETWEEN 0 AND 240),
  "mime_type" text,
  "photo" bytea,
  "photo_updated_at" timestamp with time zone,
  "updated_at" timestamp with time zone NOT NULL DEFAULT now()
);
