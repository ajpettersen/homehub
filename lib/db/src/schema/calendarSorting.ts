import { boolean, integer, pgTable, primaryKey, text, timestamp } from "drizzle-orm/pg-core";
import { householdsTable } from "./households";

// "Wall screen shows family events only" (Settings → Calendar & weather). Its
// own table, like kiosk_voice_settings, so a deploy before migration 0053
// runs breaks nothing: the switch just reads as off.
export const kioskCalendarFilterTable = pgTable("kiosk_calendar_filter", {
  householdId: integer("household_id").primaryKey().references(() => householdsTable.id, { onDelete: "cascade" }),
  familyOnly: boolean("family_only").notNull().default(false),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

// How each calendar event was sorted, family or work: by the AI, or by a
// parent's correction (which always wins). `eventKey` is a hash of the
// calendar link and the event's title (lib/calendarSorting.ts). Links are
// never stored here; titles only for a parent's corrections, encrypted in
// `example` (migration 0090) so the AI can learn from them.
export const calendarEventSortsTable = pgTable("calendar_event_sorts", {
  householdId: integer("household_id").notNull().references(() => householdsTable.id, { onDelete: "cascade" }),
  eventKey: text("event_key").notNull(),
  kind: text("kind").notNull(),
  sortedBy: text("sorted_by").notNull(),
  /** Parent rows only: the encrypted {title, calendar} shown to the AI as an example. */
  example: text("example"),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, table => [primaryKey({ columns: [table.householdId, table.eventKey] })]);

// Who each calendar event is for (lib/calendarPeople.ts): the AI's answer
// keyed by a hash of the event's content, or a parent's choice keyed by a
// hash of its calendar and series (which always wins). Migration 0065.
// Member ids aren't foreign keys (an array); removed members are ignored on read.
export const calendarEventPeopleTable = pgTable("calendar_event_people", {
  householdId: integer("household_id").notNull().references(() => householdsTable.id, { onDelete: "cascade" }),
  eventKey: text("event_key").notNull(),
  memberIds: integer("member_ids").array().notNull().default([]),
  assignedBy: text("assigned_by").notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, table => [primaryKey({ columns: [table.householdId, table.eventKey] })]);
