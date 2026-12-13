-- Rental turnovers (Properties → a cabin's "Guest stays & cleanings"): a
-- rental listing's calendar export (Airbnb, VRBO… any iCal link) tells
-- HomeHub when guests check in and out, and each guest stay gets a turnover
-- cleaning on its checkout day. Signed-in app only, never the wall screen.
-- New tables, additive only. Safe to run twice.

-- Per property: arrival and departure times (iCal exports are dates only),
-- the property's time zone, and the per-stay checklist (restock, linens…).
CREATE TABLE IF NOT EXISTS "rental_properties" (
  "property_id" integer PRIMARY KEY REFERENCES "properties"("id") ON DELETE CASCADE,
  "household_id" integer NOT NULL REFERENCES "households"("id") ON DELETE CASCADE,
  "check_in_time" text NOT NULL DEFAULT '16:00'
    CONSTRAINT "rental_properties_check_in_check" CHECK ("check_in_time" ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
  "check_out_time" text NOT NULL DEFAULT '11:00'
    CONSTRAINT "rental_properties_check_out_check" CHECK ("check_out_time" ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
  "time_zone" text NOT NULL DEFAULT 'UTC',
  "checklist" jsonb NOT NULL DEFAULT '[]'::jsonb,
  "updated_at" timestamp with time zone NOT NULL DEFAULT now()
);

-- A calendar export link. The link is a secret (anyone holding it sees the
-- bookings), so it is stored encrypted (AES-GCM, purpose
-- rental-calendar-link-v1) and never sent back to the browser; only its host
-- is kept in the clear, to show "airbnb.com".
CREATE TABLE IF NOT EXISTS "rental_calendars" (
  "id" serial PRIMARY KEY,
  "household_id" integer NOT NULL REFERENCES "households"("id") ON DELETE CASCADE,
  "property_id" integer NOT NULL REFERENCES "properties"("id") ON DELETE CASCADE,
  "label" text NOT NULL,
  "url_encrypted" text NOT NULL,
  "source_host" text NOT NULL,
  "last_synced_at" timestamp with time zone,
  "last_attempt_at" timestamp with time zone,
  "problem" text,
  "failing_since" timestamp with time zone,
  "created_at" timestamp with time zone NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS "rental_calendars_property_idx" ON "rental_calendars" ("property_id");

-- What a calendar said, kept to the minimum: dates, reserved or blocked, and
-- a hash of the event's UID to match it on the next read. Never the event's
-- title, description, reservation code, link or phone digits.
-- The turnover cleaning lives on the stay (due on check_out): a stay that
-- moves moves its cleaning; one that disappears is cancelled, and its
-- cleaning goes away unless it was already done.
CREATE TABLE IF NOT EXISTS "rental_stays" (
  "id" serial PRIMARY KEY,
  "household_id" integer NOT NULL REFERENCES "households"("id") ON DELETE CASCADE,
  "property_id" integer NOT NULL REFERENCES "properties"("id") ON DELETE CASCADE,
  "calendar_id" integer NOT NULL REFERENCES "rental_calendars"("id") ON DELETE CASCADE,
  "uid_hash" text NOT NULL,
  "kind" text NOT NULL CONSTRAINT "rental_stays_kind_check" CHECK ("kind" IN ('reserved', 'blocked')),
  "check_in" date NOT NULL,
  "check_out" date NOT NULL,
  "cancelled_at" timestamp with time zone,
  "cleaned_at" timestamp with time zone,
  "cleaned_by" text,
  "checklist_done" jsonb NOT NULL DEFAULT '[]'::jsonb,
  "created_at" timestamp with time zone NOT NULL DEFAULT now(),
  "updated_at" timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT "rental_stays_dates_check" CHECK ("check_out" >= "check_in"),
  CONSTRAINT "rental_stays_cleaned_by_check" CHECK ("cleaned_by" IS NULL OR length("cleaned_by") <= 60)
);
CREATE UNIQUE INDEX IF NOT EXISTS "rental_stays_calendar_uid_idx" ON "rental_stays" ("calendar_id", "uid_hash");
CREATE INDEX IF NOT EXISTS "rental_stays_property_checkout_idx" ON "rental_stays" ("property_id", "check_out");
