import { date, integer, jsonb, pgTable, primaryKey, serial, smallint, text, timestamp, unique } from "drizzle-orm/pg-core";
import { householdsTable } from "./households";

/**
 * Get-ready ideas from the calendar (migration 0130, api-server
 * lib/calendarSuggestions*.ts). The model's answer per event content, so the
 * same event isn't asked about twice. Never the event's title.
 */
export const calendarSuggestionAnswersTable = pgTable("calendar_suggestion_answers", {
  householdId: integer("household_id").notNull().references(() => householdsTable.id, { onDelete: "cascade" }),
  answerKey: text("answer_key").notNull(),
  ideas: jsonb("ideas").notNull().default([]),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, table => [primaryKey({ columns: [table.householdId, table.answerKey] })]);

/** One idea for one event occurrence: open on Home until a parent adds or dismisses it. */
export const calendarSuggestionsTable = pgTable("calendar_suggestions", {
  id: serial("id").primaryKey(),
  householdId: integer("household_id").notNull().references(() => householdsTable.id, { onDelete: "cascade" }),
  eventKey: text("event_key").notNull(),
  slot: smallint("slot").notNull(),
  title: text("title").notNull(),
  forWho: text("for_who").notNull(),
  memberIds: integer("member_ids").array().notNull().default([]),
  dueDate: date("due_date", { mode: "string" }).notNull(),
  eventDate: date("event_date", { mode: "string" }).notNull(),
  eventAt: timestamp("event_at", { withTimezone: true }),
  state: text("state").notNull().default("open"),
  addedAs: text("added_as"),
  createdChoreIds: integer("created_chore_ids").array().notNull().default([]),
  createdTodoId: integer("created_todo_id"),
  actedAt: timestamp("acted_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, table => [unique("calendar_suggestions_event_slot_key").on(table.householdId, table.eventKey, table.slot)]);
