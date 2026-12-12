import { sql } from "drizzle-orm";
import { boolean, check, date, index, integer, pgTable, serial, text, timestamp } from "drizzle-orm/pg-core";
import { familyMembersTable } from "./familyMembers";
import { householdsTable } from "./households";

/**
 * Reminders the wall screen announces out loud ("Brush teeth" at 7:30 on
 * school nights). Times are wall-clock times in the screen's own timezone.
 * A reminder either repeats on some weekdays (`days`, a bit mask with
 * Sunday = 1 … Saturday = 64) or happens once (`onDate`), never both.
 */
export const kioskRemindersTable = pgTable(
  "kiosk_reminders",
  {
    id: serial("id").primaryKey(),
    householdId: integer("household_id").notNull().references(() => householdsTable.id, { onDelete: "cascade" }),
    title: text("title").notNull(),
    familyMemberId: integer("family_member_id").references(() => familyMembersTable.id, { onDelete: "set null" }),
    time: text("time").notNull(), // "HH:MM", 24-hour
    days: integer("days").notNull().default(0),
    onDate: date("on_date", { mode: "string" }),
    enabled: boolean("enabled").notNull().default(true),
    // The household-local day someone last tapped "Done" on the screen.
    lastDoneOn: date("last_done_on", { mode: "string" }),
    // Who added it: a parent in the app, a kid at the wall screen, or voice.
    source: text("source").notNull().default("app"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  table => [
    index("kiosk_reminders_household_idx").on(table.householdId),
    check("kiosk_reminders_time_format", sql`${table.time} ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'`),
    check("kiosk_reminders_source_check", sql`${table.source} IN ('app', 'screen', 'voice')`),
    check("kiosk_reminders_days_range", sql`${table.days} BETWEEN 0 AND 127`),
    check("kiosk_reminders_repeat_or_once", sql`(${table.days} > 0 AND ${table.onDate} IS NULL) OR (${table.days} = 0 AND ${table.onDate} IS NOT NULL)`),
  ],
);

export type KioskReminder = typeof kioskRemindersTable.$inferSelect;
