-- When the wall screen is light or dark (Settings → Wall screen → Light & dark).
-- "auto" keeps the old behaviour: dark from sunset to sunrise.
CREATE TABLE IF NOT EXISTS "kiosk_display_settings" (
  "household_id" integer PRIMARY KEY REFERENCES "households"("id") ON DELETE CASCADE,
  "theme_mode" text NOT NULL DEFAULT 'auto',
  "dark_from" text,
  "dark_until" text,
  "updated_at" timestamp with time zone NOT NULL DEFAULT now()
);
