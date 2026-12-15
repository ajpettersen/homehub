import { pgTable, serial, text, timestamp, date, boolean, integer, jsonb } from "drizzle-orm/pg-core";
import { householdsTable } from "./households";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";
import { propertiesTable } from "./properties";

export const peopleTable = pgTable("people", {
  id: serial("id").primaryKey(),
  propertyId: integer("property_id").references(() => propertiesTable.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  groups: text("groups").array().notNull().default([]),
  // family | neighbor | babysitter | other (migration 0069). The People page groups by this.
  category: text("category").notNull().default("other"),
  address: text("address"),
  photoUrl: text("photo_url"),
  phone: text("phone"),
  email: text("email"),
  notes: text("notes"),
  lastContactedAt: date("last_contacted_at"),
  nextFollowUpAt: date("next_follow_up_at"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const contractorsTable = pgTable("contractors", {
  id: serial("id").primaryKey(),
  propertyId: integer("property_id").references(() => propertiesTable.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  trade: text("trade").notNull(),
  phone: text("phone"),
  email: text("email"),
  notes: text("notes"),
  pastWork: text("past_work"),
  preferred: boolean("preferred").notNull().default(false),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const insertPersonSchema = createInsertSchema(peopleTable).omit({ id: true, createdAt: true });
export type InsertPerson = z.infer<typeof insertPersonSchema>;
export type Person = typeof peopleTable.$inferSelect;
export const insertContractorSchema = createInsertSchema(contractorsTable).omit({ id: true, createdAt: true });
export type InsertContractor = z.infer<typeof insertContractorSchema>;
export type Contractor = typeof contractorsTable.$inferSelect;

// What the wall screen's Babysitter tab shows (migration 0069). Parents write
// it in the app; the screen only reads it, and only while `shown_mode` says so.
export const babysitterInfoTable = pgTable("babysitter_info", {
  householdId: integer("household_id").primaryKey().references(() => householdsTable.id, { onDelete: "cascade" }),
  /** [{ key, text }]: one entry per instruction section (bedtimes, allergies…). */
  sections: jsonb("sections").notNull().default([]),
  /** [{ personId, label }]: People entries to list with their phone numbers. */
  contacts: jsonb("contacts").notNull().default([]),
  show911: boolean("show_911").notNull().default(true),
  showPoisonControl: boolean("show_poison_control").notNull().default(true),
  /** off | on | until */
  shownMode: text("shown_mode").notNull().default("off"),
  shownUntil: timestamp("shown_until", { withTimezone: true }),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

/**
 * Sitter mode check-in (migration 0125): tonight's notes, shown on the wall
 * screen only while sitter mode is on and cleared when it goes off, plus the
 * last values used as the next check-in's defaults (never shown on the wall).
 */
export const babysitterTonightTable = pgTable("babysitter_tonight", {
  householdId: integer("household_id").primaryKey().references(() => householdsTable.id, { onDelete: "cascade" }),
  tonight: jsonb("tonight"),
  defaults: jsonb("defaults"),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});
