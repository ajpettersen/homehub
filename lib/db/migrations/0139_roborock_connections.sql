-- Roborock robot vacuums (Settings → Home & devices → Roborock). Additive only.
-- One row per household: the sealed login (Roborock's user data and token, the
-- home id, each vacuum's id, name and local key, and room names), encrypted by
-- the API server with the purpose "roborock-login-v1". Never a password, a
-- code or a map.
CREATE TABLE IF NOT EXISTS "roborock_connections" (
  "household_id" integer PRIMARY KEY REFERENCES "households"("id") ON DELETE CASCADE,
  "encrypted_login" text NOT NULL,
  "needs_reconnect" boolean NOT NULL DEFAULT false,
  "connected_by" text,
  "created_at" timestamp with time zone NOT NULL DEFAULT now(),
  "updated_at" timestamp with time zone NOT NULL DEFAULT now()
);
