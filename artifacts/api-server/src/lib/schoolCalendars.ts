import { randomBytes } from "node:crypto";
import { db, schoolCalendarsTable, type SchoolCalendarCopy } from "@workspace/db";
import { eq, sql } from "drizzle-orm";
import { SCHOOL_CALENDARS_PURPOSE, decryptSecret, encryptSecret } from "./hatchCrypto";
import { CalendarFetchError, fetchPublicText, normalizeCalendarUrl, type CalendarProblem } from "./kioskFeeds";
import {
  cleanMark, combineRotationDays, combineSchoolDays, looksLikeIcal, looksLikeWebPage, parseSchoolCalendar, rotationDaysFrom, schoolDaysFrom,
  type RotationDay, type SchoolDay, type SchoolMark,
} from "./schoolCalendar";

/**
 * The kids' school calendars: iCal links a parent pastes in Settings →
 * Calendar & weather, read by the server exactly like the wall screen's own
 * calendars (lib/kioskFeeds.ts fetchPublicText: public https only, the DNS
 * check inside the connection, every redirect re-checked, size and time
 * capped). The links are stored encrypted (purpose school-calendar-links-v1)
 * and never sent back to a browser. What's kept and handed on is only dates
 * and kinds (lib/schoolCalendar.ts): never event titles, never the link.
 */

export interface SchoolCalendarSource { id: string; label: string; url: string }

export const MAX_SCHOOL_CALENDARS = 4;
const MAX_BYTES = 15 * 1024 * 1024;
const TIMEOUT_MS = 20_000;
/** School calendars change rarely: read every 6 hours. */
const CACHE_MS = 6 * 60 * 60_000;
const FAILURE_COOLDOWN_MS = 15 * 60_000;
/** A stored copy this old is still better than nothing (days off are planned months ahead). */
const COPY_OK_MS = 60 * 24 * 60 * 60_000;
/** The wall screen never waits longer than this the first time; it fills in on the next refresh. */
export const SCHOOL_WAIT_MS = 1_500;

/** Why a school calendar couldn't be read: the calendar feeds' reasons, plus "that's a web page". */
export type SchoolCalendarProblem = CalendarProblem | "web_page";

export class SchoolCalendarError extends Error {
  constructor(readonly problem: SchoolCalendarProblem, message: string) {
    super(message);
  }
}

export function problemOf(err: unknown): SchoolCalendarProblem {
  if (err instanceof SchoolCalendarError || err instanceof CalendarFetchError) return err.problem;
  return "failed";
}

function sessionSecret(): string {
  const secret = process.env.SESSION_SECRET?.trim();
  if (!secret) throw new Error("SESSION_SECRET is required to store school calendar links");
  return secret;
}

export function newCalendarId(): string {
  return randomBytes(6).toString("hex");
}

// ---------------------------------------------------------------------------
// Settings

export interface SchoolCalendarSettings {
  /** False before migration 0098 is applied: nothing can be saved yet. */
  ready: boolean;
  calendars: SchoolCalendarSource[];
  copies: Record<string, SchoolCalendarCopy>;
  departureRules: Record<string, boolean>;
}

function cleanSources(value: unknown): SchoolCalendarSource[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap(item => {
    const source = item as Partial<SchoolCalendarSource> | null;
    if (!source || typeof source.id !== "string" || typeof source.label !== "string" || typeof source.url !== "string") return [];
    const url = normalizeCalendarUrl(source.url);
    return url ? [{ id: source.id, label: source.label, url }] : [];
  }).slice(0, MAX_SCHOOL_CALENDARS);
}

/** What a parent set, or nothing (also before migration 0098 runs). */
export async function getSchoolCalendarSettings(householdId: number): Promise<SchoolCalendarSettings> {
  let ready = true;
  const row = await db.select().from(schoolCalendarsTable).where(eq(schoolCalendarsTable.householdId, householdId))
    .then(rows => rows[0] ?? null)
    .catch(err => {
      const code = (err as { code?: string })?.code;
      // Before migration 0098: nothing set up. Anything else is thrown, so a
      // database hiccup can never look like "no calendars" and be saved over.
      if (code !== "42P01") throw err;
      ready = false;
      return null;
    });
  let calendars: SchoolCalendarSource[] = [];
  if (row?.calendarsEncrypted) {
    const plain = decryptSecret(row.calendarsEncrypted, sessionSecret(), SCHOOL_CALENDARS_PURPOSE);
    try {
      calendars = plain ? cleanSources(JSON.parse(plain)) : [];
    } catch {
      calendars = [];
    }
  }
  const copies = row?.copies && typeof row.copies === "object" ? row.copies : {};
  const departureRules = row?.departureRules && typeof row.departureRules === "object" ? row.departureRules : {};
  return { ready, calendars, copies, departureRules };
}

