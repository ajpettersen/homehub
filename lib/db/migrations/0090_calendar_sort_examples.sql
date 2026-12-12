-- A parent's corrections teach future sorting (lib/calendarSorting.ts): for
-- rows sorted by a parent only, the event's title and calendar name are kept,
-- encrypted (AES-256-GCM, purpose "calendar-sort-examples-v1"), and shown to
-- the AI as labelled examples. AI-sorted rows never get one. Deleting the
-- correction ("Let AI sort it again") deletes the title with it. Additive.
ALTER TABLE "calendar_event_sorts" ADD COLUMN IF NOT EXISTS "example" text;
