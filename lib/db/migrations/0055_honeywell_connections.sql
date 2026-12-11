CREATE TABLE IF NOT EXISTS "honeywell_connections" (
  "household_id" integer PRIMARY KEY REFERENCES "households"("id") ON DELETE CASCADE,
  "encrypted_refresh_token" text NOT NULL,
  "needs_reconnect" boolean NOT NULL DEFAULT false,
  "connected_by" text,
  "updated_at" timestamp with time zone NOT NULL DEFAULT now()
);
