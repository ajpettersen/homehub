-- Maintenance supplies (Maintenance page → Supplies; lib/maintenanceSupplies.ts,
-- routes/maintenanceSupplies.ts). Additive: three new tables, nothing changed
-- on maintenance_tasks, so Maintenance keeps working before this runs.
--
-- maintenance_supplies: what the household keeps on hand for upkeep
-- ("Furnace filter 16×25×1", "Water softener salt"): how many, in what unit,
-- the low point at which it goes on the shopping list, and an optional
-- property (null = the whole household).
--
-- maintenance_task_supplies: which supply a task uses and how many each time
-- ("Change furnace filter" uses 1). One supply per task.
--
-- maintenance_supply_dismissals: tasks where a parent said "no thanks" to the
-- "track supplies for this" suggestion.
-- Safe to run twice.
CREATE TABLE IF NOT EXISTS "maintenance_supplies" (
  "id" serial PRIMARY KEY,
  "household_id" integer NOT NULL REFERENCES "households"("id") ON DELETE CASCADE,
  "property_id" integer REFERENCES "properties"("id") ON DELETE CASCADE,
  "name" text NOT NULL,
  "part_number" text,
  "quantity" integer NOT NULL DEFAULT 0,
  "unit" text NOT NULL DEFAULT '',
  "low_point" integer,
  "buy_link" text,
  "created_at" timestamp with time zone NOT NULL DEFAULT now(),
  "updated_at" timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT "maintenance_supplies_name_length" CHECK (char_length("name") BETWEEN 1 AND 120),
  CONSTRAINT "maintenance_supplies_part_length" CHECK ("part_number" IS NULL OR char_length("part_number") <= 120),
  CONSTRAINT "maintenance_supplies_quantity_range" CHECK ("quantity" BETWEEN 0 AND 9999),
  CONSTRAINT "maintenance_supplies_unit_length" CHECK (char_length("unit") <= 30),
  CONSTRAINT "maintenance_supplies_low_range" CHECK ("low_point" IS NULL OR "low_point" BETWEEN 0 AND 9999),
  CONSTRAINT "maintenance_supplies_link_length" CHECK ("buy_link" IS NULL OR char_length("buy_link") <= 500)
);
CREATE INDEX IF NOT EXISTS "maintenance_supplies_household_idx" ON "maintenance_supplies" ("household_id", "name");

CREATE TABLE IF NOT EXISTS "maintenance_task_supplies" (
  "task_id" integer PRIMARY KEY REFERENCES "maintenance_tasks"("id") ON DELETE CASCADE,
  "supply_id" integer NOT NULL REFERENCES "maintenance_supplies"("id") ON DELETE CASCADE,
  "uses" integer NOT NULL DEFAULT 1,
  "created_at" timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT "maintenance_task_supplies_uses_range" CHECK ("uses" BETWEEN 1 AND 99)
);
CREATE INDEX IF NOT EXISTS "maintenance_task_supplies_supply_idx" ON "maintenance_task_supplies" ("supply_id");

CREATE TABLE IF NOT EXISTS "maintenance_supply_dismissals" (
  "task_id" integer PRIMARY KEY REFERENCES "maintenance_tasks"("id") ON DELETE CASCADE,
  "dismissed_at" timestamp with time zone NOT NULL DEFAULT now()
);
