import { FIXED_TIMER_ALARM } from "./wallScreenFixed";
import type { KioskTimerAlarmSettings } from "./kioskTimerAlarm";

export { TIMER_ALARM_DEFAULTS, type KioskTimerAlarmSettings } from "./kioskTimerAlarm";

/**
 * The wall screen's timer alarm: fixed since the 2026-12-15 Settings clean-up
 * (kiosk_timer_alarms, migration 0101, is left unread).
 */
export async function getTimerAlarmSettings(_householdId: number): Promise<KioskTimerAlarmSettings> {
  return { ...FIXED_TIMER_ALARM };
}
