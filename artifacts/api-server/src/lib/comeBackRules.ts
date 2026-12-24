/**
 * When something still happening comes back to a parent's Home, and their
 * phone, after they read it (owner, 2026-12-24: "If it's like a thermostat
 * alert and it stays under that temp then it should re notify later on").
 * Pure, so test/come-back-rules.test.ts runs it without a database.
 *
 * - A thermostat still past its limit: every 4 hours after the last notice,
 *   held by the parent's quiet hours, except when the reading has gone 5°F
 *   further past the limit since that notice: then at once, quiet or not.
 * - The wall tablet still hot: every hour, held by quiet hours.
 * - Waiting things (kids' grocery, reward and money asks, a broken
 *   connection, overdue maintenance, a low Ring camera battery, a home due
 *   for its check, a kid's maintenance job): once a day at 9 AM on the
 *   parent's clock, or when their quiet hours end if 9 AM is inside them;
 *   never on the day it started.
 * - Everything else (a doorbell ring, calendar ideas, ordinary activity)
 *   never comes back.
 *
 * The timed two are per account and stored (migration 0153, the reading is
 * needed for the 5° rule); the daily ones are worked out from the clock, so
 * Home and the push loop agree without storing anything.
 */
import { inQuietWindow, localDay, localTime } from "./parentClock";
import type { ParentAlertPrefs } from "./parentAlertRules";

export const THERMOSTAT_AGAIN_MS = 4 * 60 * 60_000;
/** This much further past the limit than at the last notice comes back at once, quiet hours or not. */
export const THERMOSTAT_WORSE_F = 5;
export const TABLET_AGAIN_MS = 60 * 60_000;
/** The daily come-back, on the parent's own clock. */
export const DAILY_AT = "09:00";
/** A daily come-back's push waits for this; after it, the next day's. */
export const DAILY_PUSH_UNTIL = "20:00";

/** Activity kinds that come back once a day while they still need someone. */
export const DAILY_KINDS = [
  "request.grocery", "request.reward", "money.ask",
  "connection.broken", "ring.battery-low", "maintenance.kid_job",
] as const;
const DAILY = new Set<string>(DAILY_KINDS);
export const comesBackDaily = (kind: string) => DAILY.has(kind);

/** Keys in home_item_returns: fixed shapes, never anything typed. */
export const thermostatItemKey = (alertId: number) => `thermo:${alertId}`;
export const tabletItemKey = (startedAt: number) => `tablet:${startedAt}`;
export const ITEM_KEY_PATTERN = /^(?:thermo:[1-9]\d{0,9}|tablet:\d{1,15})$/;

type ClockPrefs = Pick<ParentAlertPrefs, "quietHours" | "quietStart" | "quietEnd">;

/** "HH:MM": 9 AM, or when quiet hours end if 9 AM falls inside them. */
export function dailyMarkTime(prefs: ClockPrefs): string {
  if (prefs.quietHours && inQuietWindow(DAILY_AT, prefs.quietStart, prefs.quietEnd)) return prefs.quietEnd;
  return DAILY_AT;
}

/**
 * "HH:MM" (or "24:00", the day's end): a daily come-back's push may go until
 * this. 8 PM, unless the parent's quiet hours run past it from before 9 AM:
 * then from when they end until they start again, or the day ends, so it's
 * late rather than never.
 */
export function dailyPushUntil(prefs: ClockPrefs): string {
  const mark = dailyMarkTime(prefs);
  if (mark < DAILY_PUSH_UNTIL) return DAILY_PUSH_UNTIL;
  return prefs.quietStart > mark ? prefs.quietStart : "24:00";
}

/** Whole days from one "YYYY-MM-DD" to a later one. */
export function daysBetween(from: string, to: string): number {
  const ms = (day: string) => { const [y, m, d] = day.split("-").map(Number); return Date.UTC(y!, m! - 1, d!); };
  return Math.round((ms(to) - ms(from)) / 86_400_000);
}

function zoneOffsetMs(at: number, zone: string): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: zone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit",
  }).formatToParts(new Date(at));
  const get = (type: Intl.DateTimeFormatPartTypes) => Number(parts.find(part => part.type === type)?.value ?? 0);
  const asUtc = Date.UTC(get("year"), get("month") - 1, get("day"), get("hour"), get("minute"), get("second"));
  return asUtc - Math.floor(at / 1000) * 1000;
}

