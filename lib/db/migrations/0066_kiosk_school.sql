-- School things on the wall screen (Settings → Calendar & weather): a named
-- recess time for the weather ("Brody's recess", 13:00) and the school lunch
-- menus to show on school-day mornings (public Nutrislice menu links).
CREATE TABLE IF NOT EXISTS "kiosk_school_settings" (
  "household_id" integer PRIMARY KEY REFERENCES "households"("id") ON DELETE CASCADE,
  "recess_label" text,
  "recess_time" text,
  "lunch_menus" jsonb NOT NULL DEFAULT '[]'::jsonb,
  "updated_at" timestamp with time zone NOT NULL DEFAULT now()
);
