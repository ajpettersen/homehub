import { date, index, integer, jsonb, pgTable, serial, text, timestamp } from "drizzle-orm/pg-core";
import { propertiesTable } from "./properties";

export type ArchivedGroceryItem = {
  name: string;
  quantity: string | null;
  category: string | null;
  checked: boolean;
  addedBy: string | null;
  storeId: number | null;
};
export type ArchivedMeal = {
  dayOfWeek: number;
  mealType: "breakfast" | "lunch" | "dinner" | "snack";
  meal: string;
  notes: string | null;
};

// Cleared grocery lists and cleared meal-plan weeks (migration 0081).
export const kitchenArchivesTable = pgTable("kitchen_archives", {
  id: serial("id").primaryKey(),
  propertyId: integer("property_id").notNull().references(() => propertiesTable.id, { onDelete: "cascade" }),
  kind: text("kind").$type<"groceries" | "meals">().notNull(),
  reason: text("reason").$type<"cleared" | "finished">().notNull().default("cleared"),
  label: text("label").notNull(),
  weekStart: date("week_start", { mode: "string" }),
  entries: jsonb("entries").$type<ArchivedGroceryItem[] | ArchivedMeal[]>().notNull().default([]),
  entryCount: integer("entry_count").notNull().default(0),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, table => [
  index("kitchen_archives_property_kind_created_idx").on(table.propertyId, table.kind, table.createdAt),
]);