/** The moment "HH:MM" on "YYYY-MM-DD" happens in `zone` (UTC if the zone is unknown). */
export function zonedTime(day: string, time: string, zone: string): number {
  const [year, month, date] = day.split("-").map(Number);
  const [hour, minute] = time.split(":").map(Number);
  const wall = Date.UTC(year!, month! - 1, date!, hour!, minute!);
  let at = wall;
  try {
    // Twice: the offset at the first guess can differ from the offset at the answer across a DST change.
    for (let round = 0; round < 2; round += 1) at = wall - zoneOffsetMs(at, zone);
  } catch {
    return wall;
  }
  return at;
}

function dayBefore(day: string): string {
  const [year, month, date] = day.split("-").map(Number);
  return new Date(Date.UTC(year!, month! - 1, date! - 1)).toISOString().slice(0, 10);
}

/**
 * The latest daily come-back at or before `now` for something that started
 * on `sinceDay` (a "YYYY-MM-DD" on the same clock): today's once its time
 * has passed, else yesterday's. Null when that is on `sinceDay` or before:
 * nothing comes back the day it started.
 */
export function dailyComeBack(sinceDay: string, now: number, prefs: ClockPrefs, zone: string): { day: string; at: number } | null {
  const at = new Date(now);
  const mark = dailyMarkTime(prefs);
  const today = localDay(at, zone);
  const day = localTime(at, zone) >= mark ? today : dayBefore(today);
  if (day <= sinceDay) return null;
  return { day, at: zonedTime(day, mark, zone) };
}

/** The next daily come-back after `now` (a read now lasts until then): today's if it's still ahead, else tomorrow's. */
export function nextDailyComeBack(now: number, prefs: ClockPrefs, zone: string): number {
  const at = new Date(now);
  const mark = dailyMarkTime(prefs);
  const today = localDay(at, zone);
  if (localTime(at, zone) < mark) return zonedTime(today, mark, zone);
  const [year, month, date] = today.split("-").map(Number);
  return zonedTime(new Date(Date.UTC(year!, month! - 1, date! + 1)).toISOString().slice(0, 10), mark, zone);
}

export interface TimedComeBackInput {
  kind: "low" | "high" | "offline" | "tablet";
  /** When it was last put in front of this parent: their last come-back, else when it started. */
  lastAt: number;
  /** The thermostat's reading then, °F (low/high only). */
  lastF: number | null;
  /** Its reading now, °F. */
  nowF: number | null;
  now: number;
  /** This parent's quiet hours are on now. */
  quiet: boolean;
}

/**
 * Whether a thermostat alert or the hot tablet comes back to this parent now:
 * "worse" (5°F further past the limit since the last notice: at once, quiet
 * hours or not), "again" (its interval has passed and it isn't quiet time),
 * else null.
 */
export function timedComeBack(input: TimedComeBackInput): "worse" | "again" | null {
  if ((input.kind === "low" || input.kind === "high") && input.lastF !== null && input.nowF !== null) {
    const further = input.kind === "low" ? input.lastF - input.nowF : input.nowF - input.lastF;
    if (further >= THERMOSTAT_WORSE_F) return "worse";
  }
  const every = input.kind === "tablet" ? TABLET_AGAIN_MS : THERMOSTAT_AGAIN_MS;
  if (input.now - input.lastAt < every) return null;
  return input.quiet ? null : "again";
}

/**
 * The zone a parent's daily come-back follows: their own saved one, else the
 * household's. A household's zone reads "UTC" until someone sets one, and
 * 9 AM UTC is the middle of the night in the US, so that counts as unknown
 * (`fallback` is Home's own browser zone; the push loop has none, and sends
 * nothing then).
 */
export function comeBackZone(prefs: Pick<ParentAlertPrefs, "timezone">, householdZone: string | undefined, fallback: string | null = null): string | null {
  return prefs.timezone ?? (householdZone && householdZone !== "UTC" ? householdZone : null) ?? fallback;
}

/** After a restart, thermostat repeats wait this long at most for the first thermostat check (provider down). */
export const THERMOSTAT_BOOT_HOLD_MS = 5 * 60_000;

/**
 * Whether thermostat repeats may be decided: only once the thermostat check has run since the
 * server started (so a repeat uses a real reading, not the last stored one, and isn't followed
 * minutes later by a 5° one, or sent after a recovery), or after THERMOSTAT_BOOT_HOLD_MS.
 */
export function thermostatRepeatsReady(state: { bootAt: number; checkedAt: number | null; now: number }): boolean {
  return state.checkedAt !== null || state.now - state.bootAt > THERMOSTAT_BOOT_HOLD_MS;
}
