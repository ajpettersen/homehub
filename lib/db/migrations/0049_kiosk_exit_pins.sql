CREATE TABLE IF NOT EXISTS "kiosk_exit_pins" (
  "household_id" integer PRIMARY KEY REFERENCES "households"("id") ON DELETE CASCADE,
  "pin_hash" text NOT NULL,
  "updated_at" timestamp with time zone NOT NULL DEFAULT now()
);
