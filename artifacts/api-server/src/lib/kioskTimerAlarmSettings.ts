import { db, kioskTimerAlarmsTable } from "@workspace/db";
import { eq } from "drizzle-orm";

import { TIMER_ALARM_DEFAULTS, parseTimerAlarmSettings, type KioskTimerAlarmSettings } from "./kioskTimerAlarm";

export { TIMER_ALARM_DEFAULTS, parseTimerAlarmSettings, type KioskTimerAlarmSettings } from "./kioskTimerAlarm";

export class TimerAlarmNeedsMigration extends Error {}

function errorCode(err: unknown): string | undefined {
  return (err as { code?: string })?.code;
}

export async function getTimerAlarmSettings(householdId: number): Promise<KioskTimerAlarmSettings> {
  const row = await db.select().from(kioskTimerAlarmsTable)
    .where(eq(kioskTimerAlarmsTable.householdId, householdId))
    .then(rows => rows[0] ?? null)
    .catch(err => {
      // Before migration 0101 the table doesn't exist: the alarm as it always was.
      if (errorCode(err) !== "42P01") console.error("Failed to read wall screen timer alarm settings", errorCode(err) ?? (err as Error)?.name);
      return null;
    });
  return parseTimerAlarmSettings(row) ?? { ...TIMER_ALARM_DEFAULTS };
}

export async function saveTimerAlarmSettings(householdId: number, settings: KioskTimerAlarmSettings): Promise<void> {
  const values = { ...settings, updatedAt: new Date() };
  await db.insert(kioskTimerAlarmsTable)
    .values({ householdId, ...values })
    .onConflictDoUpdate({ target: kioskTimerAlarmsTable.householdId, set: values })
    .catch(err => {
      if (errorCode(err) === "42P01") throw new TimerAlarmNeedsMigration("Migration 0101 hasn't been applied");
      throw err;
    });
}
