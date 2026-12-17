-- Get-ready ideas from the calendar (api-server lib/calendarSuggestions.ts,
-- lib/calendarSuggestionsService.ts, routes/calendarSuggestions.ts). A
-- server job reads the family's events starting in the next two days and
-- asks a small model for at most three prep ideas per event ("Pack for the
-- cabin"). A parent sees them on Home → For you and taps to add one as a
-- chore or a to-do; nothing is created automatically. New tables and one
-- new column with a default: additive only. Safe to run twice.
--
-- calendar_suggestion_answers caches the model's answer per event content
-- (a hash of title, calendar name, all-day, length and who it's for), so a
-- weekly event is asked about once a month at most. Only the ideas are kept,
-- never the event's title.
CREATE TABLE IF NOT EXISTS "calendar_suggestion_answers" (
  "household_id" integer NOT NULL REFERENCES "households"("id") ON DELETE CASCADE,
  "answer_key" text NOT NULL
    CONSTRAINT "calendar_suggestion_answers_key_check" CHECK ("answer_key" ~ '^[0-9a-f]{32}$'),
  "ideas" jsonb NOT NULL DEFAULT '[]'::jsonb,
  "created_at" timestamp with time zone NOT NULL DEFAULT now(),
  PRIMARY KEY ("household_id", "answer_key")
);

-- One row per idea per event occurrence. "open" shows on Home; "added" and
-- "dismissed" never come back for that occurrence. The event's title is not
-- stored: Home reads it from the calendar feed, so a cancelled event's ideas
-- simply stop showing. Rows are deleted two weeks after the event.
CREATE TABLE IF NOT EXISTS "calendar_suggestions" (
  "id" serial PRIMARY KEY,
  "household_id" integer NOT NULL REFERENCES "households"("id") ON DELETE CASCADE,
  "event_key" text NOT NULL
    CONSTRAINT "calendar_suggestions_event_key_check" CHECK ("event_key" ~ '^[0-9a-f]{32}$'),
  "slot" smallint NOT NULL CONSTRAINT "calendar_suggestions_slot_check" CHECK ("slot" BETWEEN 0 AND 2),
  "title" text NOT NULL CONSTRAINT "calendar_suggestions_title_check" CHECK (char_length("title") BETWEEN 1 AND 60),
  "for_who" text NOT NULL CONSTRAINT "calendar_suggestions_for_check" CHECK ("for_who" IN ('kids', 'parents', 'everyone')),
  "member_ids" integer[] NOT NULL DEFAULT '{}',
  "due_date" date NOT NULL,
  "event_date" date NOT NULL,
  -- A timed event's start; null for all-day events.
  "event_at" timestamp with time zone,
  "state" text NOT NULL DEFAULT 'open'
    CONSTRAINT "calendar_suggestions_state_check" CHECK ("state" IN ('open', 'added', 'dismissed')),
  "added_as" text CONSTRAINT "calendar_suggestions_added_as_check" CHECK ("added_as" IN ('chore', 'todo')),
  -- What "Add" made, so Undo can take exactly that back.
  "created_chore_ids" integer[] NOT NULL DEFAULT '{}',
  "created_todo_id" integer,
  "acted_at" timestamp with time zone,
  "created_at" timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT "calendar_suggestions_event_slot_key" UNIQUE ("household_id", "event_key", "slot")
);
CREATE INDEX IF NOT EXISTS "calendar_suggestions_open_idx"
  ON "calendar_suggestions" ("household_id", "state", "event_date");

-- Settings → Notifications → What to tell me → "Get-ready ideas from the
-- calendar": on by default (the owner asked for it). Only if 0121 is in.
DO $$
BEGIN
  IF to_regclass('public.parent_alert_settings') IS NOT NULL THEN
    ALTER TABLE "parent_alert_settings" ADD COLUMN IF NOT EXISTS "calendar_ideas" boolean NOT NULL DEFAULT true;
  END IF;
END $$;
