import { integer, pgTable, text, timestamp } from "drizzle-orm/pg-core";
import { householdsTable } from "./households";

// The PIN that lets a grown-up leave the wall screen. Only a scrypt hash is
// kept. Its own table (like kiosk_voice_settings) so a deploy before
// migration 0049 runs can't break the other wall screen settings.
export const kioskExitPinsTable = pgTable("kiosk_exit_pins", {
  householdId: integer("household_id").primaryKey().references(() => householdsTable.id, { onDelete: "cascade" }),
  pinHash: text("pin_hash").notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});
