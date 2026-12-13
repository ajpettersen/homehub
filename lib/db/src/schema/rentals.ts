import { date, index, integer, jsonb, pgTable, serial, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";
import { householdsTable } from "./households";
import { propertiesTable } from "./properties";

// Rental turnovers (migration 0097): a rental listing's calendar export
// (Airbnb, VRBO…) says when guests come and go; each guest stay carries its
// turnover cleaning. Signed-in app only, except that the wall screen's voice
// can read stay dates and whether cleaning is done (lib/voiceHouseholdReads.ts).

/** Per property: arrival/departure times, its time zone, and the per-stay checklist. */
export const rentalPropertiesTable = pgTable("rental_properties", {
  propertyId: integer("property_id").primaryKey().references(() => propertiesTable.id, { onDelete: "cascade" }),
  householdId: integer("household_id").notNull().references(() => householdsTable.id, { onDelete: "cascade" }),
  checkInTime: text("check_in_time").notNull().default("16:00"),
  checkOutTime: text("check_out_time").notNull().default("11:00"),
  timeZone: text("time_zone").notNull().default("UTC"),
  checklist: jsonb("checklist").$type<string[]>().notNull().default([]),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

/** A calendar export link, encrypted (it's a secret). Only its host is in the clear. */
export const rentalCalendarsTable = pgTable("rental_calendars", {
  id: serial("id").primaryKey(),
  householdId: integer("household_id").notNull().references(() => householdsTable.id, { onDelete: "cascade" }),
  propertyId: integer("property_id").notNull().references(() => propertiesTable.id, { onDelete: "cascade" }),
  label: text("label").notNull(),
  urlEncrypted: text("url_encrypted").notNull(),
  sourceHost: text("source_host").notNull(),
  lastSyncedAt: timestamp("last_synced_at", { withTimezone: true }),
  lastAttemptAt: timestamp("last_attempt_at", { withTimezone: true }),
  problem: text("problem"),
  failingSince: timestamp("failing_since", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, table => [index("rental_calendars_property_idx").on(table.propertyId)]);

/**
 * A stay as the calendar gave it (dates, reserved or blocked, a hash of its
 * UID; nothing else) plus its turnover cleaning, due on check_out.
 */
export const rentalStaysTable = pgTable("rental_stays", {
  id: serial("id").primaryKey(),
  householdId: integer("household_id").notNull().references(() => householdsTable.id, { onDelete: "cascade" }),
  propertyId: integer("property_id").notNull().references(() => propertiesTable.id, { onDelete: "cascade" }),
  calendarId: integer("calendar_id").notNull().references(() => rentalCalendarsTable.id, { onDelete: "cascade" }),
  uidHash: text("uid_hash").notNull(),
  kind: text("kind").$type<"reserved" | "blocked">().notNull(),
  checkIn: date("check_in", { mode: "string" }).notNull(),
  checkOut: date("check_out", { mode: "string" }).notNull(),
  cancelledAt: timestamp("cancelled_at", { withTimezone: true }),
  cleanedAt: timestamp("cleaned_at", { withTimezone: true }),
  cleanedBy: text("cleaned_by"),
  checklistDone: jsonb("checklist_done").$type<string[]>().notNull().default([]),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, table => [
  uniqueIndex("rental_stays_calendar_uid_idx").on(table.calendarId, table.uidHash),
  index("rental_stays_property_checkout_idx").on(table.propertyId, table.checkOut),
]);
