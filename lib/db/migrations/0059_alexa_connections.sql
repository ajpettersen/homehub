-- A household's Amazon Alexa sign-in, for playing music on its Echos from the
-- wall screen. The login (refresh token + Alexa cookies) is encrypted by the
-- API server (purpose "alexa-login-v1"); the Amazon password is never seen.
CREATE TABLE IF NOT EXISTS "alexa_connections" (
  "household_id" integer PRIMARY KEY REFERENCES "households"("id") ON DELETE CASCADE,
  "encrypted_login" text NOT NULL,
  "needs_reconnect" boolean NOT NULL DEFAULT false,
  "connected_by" text,
  "updated_at" timestamp with time zone NOT NULL DEFAULT now()
);
