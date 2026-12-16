import { db, kioskIdleClockSettingsTable } from "@workspace/db";
import { eq } from "drizzle-orm";
import { isMissingTable, sqlState } from "./dbErrors";

/**
 * The wall screen's resting clock (Settings → Wall screen → Resting clock, migration 0129): how many minutes
 * the screen stays awake after the last touch before it goes back to the big clock. The screen applies it
 * (home-hub-web lib/kioskIdleClock.ts); the server only stores the number. No row (or before 0129): 15.
 */
export const IDLE_CLOCK_DEFAULT_MINUTES = 15;
export const IDLE_CLOCK_MIN_MINUTES = 1;
export const IDLE_CLOCK_MAX_MINUTES = 120;

export class IdleClockNeedsMigration extends Error {
  constructor() { super("Migration 0129 hasn't been applied"); }
}

/** A whole number of minutes 1–120, or null. */
export function parseAwakeMinutes(value: unknown): number | null {
  return typeof value === "number" && Number.isInteger(value) && value >= IDLE_CLOCK_MIN_MINUTES && value <= IDLE_CLOCK_MAX_MINUTES ? value : null;
}

export async function getIdleClockSettings(householdId: number): Promise<{ awakeMinutes: number }> {
  const row = await db.select({ awakeMinutes: kioskIdleClockSettingsTable.awakeMinutes }).from(kioskIdleClockSettingsTable)
    .where(eq(kioskIdleClockSettingsTable.householdId, householdId)).limit(1)
    .then(rows => rows[0] ?? null)
    .catch(err => {
      if (!isMissingTable(err)) console.error("Failed to read the resting clock settings", sqlState(err) ?? (err as Error)?.name);
      return null;
    });
  return { awakeMinutes: parseAwakeMinutes(row?.awakeMinutes) ?? IDLE_CLOCK_DEFAULT_MINUTES };
}

export async function saveIdleClockSettings(householdId: number, awakeMinutes: number): Promise<void> {
  await db.insert(kioskIdleClockSettingsTable).values({ householdId, awakeMinutes, updatedAt: new Date() })
    .onConflictDoUpdate({ target: kioskIdleClockSettingsTable.householdId, set: { awakeMinutes, updatedAt: new Date() } })
    .catch(err => { throw isMissingTable(err) ? new IdleClockNeedsMigration() : err; });
}
