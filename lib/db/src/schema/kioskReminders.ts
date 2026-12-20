import { sql } from "drizzle-orm";
import { boolean, check, date, index, integer, pgTable, serial, text, timestamp } from "drizzle-orm/pg-core";
import { familyMembersTable } from "./familyMembers";
import { householdsTable } from "./households";

/**
 * Reminders the wall screen announces out loud ("Brush teeth" at 7:30 on
 * school nights). Times are wall-clock times in the screen's own timezone.
 * A reminder repeats on some weekdays (`days`, a bit mask with Sunday = 1 …
 * Saturday = 64), happens once (`onDate`), or repeats on school rotation days
 * (a row in kiosk_reminder_rotations below, with `days` 0 and no `onDate`):
 * exactly one of the three, which the server checks (lib/reminders.ts).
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
    // Was "repeat or once" until migration 0141 let a rotation reminder have neither.
    check("kiosk_reminders_not_both", sql`NOT (${table.days} > 0 AND ${table.onDate} IS NOT NULL)`),
  ],
);

export type KioskReminder = typeof kioskRemindersTable.$inferSelect;

/**
 * A reminder that repeats on school rotation days ("Wings" every Day 3;
 * migration 0141): a bit mask of Day 1–6, Day 1 = 1 … Day 6 = 32. It goes off
 * only on school days whose rotation day is in the mask. Its own table so
 * every read and insert of kiosk_reminders works whether or not 0141 has been
 * applied (Drizzle names every column in an insert).
 */
export const kioskReminderRotationsTable = pgTable(
  "kiosk_reminder_rotations",
  {
    reminderId: integer("reminder_id").primaryKey().references(() => kioskRemindersTable.id, { onDelete: "cascade" }),
    householdId: integer("household_id").notNull().references(() => householdsTable.id, { onDelete: "cascade" }),
    rotationDays: integer("rotation_days").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  table => [
    index("kiosk_reminder_rotations_household_idx").on(table.householdId),
    check("kiosk_reminder_rotations_days_range", sql`${table.rotationDays} BETWEEN 1 AND 63`),
  ],
);
