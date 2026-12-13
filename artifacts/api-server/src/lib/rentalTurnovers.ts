import { db, propertiesTable, rentalCalendarsTable, rentalPropertiesTable, rentalStaysTable } from "@workspace/db";
import { and, eq, gte, inArray, isNull, lt, or, sql } from "drizzle-orm";
import { CalendarFetchError, fetchPublicText, normalizeCalendarUrl, type CalendarProblem } from "./kioskFeeds";
import { RENTAL_CALENDAR_PURPOSE, decryptSecret, encryptSecret } from "./hatchCrypto";
import { addMaintenanceDays, dateInMaintenanceTimeZone, resolveMaintenanceTimeZone } from "./maintenanceDates";
import {
  MAX_RENTAL_CALENDAR_BYTES, OVERDUE_DAYS, RentalCalendarFormatError, parseRentalCalendar, planRentalSync, turnoversFrom,
  type ParsedStay, type Turnover,
} from "./rentalCalendar";

// Rental turnovers: a listing's calendar export (Airbnb, VRBO…) read on the
// server, its stays kept (dates and reserved/blocked only), and a turnover
// cleaning per guest stay. Signed-in app only; nothing under /api/kiosk.
//
// The link is a secret: encrypted at rest (bound to its household and
// property), never sent to a browser, never logged. It is fetched only by
// kioskFeeds' fetchPublicText (public https hosts, checked inside the
// connection's own DNS lookup, every redirect re-checked, size capped).

export type RentalProblem = CalendarProblem | "empty" | "unreadable";

/** A calendar is read at most this often (opening the page, Home, Settings). */
export const SYNC_EVERY_MS = 60 * 60_000;
/** "Check now" in Settings, per calendar. */
export const MANUAL_SYNC_EVERY_MS = 2 * 60_000;
const FETCH_TIMEOUT_MS = 20_000;
/** A page waits this long for a calendar never read before; slower ones fill in on the next load. */
const FIRST_READ_WAIT_MS = 6_000;
export const MAX_CALENDARS_PER_PROPERTY = 5;

export interface RentalCalendarLink { householdId: number; propertyId: number; url: string }

function sessionSecret(): string {
  const secret = process.env.SESSION_SECRET?.trim();
  if (!secret) throw new Error("SESSION_SECRET is required to store rental calendar links");
  return secret;
}

/** Sealed with its household and property, so a sealed link copied to another row won't open. */
export function sealRentalLink(link: RentalCalendarLink, secret = sessionSecret()): string {
  return encryptSecret(JSON.stringify({ h: link.householdId, p: link.propertyId, u: link.url }), secret, RENTAL_CALENDAR_PURPOSE);
}

export function openRentalLink(sealed: string, householdId: number, propertyId: number, secret = sessionSecret()): string | null {
  const plain = decryptSecret(sealed, secret, RENTAL_CALENDAR_PURPOSE);
  if (!plain) return null;
  try {
    const value = JSON.parse(plain) as { h?: unknown; p?: unknown; u?: unknown };
    if (value.h !== householdId || value.p !== propertyId || typeof value.u !== "string") return null;
    return normalizeCalendarUrl(value.u);
  } catch {
    return null;
  }
}

/** "airbnb.com" from "www.airbnb.com", for Settings to show. Never more of the link than that. */
export function sourceHostOf(url: string): string {
  return new URL(url).hostname.toLowerCase().replace(/^www\./, "").slice(0, 100);
}

/** GET the export through the calendars' safe fetcher. */
export function fetchRentalCalendarText(url: string): Promise<string> {
  return fetchPublicText(url, {
    maxBytes: MAX_RENTAL_CALENDAR_BYTES,
    timeoutMs: FETCH_TIMEOUT_MS,
    accept: "text/calendar, text/plain, */*",
    userAgent: "HomeHub rental calendar",
  });
}

export function problemOf(error: unknown): RentalProblem {
  if (error instanceof CalendarFetchError) return error.problem;
  if (error instanceof RentalCalendarFormatError) return "not_ical";
  return "failed";
}