/** Saves the list; copies of calendars no longer on it are dropped in the same write. */
export async function saveSchoolCalendars(householdId: number, calendars: SchoolCalendarSource[], copies: Record<string, SchoolCalendarCopy>): Promise<void> {
  const encrypted = encryptSecret(JSON.stringify(calendars), sessionSecret(), SCHOOL_CALENDARS_PURPOSE);
  const kept = Object.fromEntries(Object.entries(copies).filter(([id]) => calendars.some(source => source.id === id)));
  await db.insert(schoolCalendarsTable).values({ householdId, calendarsEncrypted: encrypted, copies: kept })
    .onConflictDoUpdate({ target: schoolCalendarsTable.householdId, set: { calendarsEncrypted: encrypted, copies: kept, updatedAt: sql`now()` } });
}

/** Keeps the last good reading of one calendar (dates and kinds only). Only for a calendar still on the list. */
export async function saveCopy(householdId: number, id: string, marks: SchoolMark[]): Promise<void> {
  const copy: SchoolCalendarCopy = { at: new Date().toISOString(), marks };
  await db.update(schoolCalendarsTable)
    .set({ copies: sql`${schoolCalendarsTable.copies} || jsonb_build_object(${id}::text, ${JSON.stringify(copy)}::jsonb)` })
    .where(eq(schoolCalendarsTable.householdId, householdId));
}

export async function saveDepartureRule(householdId: number, departureId: number, follows: boolean): Promise<void> {
  const patch = JSON.stringify({ [String(departureId)]: follows });
  await db.insert(schoolCalendarsTable).values({ householdId, departureRules: { [String(departureId)]: follows } })
    .onConflictDoUpdate({
      target: schoolCalendarsTable.householdId,
      set: { departureRules: sql`${schoolCalendarsTable.departureRules} || ${patch}::jsonb`, updatedAt: sql`now()` },
    });
}

// ---------------------------------------------------------------------------
// Reading a calendar

const cache = new Map<string, { at: number; marks: SchoolMark[] }>();
const running = new Map<string, Promise<SchoolMark[]>>();
const failures = new Map<string, { at: number; since: number; error: unknown }>();

async function readMarks(url: string): Promise<SchoolMark[]> {
  if (!normalizeCalendarUrl(url)) throw new CalendarFetchError("blocked", "School calendar link HomeHub won't fetch");
  const text = await fetchPublicText(url, { maxBytes: MAX_BYTES, timeoutMs: TIMEOUT_MS, accept: "text/calendar, text/plain, */*", userAgent: "HomeHub school calendar" });
  if (!looksLikeIcal(text)) {
    throw looksLikeWebPage(text)
      ? new SchoolCalendarError("web_page", "School calendar link is a web page")
      : new SchoolCalendarError("not_ical", "School calendar link isn't an iCal calendar");
  }
  return parseSchoolCalendar(text);
}

/** One calendar's marks: cached 6 hours, failures held 15 minutes; `fresh` (Settings' add) always reads. */
export function fetchSchoolMarks(url: string, options: { fresh?: boolean } = {}): Promise<SchoolMark[]> {
  const cached = cache.get(url);
  if (!options.fresh && cached && Date.now() - cached.at < CACHE_MS) return Promise.resolve(cached.marks);
  const failure = failures.get(url);
  if (!options.fresh && failure && Date.now() - failure.at < FAILURE_COOLDOWN_MS) return Promise.reject(failure.error);
  let fetch = running.get(url);
  if (!fetch) {
    fetch = readMarks(url)
      .then(marks => {
        failures.delete(url);
        if (cache.size >= 50) cache.delete(cache.keys().next().value!);
        cache.set(url, { at: Date.now(), marks });
        return marks;
      }, err => {
        const now = Date.now();
        const since = failures.get(url)?.since ?? now;
        failures.delete(url);
        if (failures.size >= 50) failures.delete(failures.keys().next().value!);
        failures.set(url, { at: now, since, error: err });
        throw err;
      })
      .finally(() => running.delete(url));
    running.set(url, fetch);
  }
  return fetch;
}

