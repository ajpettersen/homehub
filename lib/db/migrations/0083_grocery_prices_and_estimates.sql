-- What the family actually paid: one row per item on a receipt a parent
-- confirmed, or a price typed by hand. Only the price is kept (never the
-- receipt photo, card digits or loyalty numbers). The newest price for an
-- item at a store is the one the weekly estimate uses. item_key is
-- groceryItemKey(name), the same key the store memory uses.
CREATE TABLE IF NOT EXISTS "grocery_prices" (
  "id" serial PRIMARY KEY,
  "household_id" integer NOT NULL REFERENCES "households"("id") ON DELETE CASCADE,
  -- Null: the store wasn't one of the household's stores (or wasn't known).
  "store_id" integer REFERENCES "household_stores"("id") ON DELETE CASCADE,
  "item_key" text NOT NULL,
  "price_cents" integer NOT NULL CHECK ("price_cents" BETWEEN 1 AND 100000),
  "size_text" text,
  "source" text NOT NULL CHECK ("source" IN ('receipt', 'typed')),
  "bought_on" date NOT NULL DEFAULT CURRENT_DATE,
  "created_by" text,
  "created_at" timestamp with time zone NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS "grocery_prices_lookup_idx"
  ON "grocery_prices" ("household_id", "item_key", "bought_on" DESC, "id" DESC);

-- The last cost estimate for each shopping list, so opening the list again
-- doesn't pay for another AI call. content_hash covers the items, amounts,
-- stores and known prices it was made from; a different hash means the list
-- changed since.
CREATE TABLE IF NOT EXISTS "grocery_estimates" (
  "list_id" integer PRIMARY KEY REFERENCES "grocery_lists"("id") ON DELETE CASCADE,
  "content_hash" text NOT NULL,
  "result" jsonb NOT NULL,
  "created_at" timestamp with time zone NOT NULL DEFAULT now()
);
