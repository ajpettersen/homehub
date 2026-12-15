-- A grocery ask said at the wall screen without a name ("add milk to the
-- grocery list") is filed as from "Wall screen": no family member. It still
-- waits for a parent to add or decline in Kitchen, like every ask (AJ's yes,
-- 2026-12-15). Asks with a name keep their member and its foreign key
-- (MATCH SIMPLE: a null member skips the check). Additive only: nothing is
-- rewritten, and running it twice is harmless.
ALTER TABLE "grocery_requests" ALTER COLUMN "member_id" DROP NOT NULL;
