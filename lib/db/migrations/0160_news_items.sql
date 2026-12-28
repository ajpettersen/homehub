-- News a parent or the owner's assistant sends in for the wall screen's family
-- news (the owner, 2026-12-27: "should check results of boys basketball for
-- now and any scores they can see moving forward", "Harper could do this").
-- One row is one short item for one day: a kid's result, a school note, local
-- news or a team's score, in one or two sentences. Written through
-- /api/news-items (api-server routes/newsItems.ts, lib/newsItems.ts); the
-- paired home screen gets only today's words, never the source.
--
-- item_id is the writer's own id, so sending the same item again replaces it.
-- kid is a child's first name, for a cheer after their own result. Rows are
-- deleted a week after their day. No member ids.
--
-- Until this is applied the news plays without them and /api/news-items
-- answers 503. New table, additive only. Safe to run twice.
CREATE TABLE IF NOT EXISTS "news_items" (
  "id" serial PRIMARY KEY,
  "household_id" integer NOT NULL REFERENCES "households"("id") ON DELETE CASCADE,
  "item_id" text NOT NULL CHECK (char_length("item_id") BETWEEN 1 AND 80),
  "day" date NOT NULL,
  "kind" text NOT NULL CHECK ("kind" IN ('score', 'school', 'local', 'team')),
  "text" jsonb NOT NULL CHECK (jsonb_typeof("text") = 'array' AND jsonb_array_length("text") BETWEEN 1 AND 2),
  "kid" text CHECK (char_length("kid") BETWEEN 1 AND 40),
  "outcome" text CHECK ("outcome" IN ('win', 'loss', 'tie')),
  "source_name" text CHECK (char_length("source_name") BETWEEN 1 AND 80),
  "source_url" text CHECK (char_length("source_url") BETWEEN 1 AND 500),
  "created_at" timestamp with time zone NOT NULL DEFAULT now(),
  "updated_at" timestamp with time zone NOT NULL DEFAULT now(),
  CHECK ("kind" = 'score' OR ("kid" IS NULL AND "outcome" IS NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS "news_items_household_item_idx" ON "news_items" ("household_id", "item_id");
CREATE INDEX IF NOT EXISTS "news_items_household_day_idx" ON "news_items" ("household_id", "day");
