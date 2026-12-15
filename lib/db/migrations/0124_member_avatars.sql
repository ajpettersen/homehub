-- A family member's photo avatar (People → Your family → photos). A parent
-- picks a family photo; faces are found and cropped in their browser, and
-- only each person's small square crop (at most 512 px, WebP or JPEG,
-- re-encoded in the browser and stripped of metadata again on the server)
-- comes here. The whole photo is never uploaded. Kept in the database, not
-- the repo, because the repo is public and these are the kids' faces.
-- Served only through signed-in routes and the paired wall screen
-- (/api/family-members/:id/avatar, /api/kiosk/avatars/:memberId), never a
-- public URL. Deleting the member deletes the photo.
-- New table, additive only. Safe to run twice.
CREATE TABLE IF NOT EXISTS "member_avatars" (
  "family_member_id" integer PRIMARY KEY,
  "household_id" integer NOT NULL REFERENCES "households"("id") ON DELETE CASCADE,
  "mime_type" text NOT NULL
    CONSTRAINT "member_avatars_mime_type_check" CHECK ("mime_type" IN ('image/webp', 'image/jpeg')),
  "bytes" bytea NOT NULL
    CONSTRAINT "member_avatars_bytes_check" CHECK (octet_length("bytes") BETWEEN 1 AND 262144),
  "updated_at" timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT "member_avatars_member_fk" FOREIGN KEY ("family_member_id", "household_id")
    REFERENCES "family_members"("id", "household_id") ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS "member_avatars_household_idx" ON "member_avatars" ("household_id");