/** Since when a school calendar has failed every read (null if its last read worked). Memory only. */
export function schoolCalendarFailure(url: string): { since: number; problem: SchoolCalendarProblem } | null {
  const failure = failures.get(url);
  return failure ? { since: failure.since, problem: problemOf(failure.error) } : null;
}

function copyMarks(copy: SchoolCalendarCopy | undefined): SchoolMark[] | null {
  if (!copy || typeof copy.at !== "string" || !Array.isArray(copy.marks)) return null;
  if (Date.now() - Date.parse(copy.at) > COPY_OK_MS) return null;
  return copy.marks.map(cleanMark).filter((mark): mark is SchoolMark => mark !== null);
}

/**
 * One calendar's marks for the wall screen and voice: fresh from memory if
 * read in the last 6 hours, else the last good copy (memory or database)
 * while a new read runs in the background, else up to `waitMs` for the read.
 * Null when there's nothing to go on.
 */
async function marksFor(householdId: number, source: SchoolCalendarSource, copy: SchoolCalendarCopy | undefined, waitMs: number): Promise<SchoolMark[] | null> {
  const cached = cache.get(source.url);
  if (cached && Date.now() - cached.at < CACHE_MS) return cached.marks;
  const fallback = cached?.marks ?? copyMarks(copy);
  const reading = fetchSchoolMarks(source.url).then(async marks => {
    // Only a read this call started or joined writes, and only every 6 hours per link.
    await saveCopy(householdId, source.id, marks).catch(err => console.error("Failed to keep a school calendar copy", (err as { code?: string })?.code ?? (err as Error)?.name));
    return marks;
  }, () => null);
  if (fallback) return fallback;
  let timer: NodeJS.Timeout | undefined;
  const result = await Promise.race([reading, new Promise<null>(resolve => { timer = setTimeout(() => resolve(null), waitMs); timer.unref?.(); })]);
  clearTimeout(timer);
  return result;
}

/**
 * The household's school days from `from` to `to` (household-local), all
 * school calendars combined (lib/schoolCalendar.ts combineSchoolDays), and
 * which departures follow them. `days` is null when no school calendar is
 * set up, so callers keep the old rules; an empty list means "set up, and
 * nothing special in that range" (or nothing read yet).
 */
export async function loadSchoolCalendar(householdId: number, timeZone: string, from: string, to: string, waitMs = SCHOOL_WAIT_MS): Promise<{
  days: SchoolDay[] | null;
  departureRules: Record<string, boolean>;
  /** The rotation days ("Day 3") the calendars name from `from` to `to`; empty when none does. */
  rotation: RotationDay[];
}> {
  const settings = await getSchoolCalendarSettings(householdId);
  if (settings.calendars.length === 0) return { days: null, departureRules: settings.departureRules, rotation: [] };
  const perCalendar = await Promise.all(settings.calendars.map(source => marksFor(householdId, source, settings.copies[source.id], waitMs)));
  const read = perCalendar.filter((marks): marks is SchoolMark[] => marks !== null);
  // A calendar of rotation days only (Minnetonka's "Day 1-6" calendar) says nothing about days off: it doesn't
  // vote, or its silence would cancel the district calendar's days off (a day is off only when every calendar agrees).
  const voting = read.filter(marks => marks.some(mark => mark.kind !== "rotation"));
  return {
    days: combineSchoolDays((voting.length ? voting : read).map(marks => schoolDaysFrom(marks, timeZone, from, to))),
    departureRules: settings.departureRules,
    rotation: combineRotationDays(read.map(marks => rotationDaysFrom(marks, timeZone, from, to))),
  };
}

/** For Settings: each calendar's marks as last read (memory or the stored copy), without fetching. */
export function storedMarks(settings: SchoolCalendarSettings): Map<string, { marks: SchoolMark[]; at: string } | null> {
  return new Map(settings.calendars.map(source => {
    const cached = cache.get(source.url);
    if (cached) return [source.id, { marks: cached.marks, at: new Date(cached.at).toISOString() }];
    const marks = copyMarks(settings.copies[source.id]);
    return [source.id, marks ? { marks, at: settings.copies[source.id].at } : null];
  }));
}