/** Reads a link once and returns its stays, or the problem. Used to check a link before saving it. */
export async function tryRentalLink(url: string, timeZone: string): Promise<{ stays: ParsedStay[] } | { problem: RentalProblem }> {
  try {
    const text = await fetchRentalCalendarText(url);
    return { stays: parseRentalCalendar(text, dateInMaintenanceTimeZone(timeZone), timeZone) };
  } catch (error) {
    return { problem: problemOf(error) };
  }
}

// ── Property settings ───────────────────────────────────────────────────────

export interface RentalPropertySettings { checkInTime: string; checkOutTime: string; timeZone: string; checklist: string[] }

export const DEFAULT_RENTAL_SETTINGS: RentalPropertySettings = { checkInTime: "16:00", checkOutTime: "11:00", timeZone: "UTC", checklist: [] };

export async function rentalSettings(propertyId: number): Promise<RentalPropertySettings> {
  const [row] = await db.select().from(rentalPropertiesTable).where(eq(rentalPropertiesTable.propertyId, propertyId)).limit(1);
  if (!row) return { ...DEFAULT_RENTAL_SETTINGS };
  return {
    checkInTime: row.checkInTime,
    checkOutTime: row.checkOutTime,
    timeZone: resolveMaintenanceTimeZone(row.timeZone) ?? "UTC",
    checklist: Array.isArray(row.checklist) ? row.checklist : [],
  };
}

export async function saveRentalSettings(householdId: number, propertyId: number, changes: Partial<RentalPropertySettings>): Promise<void> {
  const values = {
    ...(changes.checkInTime !== undefined && { checkInTime: changes.checkInTime }),
    ...(changes.checkOutTime !== undefined && { checkOutTime: changes.checkOutTime }),
    ...(changes.timeZone !== undefined && { timeZone: changes.timeZone }),
    ...(changes.checklist !== undefined && { checklist: changes.checklist }),
  };
  await db.insert(rentalPropertiesTable).values({ householdId, propertyId, ...values })
    .onConflictDoUpdate({ target: rentalPropertiesTable.propertyId, set: { ...values, updatedAt: sql`now()` } });
}

// ── Reading calendars ───────────────────────────────────────────────────────

type CalendarRow = typeof rentalCalendarsTable.$inferSelect;
const running = new Map<number, Promise<void>>();

/**
 * Reads one calendar and applies what changed, in one transaction. A failure
 * keeps every stay as it was and records why (shown in Settings).
 * Joins a read of the same calendar that's already running.
 */
export function syncRentalCalendar(calendar: CalendarRow): Promise<void> {
  const already = running.get(calendar.id);
  if (already) return already;
  const job = readAndApply(calendar).finally(() => running.delete(calendar.id));
  running.set(calendar.id, job);
  return job;
}

async function readAndApply(calendar: CalendarRow): Promise<void> {
  const settings = await rentalSettings(calendar.propertyId);
  const today = dateInMaintenanceTimeZone(settings.timeZone);
  await db.update(rentalCalendarsTable).set({ lastAttemptAt: new Date() }).where(eq(rentalCalendarsTable.id, calendar.id));
  let problem: RentalProblem | null = null;
  try {
    const url = openRentalLink(calendar.urlEncrypted, calendar.householdId, calendar.propertyId);
    if (!url) {
      problem = "unreadable";
    } else {
      const stays = parseRentalCalendar(await fetchRentalCalendarText(url), today, settings.timeZone);
      const suspicious = await applyStays(calendar, stays, today);
      if (suspicious) problem = "empty";
    }
  } catch (error) {
    problem = problemOf(error);
  }
  if (problem) {
    // The problem code and the calendar's id only: never the link or the feed.
    console.warn("Rental calendar read failed", { calendarId: calendar.id, problem });
    await db.update(rentalCalendarsTable).set({
      problem,
      failingSince: sql`coalesce(${rentalCalendarsTable.failingSince}, now())`,
    }).where(eq(rentalCalendarsTable.id, calendar.id));
  } else {
    await db.update(rentalCalendarsTable).set({ problem: null, failingSince: null, lastSyncedAt: new Date() })
      .where(eq(rentalCalendarsTable.id, calendar.id));
  }
}

