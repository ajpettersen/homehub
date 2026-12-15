import type { HatchSnapshot } from "./hatchClient";

// The School morning view's pure rules (lib/schoolMorningSettings.ts has the
// database and Hatch reads), for test/school-morning.test.ts.

export interface SchoolMorningSettings {
  enabled: boolean;
  /** The older clock-time start, "HH:MM", used only while startLeadMin is null. Kept, never cleared. */
  startTime: string | null;
  /**
   * Minutes before the first morning departure (15–180, steps of 5; migration 0115). It starts then, or at
   * the kids' Hatch wake-up if that's earlier. Null: startTime, else 60.
   */
  startLeadMin: number | null;
}

export const SCHOOL_MORNING_DEFAULTS: SchoolMorningSettings = { enabled: true, startTime: null, startLeadMin: null };
export const SCHOOL_MORNING_LEAD = { min: 15, max: 180, step: 5, default: 60 } as const;
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

/** A saved row or a request body as settings, or null if anything isn't allowed. */
export function parseSchoolMorningSettings(value: unknown): SchoolMorningSettings | null {
  if (!value || typeof value !== "object") return null;
  const { enabled, startTime, startLeadMin } = value as { enabled?: unknown; startTime?: unknown; startLeadMin?: unknown };
  if (typeof enabled !== "boolean") return null;
  if (startTime !== null && startTime !== undefined && (typeof startTime !== "string" || !TIME.test(startTime))) return null;
  if (startLeadMin !== null && startLeadMin !== undefined && (typeof startLeadMin !== "number" || !Number.isInteger(startLeadMin)
    || startLeadMin < SCHOOL_MORNING_LEAD.min || startLeadMin > SCHOOL_MORNING_LEAD.max || startLeadMin % SCHOOL_MORNING_LEAD.step !== 0)) return null;
  return { enabled, startTime: typeof startTime === "string" ? startTime : null, startLeadMin: typeof startLeadMin === "number" ? startLeadMin : null };
}

/**
 * Restore models are grown-ups' sunrise alarms; Rest models (Rest, Rest+,
 * Rest Mini, Rest 2nd gen "riot", Rest Baby) are the kids' night lights.
 * Hatch doesn't say whose a device is, so without a parent's answer only Rest
 * wake-ups count.
 */
export function isKidsHatch(product: string): boolean {
  return !/^restore/i.test(product);
}

/**
 * Whether a light's wake-ups count as a kid's. A parent's "Whose light?" answer
 * (Kids → Alarms, migration 0127) wins: a kid's light counts whatever the model
 * (an original Restore included), anyone else's never does. With no answer, the
 * model decides (isKidsHatch).
 */
export function isKidsLight(device: { id: string; product: string }, owners?: ReadonlyMap<string, { role: string }>): boolean {
  const owner = owners?.get(device.id);
  return owner ? owner.role === "child" : isKidsHatch(device.product);
}

/** The earliest enabled kids' wake-up that repeats on `today` ("YYYY-MM-DD"), as "HH:MM", or null. */
export function earliestKidWake(snapshot: Pick<HatchSnapshot, "devices"> | null, today: string, owners?: ReadonlyMap<string, { role: string }>): string | null {
  if (!snapshot) return null;
  const bit = 1 << new Date(`${today}T12:00:00Z`).getUTCDay(); // Sunday = 1, Monday = 2 … Saturday = 64, as Hatch counts
  const times = snapshot.devices
    .filter(device => isKidsLight(device, owners))
    .flatMap(device => device.alarms)
    .filter(alarm => alarm.kind === "wake" && alarm.enabled && alarm.wakeTime && (alarm.daysMask & bit))
    .map(alarm => alarm.wakeTime!)
    .sort();
  return times[0] ?? null;
}
