-- Taught voices for the wall screen's wake name (Settings → Voice → Teach
-- Homie a voice). A parent records a family member saying the name; the
-- browser turns each recording into numbers (not audio, but a weak
-- voiceprint: a rough version of the word could be rebuilt from them) and
-- only those are sent here, encrypted at rest
-- (AES-GCM, key purpose wake-voice-templates-v1) and bound to the household.
-- No audio is ever stored. Deleting the member deletes the voice.
-- New table, additive only. Safe to run twice.
CREATE TABLE IF NOT EXISTS "wake_voices" (
  "family_member_id" integer PRIMARY KEY,
  "household_id" integer NOT NULL REFERENCES "households"("id") ON DELETE CASCADE,
  -- The wake name the recordings say; they're used only while it's still the name.
  "wake_name" text NOT NULL,
  "takes" smallint NOT NULL CONSTRAINT "wake_voices_takes_check" CHECK ("takes" BETWEEN 1 AND 8),
  "sealed" text NOT NULL,
  "created_at" timestamp with time zone NOT NULL DEFAULT now(),
  "updated_at" timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT "wake_voices_member_fk" FOREIGN KEY ("family_member_id", "household_id")
    REFERENCES "family_members"("id", "household_id") ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS "wake_voices_household_idx" ON "wake_voices" ("household_id");
