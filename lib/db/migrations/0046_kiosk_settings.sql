CREATE TABLE IF NOT EXISTS "kiosk_settings" (
  "household_id" integer PRIMARY KEY REFERENCES "households"("id") ON DELETE CASCADE,
  "background" text NOT NULL DEFAULT 'sky',
  "updated_at" timestamp with time zone NOT NULL DEFAULT now()
);
