-- The wall screen's family message board (lib/kioskNotes.ts): short notes
-- anyone at the screen leaves for everyone. member_id null means "Someone".
-- Notes are deleted after 7 days; the screen shows the newest 12. A household
-- admin can delete notes, clear the board or switch it off in the app
-- (kiosk_notes_settings; no row means on). Additive.
CREATE TABLE IF NOT EXISTS "kiosk_notes" (
  "id" serial PRIMARY KEY,
  "household_id" integer NOT NULL REFERENCES "households"("id") ON DELETE CASCADE,
  "member_id" integer,
  "text" text NOT NULL,
  "created_at" timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT "kiosk_notes_member_household_fk" FOREIGN KEY ("member_id", "household_id")
    REFERENCES "family_members"("id", "household_id") ON DELETE CASCADE,
  CONSTRAINT "kiosk_notes_text_length" CHECK (char_length("text") BETWEEN 1 AND 80)
);
CREATE INDEX IF NOT EXISTS "kiosk_notes_household_created_idx" ON "kiosk_notes" ("household_id", "created_at");

CREATE TABLE IF NOT EXISTS "kiosk_notes_settings" (
  "household_id" integer PRIMARY KEY REFERENCES "households"("id") ON DELETE CASCADE,
  "enabled" boolean NOT NULL DEFAULT true,
  "updated_at" timestamp with time zone NOT NULL DEFAULT now()
);
