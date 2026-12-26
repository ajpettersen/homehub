-- Bambu Lab 3D printer, watched only (Settings → Home & devices → 3D printer;
-- api-server lib/printerRules.ts and lib/printerStore.ts). The wall tablet's
-- app reads the printer over the home Wi-Fi; HomeHub never sends it a command.
-- Additive: two new tables and one new column. Safe to run twice.
--
-- printer_connections: one per household. The printer's access code, with its
-- serial number and home-network address once known, in one sealed blob
-- (purpose "bambu-printer-access-v1"); never sent to a browser.
-- printer_status: the latest reading, and when this print started, finished,
-- failed or needed help (what the phone alerts and the wall screen need).
-- Nothing older is kept.
CREATE TABLE IF NOT EXISTS "printer_connections" (
  "household_id" integer PRIMARY KEY REFERENCES "households"("id") ON DELETE CASCADE,
  "encrypted_login" text NOT NULL,
  "version" text NOT NULL,
  "code_refused" boolean NOT NULL DEFAULT false,
  "connected_by" text,
  "created_at" timestamp with time zone NOT NULL DEFAULT now(),
  "updated_at" timestamp with time zone NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS "printer_status" (
  "household_id" integer PRIMARY KEY REFERENCES "printer_connections"("household_id") ON DELETE CASCADE,
  "link" text NOT NULL,
  "reported_at" timestamp with time zone NOT NULL,
  "state" text,
  "state_at" timestamp with time zone,
  "percent" integer,
  "minutes_left" integer,
  "layer" integer,
  "layers" integer,
  "problem" text,
  "print_name" text,
  "job_key" text,
  "job_started_at" timestamp with time zone,
  "job_ended_at" timestamp with time zone,
  "finished_at" timestamp with time zone,
  "failed_at" timestamp with time zone,
  "help_at" timestamp with time zone
);

-- parent_alert_settings.printer: each parent's own switch for the phone alerts
-- (Settings → Notifications → What to tell me → 3D printer), on by default.
-- Before this runs the switch reads as on and saving leaves it out.
DO $$
BEGIN
  IF to_regclass('public.parent_alert_settings') IS NOT NULL THEN
    ALTER TABLE "parent_alert_settings" ADD COLUMN IF NOT EXISTS "printer" boolean NOT NULL DEFAULT true;
  END IF;
END $$;