/** Returns true when the feed came back empty and nothing was cancelled because of it. */
export async function applyStays(calendar: Pick<CalendarRow, "id" | "householdId" | "propertyId">, stays: ParsedStay[], today: string): Promise<boolean> {
  return db.transaction(async tx => {
    const existing = await tx.select({
      id: rentalStaysTable.id, uidHash: rentalStaysTable.uidHash, kind: rentalStaysTable.kind,
      checkIn: rentalStaysTable.checkIn, checkOut: rentalStaysTable.checkOut, cancelledAt: rentalStaysTable.cancelledAt,
    }).from(rentalStaysTable).where(eq(rentalStaysTable.calendarId, calendar.id)).for("update");
    const plan = planRentalSync(existing, stays, today);
    if (plan.insert.length > 0) {
      await tx.insert(rentalStaysTable).values(plan.insert.map(stay => ({
        householdId: calendar.householdId, propertyId: calendar.propertyId, calendarId: calendar.id,
        uidHash: stay.uidHash, kind: stay.kind, checkIn: stay.checkIn, checkOut: stay.checkOut,
      }))).onConflictDoNothing();
    }
    for (const change of plan.update) {
      await tx.update(rentalStaysTable)
        .set({ kind: change.kind, checkIn: change.checkIn, checkOut: change.checkOut, cancelledAt: null, updatedAt: sql`now()` })
        .where(eq(rentalStaysTable.id, change.id));
    }
    if (plan.cancel.length > 0) {
      await tx.update(rentalStaysTable).set({ cancelledAt: sql`now()`, updatedAt: sql`now()` })
        .where(inArray(rentalStaysTable.id, plan.cancel));
    }
    // Old history goes: cancelled stays never cleaned, and anything long past.
    await tx.delete(rentalStaysTable).where(and(
      eq(rentalStaysTable.calendarId, calendar.id),
      or(
        and(sql`${rentalStaysTable.cancelledAt} is not null`, isNull(rentalStaysTable.cleanedAt), lt(rentalStaysTable.checkOut, today)),
        lt(rentalStaysTable.checkOut, addMaintenanceDays(today, -400)),
      ),
    ));
    return plan.suspiciousEmpty;
  });
}

async function calendarsOf(propertyIds: number[]): Promise<CalendarRow[]> {
  if (propertyIds.length === 0) return [];
  return db.select().from(rentalCalendarsTable).where(inArray(rentalCalendarsTable.propertyId, propertyIds)).orderBy(rentalCalendarsTable.id);
}

/**
 * Reads the properties' calendars that are due (an hour since the last try).
 * A calendar never read is waited for, briefly; the rest refresh behind the
 * answer and show on the next load.
 */
export async function refreshStaleCalendars(propertyIds: number[], now = Date.now()): Promise<void> {
  const calendars = await calendarsOf(propertyIds);
  const due = calendars.filter(calendar => !calendar.lastAttemptAt || now - calendar.lastAttemptAt.getTime() >= SYNC_EVERY_MS);
  const waitFor: Promise<void>[] = [];
  for (const calendar of due) {
    const job = syncRentalCalendar(calendar).catch(error => {
      console.warn("Rental calendar refresh failed", { calendarId: calendar.id, error: (error as Error)?.name });
    });
    if (!calendar.lastSyncedAt) waitFor.push(job);
  }
  if (waitFor.length === 0) return;
  let timer: NodeJS.Timeout | undefined;
  await Promise.race([Promise.all(waitFor), new Promise<void>(resolve => { timer = setTimeout(resolve, FIRST_READ_WAIT_MS); timer.unref?.(); })]);
  clearTimeout(timer);
}

// ── What the app shows ──────────────────────────────────────────────────────

export interface CalendarStatus {
  id: string;
  label: string;
  source: string;
  lastSyncedAt: string | null;
  problem: string | null;
  failingSince: string | null;
}

