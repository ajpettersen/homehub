-- The owner's assistant ("Harper") syncing through an API key
-- (lib/agentAuth.ts, lib/agentSync.ts, routes/agent.ts). Additive only:
-- new columns with defaults, two new tables and triggers. Nothing the app
-- already reads changes shape, so the app keeps working before this runs
-- (the agent's external ids and /api/agent/changes answer 503 until then).
-- Safe to run twice.

-- 1. When each row last changed, for GET /api/agent/changes. Kept by
-- triggers, so every writer (the app, the AI assistant, the gym screen, the
-- key) bumps it without code changes. Existing rows start at their
-- created_at (todo lists/items, maintenance tasks, workouts all have one).
ALTER TABLE "workouts" ADD COLUMN IF NOT EXISTS "updated_at" timestamp with time zone;
ALTER TABLE "maintenance_tasks" ADD COLUMN IF NOT EXISTS "updated_at" timestamp with time zone;
ALTER TABLE "todo_lists" ADD COLUMN IF NOT EXISTS "updated_at" timestamp with time zone;
ALTER TABLE "todo_items" ADD COLUMN IF NOT EXISTS "updated_at" timestamp with time zone;
UPDATE "workouts" SET "updated_at" = "created_at" WHERE "updated_at" IS NULL;
UPDATE "maintenance_tasks" SET "updated_at" = "created_at" WHERE "updated_at" IS NULL;
UPDATE "todo_lists" SET "updated_at" = "created_at" WHERE "updated_at" IS NULL;
UPDATE "todo_items" SET "updated_at" = "created_at" WHERE "updated_at" IS NULL;
ALTER TABLE "workouts" ALTER COLUMN "updated_at" SET DEFAULT now();
ALTER TABLE "maintenance_tasks" ALTER COLUMN "updated_at" SET DEFAULT now();
ALTER TABLE "todo_lists" ALTER COLUMN "updated_at" SET DEFAULT now();
ALTER TABLE "todo_items" ALTER COLUMN "updated_at" SET DEFAULT now();
ALTER TABLE "workouts" ALTER COLUMN "updated_at" SET NOT NULL;
ALTER TABLE "maintenance_tasks" ALTER COLUMN "updated_at" SET NOT NULL;
ALTER TABLE "todo_lists" ALTER COLUMN "updated_at" SET NOT NULL;
ALTER TABLE "todo_items" ALTER COLUMN "updated_at" SET NOT NULL;
CREATE INDEX IF NOT EXISTS "workouts_updated_at_idx" ON "workouts" ("updated_at");
CREATE INDEX IF NOT EXISTS "maintenance_tasks_updated_at_idx" ON "maintenance_tasks" ("updated_at");
CREATE INDEX IF NOT EXISTS "todo_lists_updated_at_idx" ON "todo_lists" ("household_id", "updated_at");
CREATE INDEX IF NOT EXISTS "todo_items_updated_at_idx" ON "todo_items" ("updated_at");

-- clock_timestamp(), not now(): a long transaction's rows would otherwise
-- carry its start time and could land behind a reader's "since".
CREATE OR REPLACE FUNCTION homehub_touch_updated_at() RETURNS trigger AS $$
BEGIN
  NEW."updated_at" := clock_timestamp();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS "workouts_touch_updated_at" ON "workouts";
CREATE TRIGGER "workouts_touch_updated_at" BEFORE INSERT OR UPDATE ON "workouts"
  FOR EACH ROW EXECUTE FUNCTION homehub_touch_updated_at();
DROP TRIGGER IF EXISTS "maintenance_tasks_touch_updated_at" ON "maintenance_tasks";
CREATE TRIGGER "maintenance_tasks_touch_updated_at" BEFORE INSERT OR UPDATE ON "maintenance_tasks"
  FOR EACH ROW EXECUTE FUNCTION homehub_touch_updated_at();
DROP TRIGGER IF EXISTS "todo_lists_touch_updated_at" ON "todo_lists";
CREATE TRIGGER "todo_lists_touch_updated_at" BEFORE INSERT OR UPDATE ON "todo_lists"
  FOR EACH ROW EXECUTE FUNCTION homehub_touch_updated_at();
DROP TRIGGER IF EXISTS "todo_items_touch_updated_at" ON "todo_items";
CREATE TRIGGER "todo_items_touch_updated_at" BEFORE INSERT OR UPDATE ON "todo_items"
  FOR EACH ROW EXECUTE FUNCTION homehub_touch_updated_at();

-- A workout's exercises and people are part of it: changing them counts as
-- changing the workout. (During a workout's own delete the update finds no
-- row and does nothing.)
CREATE OR REPLACE FUNCTION homehub_touch_parent_workout() RETURNS trigger AS $$
BEGIN
  UPDATE "workouts" SET "updated_at" = clock_timestamp()
    WHERE "id" = COALESCE(NEW."workout_id", OLD."workout_id");
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS "workout_exercises_touch_workout" ON "workout_exercises";
CREATE TRIGGER "workout_exercises_touch_workout" AFTER INSERT OR UPDATE OR DELETE ON "workout_exercises"
  FOR EACH ROW EXECUTE FUNCTION homehub_touch_parent_workout();
DROP TRIGGER IF EXISTS "workout_participants_touch_workout" ON "workout_participants";
CREATE TRIGGER "workout_participants_touch_workout" AFTER INSERT OR UPDATE OR DELETE ON "workout_participants"
  FOR EACH ROW EXECUTE FUNCTION homehub_touch_parent_workout();

-- 2. The assistant's own ids for workouts and maintenance tasks, so it can
-- sync without making duplicates. Their own table, since neither table has a
-- household column and the id must be unique per household. Deleting the
-- workout or task deletes its id.
CREATE TABLE IF NOT EXISTS "agent_external_ids" (
  "household_id" integer NOT NULL REFERENCES "households"("id") ON DELETE CASCADE,
  "kind" text NOT NULL,
  "external_id" text NOT NULL,
  "workout_id" integer UNIQUE REFERENCES "workouts"("id") ON DELETE CASCADE,
  "maintenance_task_id" integer UNIQUE REFERENCES "maintenance_tasks"("id") ON DELETE CASCADE,
  "created_at" timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT "agent_external_ids_kind" CHECK ("kind" IN ('workout', 'maintenance_task')),
  CONSTRAINT "agent_external_ids_length" CHECK (char_length("external_id") BETWEEN 1 AND 200),
  CONSTRAINT "agent_external_ids_one_row" CHECK (
    ("kind" = 'workout' AND "workout_id" IS NOT NULL AND "maintenance_task_id" IS NULL)
    OR ("kind" = 'maintenance_task' AND "maintenance_task_id" IS NOT NULL AND "workout_id" IS NULL)
  )
);
CREATE UNIQUE INDEX IF NOT EXISTS "agent_external_ids_unique"
  ON "agent_external_ids" ("household_id", "kind", "external_id");

-- Giving a row an id (or changing it) counts as changing that row.
CREATE OR REPLACE FUNCTION homehub_touch_external_id_owner() RETURNS trigger AS $$
BEGIN
  IF NEW."workout_id" IS NOT NULL THEN
    UPDATE "workouts" SET "updated_at" = clock_timestamp() WHERE "id" = NEW."workout_id";
  END IF;
  IF NEW."maintenance_task_id" IS NOT NULL THEN
    UPDATE "maintenance_tasks" SET "updated_at" = clock_timestamp() WHERE "id" = NEW."maintenance_task_id";
  END IF;
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS "agent_external_ids_touch_owner" ON "agent_external_ids";
CREATE TRIGGER "agent_external_ids_touch_owner" AFTER INSERT OR UPDATE ON "agent_external_ids"
  FOR EACH ROW EXECUTE FUNCTION homehub_touch_external_id_owner();

-- 3. What was deleted, so /api/agent/changes can say so. Ids only (plus the
-- assistant's own external id): never titles or notes. Kept 90 days
-- (pruned by lib/agentSync.ts). A to-do item deleted because its whole list
-- was deleted isn't listed on its own: the list's deletion covers it. A
-- maintenance task deleted along with its whole property isn't listed.
CREATE TABLE IF NOT EXISTS "agent_deletions" (
  "id" bigserial PRIMARY KEY,
  "household_id" integer NOT NULL REFERENCES "households"("id") ON DELETE CASCADE,
  "kind" text NOT NULL,
  "record_id" integer NOT NULL,
  "external_id" text,
  "deleted_at" timestamp with time zone NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT "agent_deletions_kind" CHECK ("kind" IN ('workout', 'maintenance_task', 'todo_list', 'todo_item'))
);
CREATE INDEX IF NOT EXISTS "agent_deletions_household_idx" ON "agent_deletions" ("household_id", "deleted_at");

CREATE OR REPLACE FUNCTION homehub_record_deletion() RETURNS trigger AS $$
DECLARE
  household integer;
  external text;
BEGIN
  IF TG_TABLE_NAME = 'workouts' THEN
    SELECT "household_id" INTO household FROM "family_members" WHERE "id" = OLD."member_id";
    SELECT "external_id" INTO external FROM "agent_external_ids" WHERE "workout_id" = OLD."id";
    IF household IS NOT NULL THEN
      INSERT INTO "agent_deletions" ("household_id", "kind", "record_id", "external_id")
        VALUES (household, 'workout', OLD."id", external);
    END IF;
  ELSIF TG_TABLE_NAME = 'maintenance_tasks' THEN
    SELECT "household_id" INTO household FROM "properties" WHERE "id" = OLD."property_id";
    SELECT "external_id" INTO external FROM "agent_external_ids" WHERE "maintenance_task_id" = OLD."id";
    IF household IS NOT NULL THEN
      INSERT INTO "agent_deletions" ("household_id", "kind", "record_id", "external_id")
        VALUES (household, 'maintenance_task', OLD."id", external);
    END IF;
  ELSIF TG_TABLE_NAME = 'todo_lists' THEN
    -- A list deleted with its household needs no record.
    IF EXISTS (SELECT 1 FROM "households" WHERE "id" = OLD."household_id") THEN
      INSERT INTO "agent_deletions" ("household_id", "kind", "record_id")
        VALUES (OLD."household_id", 'todo_list', OLD."id");
    END IF;
  ELSIF TG_TABLE_NAME = 'todo_items' THEN
    SELECT "household_id" INTO household FROM "todo_lists" WHERE "id" = OLD."list_id";
    IF household IS NOT NULL THEN
      INSERT INTO "agent_deletions" ("household_id", "kind", "record_id")
        VALUES (household, 'todo_item', OLD."id");
    END IF;
  END IF;
  RETURN OLD;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS "workouts_record_deletion" ON "workouts";
CREATE TRIGGER "workouts_record_deletion" BEFORE DELETE ON "workouts"
  FOR EACH ROW EXECUTE FUNCTION homehub_record_deletion();
DROP TRIGGER IF EXISTS "maintenance_tasks_record_deletion" ON "maintenance_tasks";
CREATE TRIGGER "maintenance_tasks_record_deletion" BEFORE DELETE ON "maintenance_tasks"
  FOR EACH ROW EXECUTE FUNCTION homehub_record_deletion();
DROP TRIGGER IF EXISTS "todo_lists_record_deletion" ON "todo_lists";
CREATE TRIGGER "todo_lists_record_deletion" BEFORE DELETE ON "todo_lists"
  FOR EACH ROW EXECUTE FUNCTION homehub_record_deletion();
DROP TRIGGER IF EXISTS "todo_items_record_deletion" ON "todo_items";
CREATE TRIGGER "todo_items_record_deletion" BEFORE DELETE ON "todo_items"
  FOR EACH ROW EXECUTE FUNCTION homehub_record_deletion();
