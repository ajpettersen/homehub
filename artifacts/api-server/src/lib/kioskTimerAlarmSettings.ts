import { db, kioskTimerAlarmsTable } from "@workspace/db";
import { eq } from "drizzle-orm";

import { isMissingTable, sqlState } from "./dbErrors";

import { TIMER_ALARM_DEFAULTS, parseTimerAlarmSettings, type KioskTimerAlarmSettings } from "./kioskTimerAlarm";

export { TIMER_ALARM_DEFAULTS, parseTimerAlarmSettings, type KioskTimerAlarmSettings } from "./kioskTimerAlarm";

export class TimerAlarmNeedsMigration extends Error {}

export async function getTimerAlarmSettings(householdId: number): Promise<KioskTimerAlarmSettings> {
  const row = await db.select().from(kioskTimerAlarmsTable)
    .where(eq(kioskTimerAlarmsTable.householdId, householdId))
    .then(rows => rows[0] ?? null)
    .catch(err => {
      // Before migration 0101 the table doesn't exist: the alarm as it always was.
      // (Drizzle wraps the Postgres error, so isMissingTable looks at its cause.)
      if (!isMissingTable(err)) console.error("Failed to read wall screen timer alarm settings", sqlState(err) ?? (err as Error)?.name);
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
      if (isMissingTable(err)) throw new TimerAlarmNeedsMigration("Migration 0101 hasn't been applied");
      throw err;
    });
}
