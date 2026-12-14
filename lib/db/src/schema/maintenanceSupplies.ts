import { index, integer, pgTable, serial, text, timestamp } from "drizzle-orm/pg-core";
import { householdsTable } from "./households";
import { propertiesTable } from "./properties";
import { maintenanceTasksTable } from "./maintenanceTasks";

// Migration 0108. Supplies kept on hand for maintenance (filters, softener
// salt, batteries), linked to the tasks that use them.
export const maintenanceSuppliesTable = pgTable("maintenance_supplies", {
  id: serial("id").primaryKey(),
  householdId: integer("household_id").notNull().references(() => householdsTable.id, { onDelete: "cascade" }),
  /** Null = the whole household. */
  propertyId: integer("property_id").references(() => propertiesTable.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  partNumber: text("part_number"),
  quantity: integer("quantity").notNull().default(0),
  unit: text("unit").notNull().default(""),
  /** At or below this many it goes on the shopping list. Null = never. */
  lowPoint: integer("low_point"),
  buyLink: text("buy_link"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, table => [
  index("maintenance_supplies_household_idx").on(table.householdId, table.name),
]);

export const maintenanceTaskSuppliesTable = pgTable("maintenance_task_supplies", {
  taskId: integer("task_id").primaryKey().references(() => maintenanceTasksTable.id, { onDelete: "cascade" }),
  supplyId: integer("supply_id").notNull().references(() => maintenanceSuppliesTable.id, { onDelete: "cascade" }),
  uses: integer("uses").notNull().default(1),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const maintenanceSupplyDismissalsTable = pgTable("maintenance_supply_dismissals", {
  taskId: integer("task_id").primaryKey().references(() => maintenanceTasksTable.id, { onDelete: "cascade" }),
  dismissedAt: timestamp("dismissed_at", { withTimezone: true }).notNull().defaultNow(),
});

export type MaintenanceSupply = typeof maintenanceSuppliesTable.$inferSelect;
