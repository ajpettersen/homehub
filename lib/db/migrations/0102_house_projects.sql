-- House projects on Tasks → Projects & to-dos (lib/houseProjects.ts,
-- routes/todos.ts). Additive: three new tables, nothing changed on
-- todo_lists or todo_items, so the Tasks page keeps working before this runs.
--
-- todo_project_lists: which to-do list is a household's ready-made
-- "House projects" list. One per household (the primary key), so the list is
-- made once and never duplicated; the app refuses to delete it.
--
-- todo_item_steps: a to-do item's checklist ("buy wood", "cut", "stain").
-- An item with steps is shown as a project with a progress count.
--
-- todo_item_notes: free-text notes on an item, one row per item.
-- Safe to run twice.
CREATE TABLE IF NOT EXISTS "todo_project_lists" (
  "household_id" integer PRIMARY KEY REFERENCES "households"("id") ON DELETE CASCADE,
  "list_id" integer NOT NULL UNIQUE REFERENCES "todo_lists"("id") ON DELETE CASCADE,
  "created_at" timestamp with time zone NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS "todo_item_steps" (
  "id" serial PRIMARY KEY,
  "item_id" integer NOT NULL REFERENCES "todo_items"("id") ON DELETE CASCADE,
  "content" text NOT NULL,
  "completed" boolean NOT NULL DEFAULT false,
  "sort_order" integer NOT NULL DEFAULT 0,
  "created_at" timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT "todo_item_steps_content_length" CHECK (char_length("content") BETWEEN 1 AND 200)
);
CREATE INDEX IF NOT EXISTS "todo_item_steps_item_idx" ON "todo_item_steps" ("item_id", "sort_order", "id");

CREATE TABLE IF NOT EXISTS "todo_item_notes" (
  "item_id" integer PRIMARY KEY REFERENCES "todo_items"("id") ON DELETE CASCADE,
  "notes" text NOT NULL,
  "updated_at" timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT "todo_item_notes_length" CHECK (char_length("notes") <= 4000)
);
