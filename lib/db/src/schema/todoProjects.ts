// House projects (migration 0101, lib/houseProjects.ts): which list is the
// household's ready-made "House projects" list, plus steps and notes on any
// to-do item. Kept in their own tables so todo_lists/todo_items are unchanged.
import { pgTable, serial, text, integer, boolean, timestamp } from "drizzle-orm/pg-core";
import { householdsTable } from "./households";
import { todoListsTable } from "./todoLists";
import { todoItemsTable } from "./todoItems";

export const todoProjectListsTable = pgTable("todo_project_lists", {
  householdId: integer("household_id").primaryKey().references(() => householdsTable.id, { onDelete: "cascade" }),
  listId: integer("list_id").notNull().unique().references(() => todoListsTable.id, { onDelete: "cascade" }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const todoItemStepsTable = pgTable("todo_item_steps", {
  id: serial("id").primaryKey(),
  itemId: integer("item_id").notNull().references(() => todoItemsTable.id, { onDelete: "cascade" }),
  content: text("content").notNull(),
  completed: boolean("completed").notNull().default(false),
  sortOrder: integer("sort_order").notNull().default(0),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const todoItemNotesTable = pgTable("todo_item_notes", {
  itemId: integer("item_id").primaryKey().references(() => todoItemsTable.id, { onDelete: "cascade" }),
  notes: text("notes").notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export type TodoItemStep = typeof todoItemStepsTable.$inferSelect;
