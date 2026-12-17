import { integer, jsonb, pgTable, text, timestamp } from "drizzle-orm/pg-core";
import { householdsTable } from "./households";

/**
 * The last good reading of one school calendar: dates and kinds only (never
 * event titles or the link), keyed by the calendar's random id.
 */
export interface SchoolCalendarCopy {
  /** When it was read (ISO). */
  at: string;
  /** lib/schoolCalendar.ts SchoolMark, title-free. */
  marks: Array<{ kind: string; allDay: boolean; start: string; end: string | null; time: string | null; delayMinutes: number | null }>;
}

/**
 * The kids' school calendars (Settings → Calendar & weather → School calendar,
 * migration 0098). Its own table, like kiosk_school_settings, so a deploy
 * before the migration can't break the breakfast menus. They decide school days
 * only: nothing from them is shown on the wall screen's calendar.
 */
export const schoolCalendarsTable = pgTable("school_calendars", {
  householdId: integer("household_id").primaryKey().references(() => householdsTable.id, { onDelete: "cascade" }),
  /** [{id, label, url}] as JSON, AES-GCM with purpose school-calendar-links-v1. The links are secret-ish: never sent back. */
  calendarsEncrypted: text("calendars_encrypted"),
  /** Last good copy per calendar id, so a deploy or an outage doesn't forget the days off. */
  copies: jsonb("copies").$type<Record<string, SchoolCalendarCopy>>().notNull().default({}),
  /** Departure id → whether its countdown follows the school calendar; missing = by its name (bus, school…). */
  departureRules: jsonb("departure_rules").$type<Record<string, boolean>>().notNull().default({}),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});
