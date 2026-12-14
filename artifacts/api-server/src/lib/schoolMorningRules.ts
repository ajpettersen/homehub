import type { HatchSnapshot } from "./hatchClient";

// The School morning view's pure rules (lib/schoolMorningSettings.ts has the
// database and Hatch reads), for test/school-morning.test.ts.

export interface SchoolMorningSettings {
  enabled: boolean;
  /** "HH:MM" used when there's no Hatch wake-up today; null: an hour before the morning departure. */
  startTime: string | null;
}

export const SCHOOL_MORNING_DEFAULTS: SchoolMorningSettings = { enabled: true, startTime: null };
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

/** A saved row or a request body as settings, or null if anything isn't allowed. */
export function parseSchoolMorningSettings(value: unknown): SchoolMorningSettings | null {
  if (!value || typeof value !== "object") return null;
  const { enabled, startTime } = value as { enabled?: unknown; startTime?: unknown };
  if (typeof enabled !== "boolean") return null;
  if (startTime !== null && startTime !== undefined && (typeof startTime !== "string" || !TIME.test(startTime))) return null;
  return { enabled, startTime: typeof startTime === "string" ? startTime : null };
}

/**
 * Restore models are grown-ups' sunrise alarms; Rest models (Rest, Rest+,
 * Rest Mini, Rest 2nd gen "riot", Rest Baby) are the kids' night lights.
 * Hatch doesn't say whose a device is, so only Rest wake-ups count.
 */
export function isKidsHatch(product: string): boolean {
  return !/^restore/i.test(product);
}

/** The earliest enabled kids' wake-up that repeats on `today` ("YYYY-MM-DD"), as "HH:MM", or null. */
export function earliestKidWake(snapshot: Pick<HatchSnapshot, "devices"> | null, today: string): string | null {
  if (!snapshot) return null;
  const bit = 1 << new Date(`${today}T12:00:00Z`).getUTCDay(); // Sunday = 1, Monday = 2 … Saturday = 64, as Hatch counts
  const times = snapshot.devices
    .filter(device => isKidsHatch(device.product))
    .flatMap(device => device.alarms)
    .filter(alarm => alarm.kind === "wake" && alarm.enabled && alarm.wakeTime && (alarm.daysMask & bit))
    .map(alarm => alarm.wakeTime!)
    .sort();
  return times[0] ?? null;
}

