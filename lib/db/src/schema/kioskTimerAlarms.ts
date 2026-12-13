import { boolean, integer, pgTable, text, timestamp } from "drizzle-orm/pg-core";
import { householdsTable } from "./households";

// How the wall screen's timer-done alarm sounds (migration 0101). Its own
// table so a deploy before the migration runs only falls back to defaults.
export const kioskTimerAlarmsTable = pgTable("kiosk_timer_alarms", {
  householdId: integer("household_id").primaryKey().references(() => householdsTable.id, { onDelete: "cascade" }),
  // "beep", "chime", "bells" or "rising" (synthesized on the screen).
  sound: text("sound").notNull().default("beep"),
  // "quiet", "normal" or "loud".
  volume: text("volume").notNull().default("loud"),
  // 30, 60, 120 or 300.
  ringSeconds: integer("ring_seconds").notNull().default(300),
  // Says "<timer> is done" before ringing.
  sayDone: boolean("say_done").notNull().default(true),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});
