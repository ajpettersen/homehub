-- Ring live view: which cameras the wall screen may show, and what the
-- family calls them. A camera is off the wall screen until a household
-- admin turns it on. "camera_key" is a random id the browser uses; Ring's
-- own id never leaves the server.
CREATE TABLE IF NOT EXISTS "ring_cameras" (
  "household_id" integer NOT NULL REFERENCES "households"("id") ON DELETE CASCADE,
  "ring_device_id" text NOT NULL,
  "camera_key" text NOT NULL UNIQUE,
  "name" text NOT NULL,
  "kind" text NOT NULL,
  "spoken_name" text,
  "on_wall_screen" boolean NOT NULL DEFAULT false,
  "created_at" timestamp with time zone NOT NULL DEFAULT now(),
  "updated_at" timestamp with time zone NOT NULL DEFAULT now(),
  PRIMARY KEY ("household_id", "ring_device_id")
);

-- How many live views the wall screen may open in a day (no row = 40).
CREATE TABLE IF NOT EXISTS "ring_wall_settings" (
  "household_id" integer PRIMARY KEY REFERENCES "households"("id") ON DELETE CASCADE,
  "daily_views" integer NOT NULL DEFAULT 40,
  "updated_at" timestamp with time zone NOT NULL DEFAULT now()
);
