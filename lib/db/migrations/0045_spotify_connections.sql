CREATE TABLE IF NOT EXISTS "spotify_connections" (
  "household_id" integer PRIMARY KEY REFERENCES "households"("id") ON DELETE CASCADE,
  "spotify_user_id" text NOT NULL,
  "display_name" text,
  "encrypted_refresh_token" text NOT NULL,
  "scopes" text NOT NULL DEFAULT '',
  "needs_reconnect" boolean NOT NULL DEFAULT false,
  "connected_by" text,
  "updated_at" timestamp with time zone NOT NULL DEFAULT now()
);
