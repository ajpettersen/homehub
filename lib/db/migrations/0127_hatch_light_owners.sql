-- Whose Hatch light is whose (Kids → Alarms → "Whose light?"). Hatch doesn't
-- say, and a light's own name ("My Restore") often doesn't either. A parent
-- picks a family member for each light; the School morning view's start then
-- counts a kid's light (even an original Restore) and never a parent's
-- (api-server lib/hatchLightOwners.ts, lib/schoolMorningRules.ts).
-- `device_key` is an HMAC (SESSION_SECRET) of the light's MAC address, the
-- same opaque id the browser gets: the MAC itself is never stored here.
-- Deleting the member deletes the row (the light then has no owner).
-- New table, additive only. Safe to run twice.
CREATE TABLE IF NOT EXISTS "hatch_light_owners" (
  "household_id" integer NOT NULL REFERENCES "households"("id") ON DELETE CASCADE,
  "device_key" text NOT NULL
    CONSTRAINT "hatch_light_owners_device_key_check" CHECK ("device_key" ~ '^[A-Za-z0-9_-]{16,64}$'),
  "family_member_id" integer NOT NULL,
  "updated_at" timestamp with time zone NOT NULL DEFAULT now(),
  PRIMARY KEY ("household_id", "device_key"),
  CONSTRAINT "hatch_light_owners_member_fk" FOREIGN KEY ("family_member_id", "household_id")
    REFERENCES "family_members"("id", "household_id") ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS "hatch_light_owners_member_idx" ON "hatch_light_owners" ("family_member_id");
