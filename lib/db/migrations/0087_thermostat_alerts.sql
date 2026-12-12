-- Thermostat alerts and the wall screen's thermostat pick (Settings → Thermostats).
-- A thermostat is named by HomeHub's key for it (an HMAC of the provider's
-- device id, never the id itself). Limits are stored in °F.
CREATE TABLE IF NOT EXISTS "thermostat_settings" (
  "household_id" integer NOT NULL REFERENCES "households"("id") ON DELETE CASCADE,
  "thermostat_key" text NOT NULL,
  "show_on_wall" boolean NOT NULL DEFAULT false,
  "alerts_enabled" boolean NOT NULL DEFAULT true,
  "low_limit_f" real,
  "high_limit_f" real,
  "updated_by" text,
  "updated_at" timestamp with time zone NOT NULL DEFAULT now(),
  PRIMARY KEY ("household_id", "thermostat_key"),
  CONSTRAINT "thermostat_settings_key_check" CHECK ("thermostat_key" ~ '^[A-Za-z0-9_-]{22}$'),
  CONSTRAINT "thermostat_settings_limits_check" CHECK (
    ("low_limit_f" IS NULL OR "low_limit_f" BETWEEN 35 AND 75)
    AND ("high_limit_f" IS NULL OR "high_limit_f" BETWEEN 65 AND 100)
  )
);

-- One row per alert raised. Active while cleared_at is null; at most one
-- active alert per thermostat and kind.
CREATE TABLE IF NOT EXISTS "thermostat_alerts" (
  "id" serial PRIMARY KEY,
  "household_id" integer NOT NULL REFERENCES "households"("id") ON DELETE CASCADE,
  "thermostat_key" text NOT NULL,
  "kind" text NOT NULL,
  "name" text NOT NULL,
  "place" text NOT NULL,
  "temperature_f" real,
  "limit_f" real,
  "started_at" timestamp with time zone NOT NULL DEFAULT now(),
  "cleared_at" timestamp with time zone,
  CONSTRAINT "thermostat_alerts_kind_check" CHECK ("kind" IN ('low', 'high', 'offline')),
  CONSTRAINT "thermostat_alerts_text_check" CHECK (char_length("name") <= 60 AND char_length("place") <= 60)
);
CREATE UNIQUE INDEX IF NOT EXISTS "thermostat_alerts_active_idx"
  ON "thermostat_alerts" ("household_id", "thermostat_key", "kind") WHERE "cleared_at" IS NULL;
