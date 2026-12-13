import { sql } from "drizzle-orm";
import { boolean, check, foreignKey, index, integer, pgTable, serial, text, timestamp } from "drizzle-orm/pg-core";
import { familyMembersTable } from "./familyMembers";
import { householdsTable } from "./households";

/**
 * The wall screen's family message board: a short note anyone at the screen
 * leaves for everyone (lib/kioskNotes.ts). From one of the household's people,
 * or from "Someone" (member_id null). Notes last 7 days; the screen shows the
 * newest 12.
 */
export const kioskNotesTable = pgTable(
  "kiosk_notes",
  {
    id: serial("id").primaryKey(),
    householdId: integer("household_id").notNull().references(() => householdsTable.id, { onDelete: "cascade" }),
    memberId: integer("member_id"),
    text: text("text").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  table => [
    // A deleted person takes their notes with them.
    foreignKey({
      columns: [table.memberId, table.householdId],
      foreignColumns: [familyMembersTable.id, familyMembersTable.householdId],
      name: "kiosk_notes_member_household_fk",
    }).onDelete("cascade"),
    check("kiosk_notes_text_length", sql`char_length(${table.text}) BETWEEN 1 AND 80`),
    index("kiosk_notes_household_created_idx").on(table.householdId, table.createdAt),
  ],
);

/** Whether the board is on (a household admin can switch it off). Its own table, so a deploy before the migration can't break other saves. */
export const kioskNotesSettingsTable = pgTable("kiosk_notes_settings", {
  householdId: integer("household_id").primaryKey().references(() => householdsTable.id, { onDelete: "cascade" }),
  enabled: boolean("enabled").notNull().default(true),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export type KioskNote = typeof kioskNotesTable.$inferSelect;