export function calendarStatus(calendar: CalendarRow): CalendarStatus {
  return {
    id: String(calendar.id),
    label: calendar.label,
    source: calendar.sourceHost,
    lastSyncedAt: calendar.lastSyncedAt?.toISOString() ?? null,
    problem: calendar.problem,
    failingSince: calendar.failingSince?.toISOString() ?? null,
  };
}

export interface PropertyTurnovers {
  propertyId: string;
  connected: boolean;
  calendars: CalendarStatus[];
  settings: Omit<RentalPropertySettings, "timeZone">;
  today: string;
  cleanings: Turnover[];
  /** Stays from today on (guests and blocked dates), for the list. */
  stays: Array<{ checkIn: string; checkOut: string; kind: "reserved" | "blocked" }>;
}

/** A property's turnovers, with `today` in the caller's time zone (the household's). */
export async function propertyTurnovers(propertyId: number, timeZone: string, refresh = true): Promise<PropertyTurnovers> {
  if (refresh) await refreshStaleCalendars([propertyId]);
  const [calendars, settings] = await Promise.all([calendarsOf([propertyId]), rentalSettings(propertyId)]);
  const today = dateInMaintenanceTimeZone(timeZone);
  const rows = calendars.length === 0 ? [] : await db.select().from(rentalStaysTable).where(and(
    eq(rentalStaysTable.propertyId, propertyId),
    gte(rentalStaysTable.checkOut, addMaintenanceDays(today, -OVERDUE_DAYS)),
  )).orderBy(rentalStaysTable.checkIn);
  const stays = rows.map(row => ({ ...row, checklistDone: Array.isArray(row.checklistDone) ? row.checklistDone : [] }));
  const seen = new Set<string>();
  const upcoming = stays
    .filter(stay => !stay.cancelledAt && stay.checkOut >= today)
    .filter(stay => {
      const key = `${stay.kind}|${stay.checkIn}|${stay.checkOut}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .slice(0, 40)
    .map(stay => ({ checkIn: stay.checkIn, checkOut: stay.checkOut, kind: stay.kind }));
  return {
    propertyId: String(propertyId),
    connected: calendars.length > 0,
    calendars: calendars.map(calendarStatus),
    settings: { checkInTime: settings.checkInTime, checkOutTime: settings.checkOutTime, checklist: settings.checklist },
    today,
    cleanings: turnoversFrom(stays, today),
    stays: upcoming,
  };
}

/**
 * For Home: each property's next cleaning not yet done, within a week (or
 * overdue). Reads the database only, never a calendar.
 */
export async function upcomingCleanings(householdId: number, propertyIds: number[], timeZone: string) {
  if (propertyIds.length === 0) return [];
  const calendars = await db.select({ propertyId: rentalCalendarsTable.propertyId }).from(rentalCalendarsTable)
    .where(and(eq(rentalCalendarsTable.householdId, householdId), inArray(rentalCalendarsTable.propertyId, propertyIds)));
  const withCalendars = [...new Set(calendars.map(row => row.propertyId))];
  if (withCalendars.length === 0) return [];
  // Due calendars are re-read behind the answer, so Home stays fast.
  void refreshStaleCalendars(withCalendars).catch(() => undefined);
  const properties = await db.select({ id: propertiesTable.id, name: propertiesTable.name })
    .from(propertiesTable).where(inArray(propertiesTable.id, withCalendars));
  const today = dateInMaintenanceTimeZone(timeZone);
  const weekOut = addMaintenanceDays(today, 7);
  const result = [];
  for (const property of properties) {
    const turnovers = await propertyTurnovers(property.id, timeZone, false);
    const next = turnovers.cleanings.find(cleaning => cleaning.status !== "done" && cleaning.date <= weekOut);
    if (next) {
      result.push({
        propertyId: String(property.id),
        propertyName: property.name,
        checkInTime: turnovers.settings.checkInTime,
        ...next,
      });
    }
  }
  return result.sort((a, b) => a.date.localeCompare(b.date));
}
