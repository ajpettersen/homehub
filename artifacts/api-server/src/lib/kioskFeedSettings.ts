import { db, kioskSettingsTable } from "@workspace/db";
import { eq, sql } from "drizzle-orm";
import { KIOSK_CALENDARS_PURPOSE, decryptSecret, encryptSecret } from "./hatchCrypto";
import { parseCalendarSources } from "./kioskFeeds";
import { resolveKioskHousehold } from "./kioskAccess";
import { isGameSchedule, type CalendarKind } from "./calendarSorting";

/**
 * `kind` (Settings' label): a Family calendar always shows, a Work calendar is
 * hidden when the wall screen shows family events only, and a Mixed one is
 * sorted event by event (lib/calendarSorting.ts). Missing means mixed. A Game
 * schedule ("games") is never shown anywhere: only the game-time chant reads it.
 */
export interface CalendarSource { label: string; url: string; kind?: CalendarKind }

/** The calendars the family sees (wall screen, app, Homie, get-ready ideas): every one but a game schedule. */
export function calendarsToShow<S extends { kind?: unknown }>(calendars: S[]): S[] {
  return calendars.filter(source => !isGameSchedule(source));
}

/** The game schedules (Settings → "Game schedule"), read only to find today's game for the chant. */
export function gameSchedules<S extends { kind?: unknown }>(calendars: S[]): S[] {
  return calendars.filter(isGameSchedule);
}
export interface KioskLocation { name: string; latitude: number; longitude: number }

export const MAX_CALENDARS = 10;

function sessionSecret(): string {
  const secret = process.env.SESSION_SECRET?.trim();
  if (!secret) throw new Error("SESSION_SECRET is required to store calendar links");
  return secret;
}

/** Rounded to two decimals (about a kilometre): enough for a forecast. */
export function roundCoordinate(value: number): number {
  return Math.round(value * 100) / 100;
}

export function validLocation(latitude: unknown, longitude: unknown): latitude is number {
  return typeof latitude === "number" && typeof longitude === "number"
    && Number.isFinite(latitude) && Number.isFinite(longitude)
    && Math.abs(latitude) <= 90 && Math.abs(longitude) <= 180;
}

function envLocation(): KioskLocation | null {
  const latitude = Number(process.env.KIOSK_LATITUDE);
  const longitude = Number(process.env.KIOSK_LONGITUDE);
  if (!process.env.KIOSK_LATITUDE || !process.env.KIOSK_LONGITUDE || !validLocation(latitude, longitude)) return null;
  return { name: "Set in Railway", latitude, longitude };
}

/**
 * The calendars and weather location the wall screen uses: what a parent set
 * in Settings, else the Railway variables. A table that doesn't exist yet
 * (migration not applied) falls back to the variables too.
 */
export async function getKioskFeedConfig(householdId: number): Promise<{
  calendars: CalendarSource[];
  calendarsFromEnv: boolean;
  location: KioskLocation | null;
  locationFromEnv: boolean;
}> {
  const row = await db.select({
    calendarsEncrypted: kioskSettingsTable.calendarsEncrypted,
    locationName: kioskSettingsTable.locationName,
    latitude: kioskSettingsTable.latitude,
    longitude: kioskSettingsTable.longitude,
  }).from(kioskSettingsTable).where(eq(kioskSettingsTable.householdId, householdId))
    .then(rows => rows[0] ?? null)
    .catch(err => {
      // Before migration 0047 the columns don't exist yet: treat as "not set".
      // (Not the shared logger: importing it here would start pino's worker in unit tests.)
      const code = (err as { code?: string })?.code;
      if (code !== "42703") console.error("Failed to read wall screen feed settings", code ?? (err as Error)?.message);
      return null;
    });
  // The Railway variables only ever belong to the household the wall screen shows.
  const envApplies = (await resolveKioskHousehold().catch(() => null))?.id === householdId;
  const envCalendars = envApplies ? parseCalendarSources(process.env.KIOSK_CALENDAR_ICS_URLS) : [];
  const fallbackLocation = envApplies ? envLocation() : null;

  let calendars: CalendarSource[] | null = null;
  if (row?.calendarsEncrypted) {
    const plain = decryptSecret(row.calendarsEncrypted, sessionSecret(), KIOSK_CALENDARS_PURPOSE);
    try {
      calendars = plain ? JSON.parse(plain) as CalendarSource[] : [];
    } catch {
      calendars = [];
    }
  }
  const location = row?.latitude != null && row.longitude != null
    ? { name: row.locationName ?? "Home", latitude: row.latitude, longitude: row.longitude }
    : null;
  return {
    calendars: calendars ?? envCalendars,
    calendarsFromEnv: calendars === null && envCalendars.length > 0,
    location: location ?? fallbackLocation,
    locationFromEnv: location === null && fallbackLocation !== null,
  };
}

export async function saveKioskCalendars(householdId: number, calendars: CalendarSource[]): Promise<void> {
  const encrypted = encryptSecret(JSON.stringify(calendars), sessionSecret(), KIOSK_CALENDARS_PURPOSE);
  await db.insert(kioskSettingsTable).values({ householdId, calendarsEncrypted: encrypted })
    .onConflictDoUpdate({ target: kioskSettingsTable.householdId, set: { calendarsEncrypted: encrypted, updatedAt: sql`now()` } });
}

export async function saveKioskLocation(householdId: number, location: KioskLocation | null): Promise<void> {
  const values = location
    ? { locationName: location.name, latitude: roundCoordinate(location.latitude), longitude: roundCoordinate(location.longitude) }
    : { locationName: null, latitude: null, longitude: null };
  await db.insert(kioskSettingsTable).values({ householdId, ...values })
    .onConflictDoUpdate({ target: kioskSettingsTable.householdId, set: { ...values, updatedAt: sql`now()` } });
}

/** Up to five places matching a town, city or zip code (Open-Meteo, no key). */
export async function searchPlaces(query: string): Promise<KioskLocation[]> {
  const trimmed = query.trim().slice(0, 80);
  if (trimmed.length < 2) return [];
  const zip = /^\d{5}$/.test(trimmed);
  const params = new URLSearchParams({ name: trimmed, count: "5", language: "en", format: "json" });
  if (zip) params.set("countryCode", "US");
  const response = await fetch(`https://geocoding-api.open-meteo.com/v1/search?${params}`, { signal: AbortSignal.timeout(8_000) });
  if (!response.ok) throw new Error(`Place search returned ${response.status}`);
  const body = await response.json() as { results?: Array<{ name: string; admin1?: string; country_code?: string; latitude: number; longitude: number }> };
  return (body.results ?? [])
    .filter(place => validLocation(place.latitude, place.longitude))
    .map(place => ({
      name: [place.name, place.admin1, place.country_code && place.country_code !== "US" ? place.country_code : null].filter(Boolean).join(", "),
      latitude: roundCoordinate(place.latitude),
      longitude: roundCoordinate(place.longitude),
    }));
}
