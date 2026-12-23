-- Homie learns on its own (the owner, 2026-12-23: "Voice still not good, can
-- it be self learning?"). When the wall screen's AI step can't tell what was
-- asked ("didn't catch that") and what's said in the follow-up listen right
-- after it, on the same screen within 45 seconds, works, the first wording is
-- kept as meaning the second. Said again later (with the wake name or a tap),
-- the first wording runs the second through the usual patterns, AI step and
-- checks (api-server lib/voiceLearned.ts, lib/voiceLearnedStore.ts). Parents
-- see and delete them in Settings → Voice → What Homie learned.
--
-- This is the only place HomeHub keeps words someone said to the wall
-- screen. Both wordings are sealed together (AES-GCM, purpose
-- voice-learned-phrases-v1, bound to the household and the row's key);
-- phrase_key is an HMAC (SESSION_SECRET) of the household and the first
-- wording, cleaned up, never a plain hash. No member id: nothing says who
-- said it. At most 20 new a day and 200 kept per household; one unused for
-- 90 days is deleted. `kind` is how the meaning ran when it was learned (a
-- free pattern, an AI action, or an AI answer): only patterns and actions
-- are shown to the AI step as examples.
--
-- New table, additive only. Safe to run twice.
CREATE TABLE IF NOT EXISTS "voice_learned_phrases" (
  "id" serial PRIMARY KEY,
  "household_id" integer NOT NULL REFERENCES "households"("id") ON DELETE CASCADE,
  "phrase_key" text NOT NULL,
  "sealed" text NOT NULL,
  "kind" text NOT NULL DEFAULT 'answer' CHECK ("kind" IN ('pattern', 'action', 'answer')),
  "uses" integer NOT NULL DEFAULT 0,
  "created_at" timestamp with time zone NOT NULL DEFAULT now(),
  "last_used_at" timestamp with time zone
);
CREATE UNIQUE INDEX IF NOT EXISTS "voice_learned_phrases_key_idx" ON "voice_learned_phrases" ("household_id", "phrase_key");
CREATE INDEX IF NOT EXISTS "voice_learned_phrases_household_idx" ON "voice_learned_phrases" ("household_id", "created_at");
