-- Settings → "Not set up yet" suggestions that a person has hidden
-- (routes/settingsSuggestions.ts). One row per person and suggestion id; the
-- ids are a fixed list on the server, so a person has at most a dozen rows.
-- Nothing else is kept: what is or isn't set up is worked out each time.
-- New table, additive only. Safe to run twice.
CREATE TABLE IF NOT EXISTS "settings_suggestion_dismissals" (
  "household_id" integer NOT NULL REFERENCES "households"("id") ON DELETE CASCADE,
  "clerk_id" text NOT NULL,
  "suggestion" text NOT NULL
    CONSTRAINT "settings_suggestion_dismissals_suggestion_check" CHECK ("suggestion" ~ '^[a-z][a-z-]{1,39}$'),
  "dismissed_at" timestamp with time zone NOT NULL DEFAULT now(),
  PRIMARY KEY ("household_id", "clerk_id", "suggestion")
);
