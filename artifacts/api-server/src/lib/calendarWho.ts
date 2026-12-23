// Choosing who a calendar event is for from the signed-in app's Calendar (the
// event details sheet), the same parent's choice as Settings → Calendar &
// weather (lib/calendarPeople.ts: kept per event series, calendar + UID, and
// always wins over the AI).
//
// The browser never gets a series key: it holds 12 characters of a hash of the
// calendar's secret link. Instead each event the app shows carries `whoKeys`,
// one opaque key per copy (the same event on two calendars shows once, see
// mergeDuplicates): an HMAC of the household and the copy's series key with
// SESSION_SECRET. Saving sends them back, and the server finds the series by
// recomputing the keys of the household's current events, so a key can only
// ever name an event this household's calendars have right now.
//
// No DB here (lib/calendarSortingService.ts reads the events), so tests run it as is.
import { createHmac, randomBytes } from "node:crypto";
import { FAMILY_ID } from "./calendarPeople";

export const WHO_KEY_PATTERN = /^[0-9a-f]{32}$/;
/** At most this many copies of one event are saved together. */
export const MAX_WHO_KEYS = 8;
/** The same cap as Settings' route and the people pass. */
export const MAX_WHO_PEOPLE = 8;

// Only when SESSION_SECRET is missing (the server doesn't boot without it): keys then last until a restart.
const fallbackSecret = randomBytes(32);
function keySecret(): string | Buffer {
  return process.env.SESSION_SECRET?.trim() || fallbackSecret;
}

/** One copy's opaque key. */
export function whoKey(householdId: number, seriesKey: string, secret: string | Buffer = keySecret()): string {
  return createHmac("sha256", secret).update(`calendar-who-v1:${householdId}:${seriesKey}`).digest("hex").slice(0, 32);
}

/** Every copy's key, each once, the shown copy's first. */
export function whoKeysFor(householdId: number, seriesKeys: string[], secret: string | Buffer = keySecret()): string[] {
  return [...new Set(seriesKeys.slice(0, MAX_WHO_KEYS).map(key => whoKey(householdId, key, secret)))];
}

/**
 * The series keys `whoKeys` stand for, among the household's current events'
 * series; null when any of them isn't one (an event that's gone, or a key
 * from another household).
 */
export function seriesKeysFor(householdId: number, whoKeys: string[], currentSeriesKeys: Iterable<string>, secret: string | Buffer = keySecret()): string[] | null {
  const wanted = new Set(whoKeys);
  const found = new Map<string, string>();
  for (const seriesKey of new Set(currentSeriesKeys)) {
    const key = whoKey(householdId, seriesKey, secret);
    if (wanted.has(key)) found.set(key, seriesKey);
  }
  if (wanted.size === 0 || found.size !== wanted.size) return null;
  return [...new Set(whoKeys.map(key => found.get(key)!))];
}

export interface WhoChoice {
  whoKeys: string[];
  /** null: let HomeHub decide again; [FAMILY_ID]: the whole family; [] nobody in particular. */
  memberIds: number[] | null;
  /** The whole family was picked (then it's the only choice). */
  family: boolean;
}

/** `{whoKeys, memberIds}` from the app, checked like Settings' PUT /household/kiosk-calendar-people/:key. */
export function parseWhoChoice(body: unknown): { ok: true; value: WhoChoice } | { ok: false; error: string } {
  const input = (body ?? {}) as { whoKeys?: unknown; memberIds?: unknown };
  const keys = input.whoKeys;
  if (!Array.isArray(keys) || keys.length === 0 || keys.length > MAX_WHO_KEYS || !keys.every(key => typeof key === "string" && WHO_KEY_PATTERN.test(key))) {
    return { ok: false, error: "Invalid request" };
  }
  const raw = input.memberIds;
  const family = Array.isArray(raw) && raw.length === 1 && raw[0] === FAMILY_ID;
  const valid = raw === null || family || (Array.isArray(raw) && raw.length <= MAX_WHO_PEOPLE
    && raw.every((id: unknown) => typeof id === "number" && Number.isInteger(id) && id > 0));
  if (!valid) return { ok: false, error: "Choose up to 8 people, or the whole family." };
  return { ok: true, value: { whoKeys: [...new Set(keys as string[])], memberIds: raw === null ? null : [...new Set(raw as number[])], family } };
}
