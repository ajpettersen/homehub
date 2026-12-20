-- AI usage and cost (api-server lib/aiUsage.ts, Settings → Advanced → AI usage
-- and cost). Additive only: one new table and one new column.
--
-- ai_usage_hourly: what the paid AI calls used, added up by the hour, per
-- provider, model and part of the app ("kiosk/voice", "ai/chat"). Numbers
-- only: never a household, a person, or anything asked or answered.
-- micro_usd is the estimated cost in millionths of a dollar at list price when
-- it was recorded; unpriced_calls are calls that had no price or no usage
-- report and were counted at $0. Rows older than 400 days are pruned.
--
-- parent_alert_settings.ai_usage: each admin parent's own switch for the phone
-- alert (Settings → Notifications → What to tell me → AI cost running high),
-- on by default. Only if 0121 is in. Before this runs the switch reads as on,
-- saving leaves it out, and nothing is recorded (so nothing is alerted).
-- Safe to run twice.

CREATE TABLE IF NOT EXISTS "ai_usage_hourly" (
  "hour" timestamp with time zone NOT NULL,
  "provider" text NOT NULL,
  "model" text NOT NULL,
  "feature" text NOT NULL,
  "calls" integer NOT NULL DEFAULT 0,
  "input_tokens" bigint NOT NULL DEFAULT 0,
  "cached_tokens" bigint NOT NULL DEFAULT 0,
  "output_tokens" bigint NOT NULL DEFAULT 0,
  "seconds" integer NOT NULL DEFAULT 0,
  "micro_usd" bigint NOT NULL DEFAULT 0,
  "unpriced_calls" integer NOT NULL DEFAULT 0,
  CONSTRAINT "ai_usage_hourly_hour_provider_model_feature_pk" PRIMARY KEY ("hour", "provider", "model", "feature")
);

DO $$
BEGIN
  IF to_regclass('public.parent_alert_settings') IS NOT NULL THEN
    ALTER TABLE "parent_alert_settings" ADD COLUMN IF NOT EXISTS "ai_usage" boolean NOT NULL DEFAULT true;
  END IF;
END $$;
