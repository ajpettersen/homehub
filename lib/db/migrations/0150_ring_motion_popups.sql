-- Wall screen motion pop-ups (2026-12-23): which Ring cameras pop up on the
-- wall screen when they see motion. Only cameras already allowed on the wall
-- screen; none until a household admin turns one on in Settings → Ring.
-- Before this is applied, Settings hides the switch, saving one answers 503
-- and no motion pops up (rings still do). Safe to run twice.
CREATE TABLE IF NOT EXISTS "ring_motion_popups" (
  "household_id" integer NOT NULL REFERENCES "households"("id") ON DELETE CASCADE,
  "camera_key" text NOT NULL REFERENCES "ring_cameras"("camera_key") ON DELETE CASCADE,
  "created_at" timestamp with time zone NOT NULL DEFAULT now(),
  PRIMARY KEY ("household_id", "camera_key")
);
