-- The wall screen's wake word (Settings → Voice). Off until a household admin turns it on.
CREATE TABLE IF NOT EXISTS "kiosk_wake_settings" (
  "household_id" integer PRIMARY KEY REFERENCES "households"("id") ON DELETE CASCADE,
  "enabled" boolean NOT NULL DEFAULT false,
  "wake_name" text,
  "sensitivity" smallint NOT NULL DEFAULT 5,
  "quiet_start" text,
  "quiet_end" text,
  "updated_at" timestamp with time zone NOT NULL DEFAULT now()
);
