-- Whether the parent who connected ecobee allowed HomeHub to change the
-- temperature (asked ecobee for smartWrite). Existing connections stay read-only.
ALTER TABLE "ecobee_connections" ADD COLUMN IF NOT EXISTS "allow_changes" boolean NOT NULL DEFAULT false;
