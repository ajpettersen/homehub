-- Which store each grocery item usually comes from, per household ("Takis →
-- Trader Joe's"). Filled whenever someone picks a store for an item; read
-- whenever an item is added without one (the app, the assistant, a kid's
-- approved request). Until this is applied the server just skips the memory.
--
-- item_key is the name lowercased, punctuation dropped and a plural ending
-- folded. The expression in the seed below must stay the same as
-- groceryItemKey() in artifacts/api-server/src/lib/groceryItemKey.ts.
-- Everything about the memory happens only the first time (when the table
-- doesn't exist yet): run again after the backfill below, the seed would
-- learn stores nobody chose.
DO $$
BEGIN
  IF to_regclass('grocery_item_stores') IS NOT NULL THEN
    RETURN;
  END IF;

  CREATE TABLE "grocery_item_stores" (
    "household_id" integer NOT NULL REFERENCES "households"("id") ON DELETE CASCADE,
    "item_key" text NOT NULL,
    "store_id" integer NOT NULL REFERENCES "household_stores"("id") ON DELETE CASCADE,
    "category_key" text,
    "times_used" integer NOT NULL DEFAULT 1,
    "updated_at" timestamp with time zone NOT NULL DEFAULT now(),
    PRIMARY KEY ("household_id", "item_key")
  );

  -- Start the memory from items someone already filed under a store by hand
  -- (the newest choice per item wins). This runs before the backfill below, so
  -- only real choices are remembered.
  INSERT INTO "grocery_item_stores" ("household_id", "item_key", "store_id", "category_key", "updated_at")
  SELECT DISTINCT ON (picked.household_id, picked.item_key)
    picked.household_id, picked.item_key, picked.store_id, picked.category_key, picked.created_at
  FROM (
    SELECT
      p."household_id" AS household_id,
      regexp_replace(regexp_replace(regexp_replace(
        btrim(regexp_replace(lower(i."name"), '[^a-z0-9]+', ' ', 'g')),
        'ies$', 'y'), '(ch|sh|x|z|o|ss)es$', '\1'), '([^su])s$', '\1') AS item_key,
      i."store_id" AS store_id,
      CASE WHEN i."category" IN ('produce', 'deli', 'meat', 'dairy', 'bread', 'grains', 'canned', 'snacks', 'frozen', 'beverages', 'household', 'other')
        THEN i."category" END AS category_key,
      i."created_at" AS created_at
    FROM "grocery_items" i
    JOIN "grocery_lists" l ON l."id" = i."list_id"
    JOIN "properties" p ON p."id" = l."property_id"
    JOIN "household_stores" s ON s."id" = i."store_id" AND s."household_id" = p."household_id"
    WHERE i."store_id" IS NOT NULL AND p."household_id" IS NOT NULL
  ) picked
  WHERE picked.item_key <> ''
  ORDER BY picked.household_id, picked.item_key, picked.created_at DESC
  ON CONFLICT DO NOTHING;

  -- An item with no store used to mean "the list's own store". Write that store
  -- onto those items, so nothing moves on anyone's list and an empty store can
  -- later mean "Any store".
  UPDATE "grocery_items" i
  SET "store_id" = l."store_id"
  FROM "grocery_lists" l
  WHERE i."list_id" = l."id" AND i."store_id" IS NULL AND l."store_id" IS NOT NULL;
END $$;

-- Meal & shopping setup questions (used by a later change; created here so
-- one migration covers both). Per account: how many times they've been asked
-- (at most 3), "Never", and their own answers.
CREATE TABLE IF NOT EXISTS "kitchen_setup_progress" (
  "clerk_id" text PRIMARY KEY REFERENCES "user_profiles"("clerk_id") ON DELETE CASCADE,
  "prompts_shown" integer NOT NULL DEFAULT 0 CHECK ("prompts_shown" BETWEEN 0 AND 3),
  "last_prompted_at" timestamp with time zone,
  -- Which sign-in the last prompt was shown in (a user_sessions id, kept as
  -- text with no foreign key: sessions are deleted on sign-out).
  "last_prompted_session" text,
  "never_at" timestamp with time zone,
  "completed_at" timestamp with time zone,
  "household_reviewed_at" timestamp with time zone,
  "answers" jsonb NOT NULL DEFAULT '{}'::jsonb,
  "updated_at" timestamp with time zone NOT NULL DEFAULT now()
);

-- The household's shared answers (who cooks, nights out, shopping day, budget).
CREATE TABLE IF NOT EXISTS "household_meal_profile" (
  "household_id" integer PRIMARY KEY REFERENCES "households"("id") ON DELETE CASCADE,
  "answers" jsonb NOT NULL DEFAULT '{}'::jsonb,
  "completed_by" text,
  "completed_at" timestamp with time zone,
  "updated_at" timestamp with time zone NOT NULL DEFAULT now()
);
