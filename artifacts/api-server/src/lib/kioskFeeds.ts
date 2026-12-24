import { lookup } from "node:dns";
import { request } from "node:https";
import { BlockList, isIP, type LookupFunction } from "node:net";
import ical, { type VEvent } from "node-ical";
import { MAX_REPEATS_EXPANDED, tooFrequent, tooManyExdates } from "./icalRepeats";
import { eventSortKey, isGameSchedule } from "./calendarSorting";
import { attendeeName, contentKey, seriesKey, type EventDetails } from "./calendarPeople";

export interface KioskCalendarEvent {
  id: string;
  title: string;
  /** ISO timestamp, or YYYY-MM-DD for all-day events. */
  start: string;
  end: string | null;
  allDay: boolean;
  calendar: string;
  /**
   * Which calendar and title this is, hashed (lib/calendarSorting.ts), for
   * sorting family from work events. Server-side only: the wall screen's
   * summary drops it.
   */
  sortKey: string;
  /** Hashes for who the event is for (lib/calendarPeople.ts). Server-side only. */
  seriesKey: string;
  contentKey: string;
  /** Description and attendee names, for working out who it's for. Server-side only, never logged. */
  details: EventDetails;
}

function textOf(value: unknown): string {
  if (typeof value === "string") return value;
  const val = (value as { val?: unknown } | null)?.val;
  return typeof val === "string" ? val : "";
}

/** Description (cut to 2,000 characters here; the AI gets less) and up to 20 attendee/organizer names. */
function detailsOf(event: VEvent): EventDetails {
  const raw = (event as unknown as { attendee?: unknown }).attendee;
  const list = Array.isArray(raw) ? raw : raw ? [raw] : [];
  const organizer = (event as unknown as { organizer?: unknown }).organizer;
  const names = [...list, ...(organizer ? [organizer] : [])].slice(0, 40).map(attendeeName).filter((name): name is string => !!name);
  return { description: textOf(event.description).slice(0, 2_000), attendees: [...new Set(names)].slice(0, 20) };
}

export interface KioskWeather {
  temperatureF: number;
  feelsLikeF: number;
  windMph: number;
  humidityPct: number;
  code: number;
  isDay: boolean;
  highF: number;
  lowF: number;
  rainChancePct: number;
  /** Local wall-clock times such as "2026-10-07T07:21", in the forecast location's time zone. */
  sunrise: string | null;
  sunset: string | null;
  forecast: Array<{ date: string; highF: number; lowF: number; code: number; rainChancePct: number }>;
  /**
   * Today's and tomorrow's hours (the forecast place's own clock, "2026-12-11T13:00"),
   * for the wall screen's morning / midday / evening and recess. Missing from older servers.
   */
  hourly?: KioskWeatherHour[];
  /** The forecast place's offset from UTC, so "now" there can be worked out (what to wear, radar). */
  utcOffsetSeconds?: number;
}

export interface KioskWeatherHour {
  time: string;
  tempF: number;
  feelsLikeF: number;
  code: number;
  isDay: boolean;
  /** Snow on the ground, in inches (Open-Meteo's model; rough). */
  snowDepthIn: number;
  /** Chance of rain or snow that hour, 0–100 (null when Open-Meteo has none). */
  precipChancePct?: number | null;
  /** New snow that hour, in inches. */
  snowfallIn?: number;
  windMph?: number;
}

const CACHE_MS = 10 * 60_000;
const FETCH_TIMEOUT_MS = 8_000;
/** Busy calendars (a work account with years of history) can take a while to export. */
const CALENDAR_TIMEOUT_MS = 20_000;
const calendarCache = new Map<string, { at: number; events: KioskCalendarEvent[] }>();
const calendarFetches = new Map<string, Promise<KioskCalendarEvent[]>>();
/** `since`: when this run of failures began (a success ends it). */
const calendarFailures = new Map<string, { at: number; since: number; error: unknown }>();
const FAILURE_COOLDOWN_MS = 5 * 60_000;
/** An older copy is still worth showing while a fresh one downloads: events two days old are mostly still right. */
const STALE_OK_MS = 3 * 24 * 60 * 60_000;
/** How far back calendars are read: the start of the current Monday-based week, with a day to spare. */
const PAST_DAYS = 8;
/** The wall screen never waits longer than this for calendars; slower ones fill in on its next refresh. */
export const CALENDAR_WAIT_MS = 3_000;

/**
 * Since when a calendar link has failed every time it was read (null if its
 * last read worked or it hasn't been read). Read-only, from memory.
 */
export function calendarFailingSince(url: string): number | null {
  return calendarFailures.get(url)?.since ?? null;
}

/** A parent pressing "Add calendar" again should really try again. */
export function forgetCalendarFailure(url: string): void {
  calendarFailures.delete(url);
}
const weatherCache = new Map<string, { at: number; value: KioskWeather }>();

/** KIOSK_CALENDAR_ICS_URLS: comma-separated, each either `https://…` or `Label|https://…`. */
export function parseCalendarSources(value: string | undefined): Array<{ label: string; url: string }> {
  const sources: Array<{ label: string; url: string }> = [];
  for (const entry of (value ?? "").split(",")) {
    const trimmed = entry.trim();
    if (!trimmed) continue;
    const separator = trimmed.indexOf("|");
    const label = separator > 0 ? trimmed.slice(0, separator).trim() : `Calendar ${sources.length + 1}`;
    const url = (separator > 0 ? trimmed.slice(separator + 1) : trimmed).trim().replace(/^webcal:/i, "https:");
    if (url.startsWith("https://")) sources.push({ label, url });
  }
  return sources;
}

/**
 * Calendar links are fetched by the server, and a parent can type any link
 * (team sites like TeamSideline publish their own). So a link must be plain
 * https on the default port, and its host must resolve only to public
 * addresses: never Railway's private network, localhost or cloud metadata.
 */
const BLOCKED = new BlockList();
for (const [net, prefix] of [["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16],
  ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15], ["224.0.0.0", 3]] as const) {
  BLOCKED.addSubnet(net, prefix, "ipv4");
}
for (const [net, prefix] of [["::", 96], ["64:ff9b::", 96], ["64:ff9b:1::", 48], ["2001::", 32], ["2002::", 16], ["fec0::", 10], ["fc00::", 7], ["fe80::", 10], ["ff00::", 8]] as const) {
  BLOCKED.addSubnet(net, prefix, "ipv6");
}

export function isPublicAddress(address: string): boolean {
  // IPv4 written as IPv6 (::ffff:10.0.0.1) is judged as the IPv4 address.
  // (A ::ffff:0:0/96 rule can't do it: Node's BlockList matches it against every IPv4 address.)
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(address);
  if (mapped) return isPublicAddress(mapped[1]);
  const mappedHex = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i.exec(address);
  if (mappedHex) {
    const high = parseInt(mappedHex[1], 16);
    const low = parseInt(mappedHex[2], 16);
    return isPublicAddress(`${high >> 8}.${high & 255}.${low >> 8}.${low & 255}`);
  }
  const family = isIP(address);
  if (family === 0) return false;
  return !BLOCKED.check(address, family === 4 ? "ipv4" : "ipv6");
}

/** A cleaned-up https link if it looks like a calendar link HomeHub may fetch, else null. */
export function normalizeCalendarUrl(value: unknown): string | null {
  if (typeof value !== "string") return null;
  let url: URL;
  try {
    url = new URL(value.trim().replace(/^webcals?:/i, "https:"));
  } catch {
    return null;
  }
  const host = url.hostname.toLowerCase();
  if (url.protocol !== "https:" || url.username || url.password || url.port) return null;
  if (isIP(host.replace(/^\[|\]$/g, "")) !== 0 || !host.includes(".")) return null;
  if (/(^|\.)(localhost|internal|local|lan|home|arpa)$/.test(host)) return null;
  return url.toString();
}

// A Google Workspace calendar exports its whole history, which for a busy
// account is several megabytes; parsing is still bounded by the event cap.
const MAX_CALENDAR_BYTES = 15 * 1024 * 1024;

/** Why a calendar couldn't be read, in words Settings can show a parent. */
export type CalendarProblem = "not_found" | "denied" | "too_large" | "timeout" | "not_ical" | "blocked" | "unreachable" | "failed";
export class CalendarFetchError extends Error {
  constructor(readonly problem: CalendarProblem, message: string) {
    super(message);
  }
}
const MAX_EVENTS_PER_CALENDAR = 500;
const MAX_REDIRECTS = 3;

/**
 * DNS lookup that refuses non-public addresses. It runs inside the request
 * itself, so the address checked is the address connected to (no window for
 * DNS rebinding between a check and the fetch).
 */
const publicOnlyLookup: LookupFunction = (hostname, options, callback) => {
  lookup(hostname, { ...options, all: true, verbatim: true }, (error, addresses) => {
    if (error) return callback(error, "", 0);
    const list = addresses as Array<{ address: string; family: number }>;
    if (list.length === 0 || !list.every(entry => isPublicAddress(entry.address))) {
      return callback(Object.assign(new Error("Calendar host is not a public address"), { code: "ENOTPUBLIC" }), "", 0);
    }
    if ((options as { all?: boolean }).all) return (callback as unknown as (e: null, a: typeof list) => void)(null, list);
    const first = list.find(entry => entry.family === 4) ?? list[0];
    callback(null, first.address, first.family);
  });
};

/**
 * GET a calendar link: public https hosts only, at most 15 MB, a few
 * redirects (each one checked like the original link), 20 seconds overall.
 */
function fetchCalendarText(url: string): Promise<string> {
  return fetchPublicText(url, { maxBytes: MAX_CALENDAR_BYTES, timeoutMs: CALENDAR_TIMEOUT_MS, accept: "text/calendar, text/plain, */*", userAgent: "HomeHub calendar" });
}

export interface PublicFetchOptions {
  maxBytes: number;
  timeoutMs: number;
  accept: string;
  userAgent: string;
  /** Extra rule for the link and every redirect (e.g. only Nutrislice's own hosts). */
  allowUrl?: (url: URL) => boolean;
}

/**
 * GET a link a parent gave: public https hosts only (checked inside the
 * connection's own DNS lookup), capped size, a few redirects (each checked
 * like the original), one overall deadline. Failures are CalendarFetchErrors
 * whatever was fetched, so callers can say why in Settings.
 */
export function fetchPublicText(url: string, options: PublicFetchOptions, deadline = Date.now() + options.timeoutMs, redirects = 0): Promise<string> {
  const { maxBytes } = options;
  return new Promise((resolve, reject) => {
    if (options.allowUrl && !options.allowUrl(new URL(url))) return reject(new CalendarFetchError("blocked", "Link isn't one HomeHub will fetch"));
    const remaining = deadline - Date.now();
    if (remaining <= 0) return reject(new CalendarFetchError("timeout", "Calendar took too long"));
    const req = request(url, {
      method: "GET",
      lookup: publicOnlyLookup,
      timeout: remaining,
      headers: { Accept: options.accept, "Accept-Encoding": "identity", "User-Agent": options.userAgent },
    }, response => {
      const status = response.statusCode ?? 0;
      if (status >= 300 && status < 400 && response.headers.location) {
        response.resume();
        // A bad Location must reject, not throw: this callback is outside the
        // Promise executor, so a throw here would crash the whole server.
        let next: string | null = null;
        try {
          next = normalizeCalendarUrl(new URL(response.headers.location, url).toString());
        } catch {
          next = null;
        }
        if (!next || redirects >= MAX_REDIRECTS) return reject(new CalendarFetchError("blocked", "Calendar redirected somewhere HomeHub won't follow"));
        return resolve(fetchPublicText(next, options, deadline, redirects + 1));
      }
      if (status < 200 || status >= 300) {
        response.resume();
        const problem: CalendarProblem = status === 404 || status === 410 ? "not_found" : status === 401 || status === 403 ? "denied" : "failed";
        return reject(new CalendarFetchError(problem, `Calendar returned ${status}`));
      }
      if (Number(response.headers["content-length"]) > maxBytes) {
        response.destroy();
        return reject(new CalendarFetchError("too_large", "Calendar is too large"));
      }
      const chunks: Buffer[] = [];
      let size = 0;
      response.on("data", (chunk: Buffer) => {
        size += chunk.length;
        if (size > maxBytes) {
          response.destroy();
          reject(new CalendarFetchError("too_large", "Calendar is too large"));
          return;
        }
        chunks.push(chunk);
      });
      response.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
      response.on("error", reject);
    });
    // `timeout` above is only an idle timeout; this is the overall deadline,
    // so a host trickling a byte at a time can't hold the fetch open.
    const deadlineTimer = setTimeout(() => req.destroy(new CalendarFetchError("timeout", "Calendar took too long")), remaining);
    req.on("close", () => clearTimeout(deadlineTimer));
    req.on("timeout", () => req.destroy(new CalendarFetchError("timeout", "Calendar took too long")));
    req.on("error", error => reject(error instanceof CalendarFetchError ? error
      : (error as { code?: string }).code === "ENOTPUBLIC" ? new CalendarFetchError("blocked", error.message)
      : new CalendarFetchError("unreachable", error.message)));
    req.end();
  });
}


function localDateOnly(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

export async function fetchCalendarEvents(
  label: string,
  url: string,
  from: Date,
  to: Date,
  // "months" is the app's month view: a longer window, cached apart so the wall screen's copy never changes.
  window: "screen" | "months" = "screen",
): Promise<KioskCalendarEvent[]> {
  const cacheKey = window === "screen" ? url : `${url}#months`;
  const cached = calendarCache.get(cacheKey);
  if (cached && Date.now() - cached.at < CACHE_MS) return cached.events;
  const usable = cached && Date.now() - cached.at < STALE_OK_MS ? cached.events : null;
  const failure = calendarFailures.get(url);
  if (failure && Date.now() - failure.at < FAILURE_COOLDOWN_MS) {
    // Don't refetch a failing or oversized calendar on every poll.
    if (usable) return usable;
    throw failure.error;
  }
  // Join a fetch of the same link that's already running instead of starting another.
  let running = calendarFetches.get(cacheKey);
  if (!running) {
    running = readCalendarEvents(label, url, from, to, cacheKey)
      .then(events => { calendarFailures.delete(url); return events; }, err => {
        const now = Date.now();
        const since = calendarFailures.get(url)?.since ?? now;
        calendarFailures.delete(url);
        if (calendarFailures.size >= 50) calendarFailures.delete(calendarFailures.keys().next().value!);
        calendarFailures.set(url, { at: now, since, error: err });
        throw err;
      })
      .finally(() => calendarFetches.delete(cacheKey));
    calendarFetches.set(cacheKey, running);
  }
  // An older copy answers now and the fresh one lands in the cache for the next
  // poll. (Big calendars take 10+ seconds; the screen shouldn't sit on Loading.)
  if (usable) {
    running.catch(() => undefined);
    return usable;
  }
  return running;
}

async function readCalendarEvents(label: string, url: string, from: Date, to: Date, cacheKey = url): Promise<KioskCalendarEvent[]> {
  if (!normalizeCalendarUrl(url)) throw new CalendarFetchError("blocked", `Calendar "${label}" has a link HomeHub won't fetch`);
  const text = await fetchCalendarText(url);
  if (!text.slice(0, 2048).includes("BEGIN:VCALENDAR")) throw new CalendarFetchError("not_ical", `Calendar "${label}" isn't an iCal calendar`);
  const events = parseCalendarEvents(label, url, text, from, to);
  if (calendarCache.size >= 50) calendarCache.delete(calendarCache.keys().next().value!);
  calendarCache.set(cacheKey, { at: Date.now(), events });
  return events;
}

/**
 * The events in an iCal calendar's text between `from` and `to`, at most
 * MAX_EVENTS_PER_CALENDAR. Repeats faster than daily are skipped before
 * they're expanded (lib/icalRepeats.ts). Exported for tests.
 */
export function parseCalendarEvents(label: string, url: string, text: string, from: Date, to: Date): KioskCalendarEvent[] {
  const parsed = ical.parseICS(text);

  const events: KioskCalendarEvent[] = [];
  let expanded = 0;
  for (const item of Object.values(parsed)) {
    if (!item || item.type !== "VEVENT") continue;
    const event = item as VEvent;
    if (events.length >= MAX_EVENTS_PER_CALENDAR) break;
    if (tooFrequent(event) || tooManyExdates(event)) continue;
    if (event.rrule && ++expanded > MAX_REPEATS_EXPANDED) continue;
    const details = detailsOf(event);
    const uid = typeof event.uid === "string" && event.uid ? event.uid : textOf(event.summary);
    const instances = event.rrule
      ? ical.expandRecurringEvent(event, { from, to })
      : [{ start: event.start, end: event.end, summary: event.summary, isFullDay: event.datetype === "date" }];
    for (const instance of instances) {
      const start = instance.start as Date | undefined;
      if (!start || start > to) continue;
      const end = (instance.end as Date | undefined) ?? null;
      if ((end ?? start) < from) continue;
      if (events.length >= MAX_EVENTS_PER_CALENDAR) break;
      const allDay = Boolean((instance as { isFullDay?: boolean }).isFullDay);
      const summary = typeof instance.summary === "string" ? instance.summary : (instance.summary as { val?: string } | undefined)?.val;
      const title = summary?.trim() || "(No title)";
      events.push({
        id: `${label}:${event.uid}:${start.toISOString()}`,
        title,
        start: allDay ? localDateOnly(start) : start.toISOString(),
        end: end ? (allDay ? localDateOnly(end) : end.toISOString()) : null,
        allDay,
        calendar: label,
        sortKey: eventSortKey(url, title),
        seriesKey: seriesKey(url, uid),
        contentKey: contentKey(url, uid, title, details),
        details,
      });
    }
  }
  return events;
}

const DAY_MS = 24 * 60 * 60_000;

/** The app's month view: this month and the next two, with a week either side for the grid's edges. */
export function appMonthsWindow(now = new Date()): { from: Date; to: Date } {
  const firstOfMonth = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1);
  const afterThird = Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 3, 1);
  return { from: new Date(firstOfMonth - 8 * DAY_MS), to: new Date(afterThird + 8 * DAY_MS) };
}

/**
 * The household's calendars as the wall screen, the app, Homie and Settings read them. A game
 * schedule (Settings → "Game schedule") is never among them: it isn't even fetched here, so its
 * games can't reach the calendar, the family/work sort, the who-is-it-for pass or the AI.
 * Only getGameScheduleCalendar reads it.
 */
export async function getKioskCalendar(
  sources: Array<{ label: string; url: string; kind?: unknown }>,
  days = 14,
  waitMs = CALENDAR_WAIT_MS,
  window: "screen" | "months" = "screen",
): Promise<{ events: KioskCalendarEvent[]; errors: string[]; pending: string[] }> {
  return readCalendars(sources.filter(source => !isGameSchedule(source)), days, waitMs, window);
}

/**
 * The household's game schedules only (Settings → "Game schedule", e.g. a Calendar Labs team
 * calendar), for the game-time chant (lib/gameChant.ts) and nothing else. The same fetcher, link
 * checks, size and event caps, cache and last-good copy as every other calendar; never sent anywhere.
 */
export async function getGameScheduleCalendar(
  sources: Array<{ label: string; url: string; kind?: unknown }>,
  waitMs = CALENDAR_WAIT_MS,
): Promise<{ events: KioskCalendarEvent[]; errors: string[]; pending: string[] }> {
  return readCalendars(sources.filter(isGameSchedule), 14, waitMs, "screen");
}

async function readCalendars(
  sources: Array<{ label: string; url: string }>,
  days: number,
  waitMs: number,
  window: "screen" | "months",
): Promise<{ events: KioskCalendarEvent[]; errors: string[]; pending: string[] }> {
  // Back to this week's Monday (up to 6 days, plus a day for time zones), so
  // the wall screen's week view shows the days already gone. Everything that
  // only cares about what's ahead (voice, Settings) filters by date itself.
  const months = window === "months" ? appMonthsWindow() : null;
  const from = months?.from ?? new Date(Date.now() - PAST_DAYS * 24 * 60 * 60_000);
  const to = months?.to ?? new Date(Date.now() + days * 24 * 60 * 60_000);
  const results: Array<PromiseSettledResult<KioskCalendarEvent[]> | undefined> = new Array(sources.length);
  // One calendar at a time, so a few big calendars never sit in memory together.
  // It keeps going after the wait below runs out, filling the cache for next time.
  const all = (async () => {
    for (const [index, source] of sources.entries()) {
      results[index] = await fetchCalendarEvents(source.label, source.url, from, to, window)
        .then(value => ({ status: "fulfilled" as const, value }), reason => ({ status: "rejected" as const, reason }));
    }
  })();
  let timer: NodeJS.Timeout | undefined;
  await Promise.race([all, new Promise<void>(resolve => { timer = setTimeout(resolve, waitMs); timer.unref?.(); })]);
  clearTimeout(timer);

  const events: KioskCalendarEvent[] = [];
  const errors: string[] = [];
  const pending: string[] = [];
  sources.forEach((source, index) => {
    const result = results[index];
    if (!result) pending.push(source.label);
    else if (result.status === "fulfilled") events.push(...result.value);
    else errors.push(source.label);
  });
  events.sort((a, b) => a.start.localeCompare(b.start));
  return { events, errors, pending };
}

/**
 * Open-Meteo's daily code reports "cloudy" (3) if any single hour was, so a
 * mostly sunny day gets a cloud icon. For dry days, pick the icon from the
 * day's average cloud cover instead; keep rain, snow, fog and storm codes.
 */
export function dayIconCode(dailyCode: number, cloudMeanPct: number | null | undefined): number {
  if (dailyCode >= 45 || cloudMeanPct === null || cloudMeanPct === undefined) return dailyCode;
  if (cloudMeanPct < 25) return 0;
  if (cloudMeanPct < 50) return 1;
  if (cloudMeanPct < 75) return 2;
  return 3;
}

const WEATHER_FRESH_MS = 15 * 60_000;
const WEATHER_USABLE_MS = 6 * 60 * 60_000;
/** After a forecast that failed, how long before that place is asked for again. */
export const WEATHER_RETRY_MS = 60_000;
const MAX_WEATHER_PLACES = 20;

/**
 * The forecast for a place, asked of Open-Meteo at most once per 15 minutes, or once a minute while it fails,
 * however many screens and requests want it: they share one read.
 */
export async function getKioskWeather(latitude: number, longitude: number): Promise<KioskWeather | null> {
  const key = `${latitude},${longitude}`;
  const kept = weatherCache.get(key);
  if (kept && Date.now() - kept.at < WEATHER_FRESH_MS) return kept.value;
  let read = weatherReads.get(key);
  if (!read) {
    if (Date.now() - (weatherAskedAt.get(key) ?? 0) < WEATHER_RETRY_MS) return kept?.value ?? null;
    rememberCapped(weatherAskedAt, key, Date.now());
    read = readKioskWeather(latitude, longitude).catch(() => null).finally(() => { weatherReads.delete(key); });
    weatherReads.set(key, read);
  }
  // An older forecast answers right away while a fresh one is fetched for next time.
  return kept && Date.now() - kept.at < WEATHER_USABLE_MS ? kept.value : read;
}

const weatherReads = new Map<string, Promise<KioskWeather | null>>();
const weatherAskedAt = new Map<string, number>();

/** Keeps the newest few places. */
function rememberCapped<T>(map: Map<string, T>, key: string, value: T): void {
  map.delete(key);
  map.set(key, value);
  if (map.size > MAX_WEATHER_PLACES) map.delete(map.keys().next().value!);
}

/** For tests. */
export function forgetKioskWeather(): void {
  weatherCache.clear();
  weatherReads.clear();
  weatherAskedAt.clear();
}

async function readKioskWeather(latitude: number, longitude: number): Promise<KioskWeather | null> {
  const key = `${latitude},${longitude}`;
  try {
    const url = new URL("https://api.open-meteo.com/v1/forecast");
    url.searchParams.set("latitude", String(latitude));
    url.searchParams.set("longitude", String(longitude));
    url.searchParams.set("current", "temperature_2m,apparent_temperature,relative_humidity_2m,wind_speed_10m,weather_code,is_day");
    url.searchParams.set("hourly", "temperature_2m,apparent_temperature,weather_code,is_day,snow_depth,precipitation_probability,snowfall,wind_speed_10m");
    url.searchParams.set("daily", "weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max,cloud_cover_mean,sunrise,sunset");
    url.searchParams.set("temperature_unit", "fahrenheit");
    url.searchParams.set("wind_speed_unit", "mph");
    url.searchParams.set("timezone", "auto");
    url.searchParams.set("forecast_days", "5");
    const response = await fetch(url, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
    if (!response.ok) return weatherCache.get(key)?.value ?? null;
    const data = await response.json() as {
      current: {
        temperature_2m: number; apparent_temperature: number; relative_humidity_2m: number;
        wind_speed_10m: number; weather_code: number; is_day: number;
      };
      daily: {
        time: string[]; weather_code: number[]; temperature_2m_max: number[]; temperature_2m_min: number[];
        precipitation_probability_max: Array<number | null>; cloud_cover_mean: Array<number | null>;
        sunrise: string[]; sunset: string[];
      };
      hourly?: {
        time: string[]; temperature_2m: Array<number | null>; apparent_temperature: Array<number | null>;
        weather_code: Array<number | null>; is_day: Array<number | null>; snow_depth: Array<number | null>;
        precipitation_probability?: Array<number | null>; snowfall?: Array<number | null>; wind_speed_10m?: Array<number | null>;
      };
      utc_offset_seconds?: number;
    };
    const twoDays = new Set(data.daily.time.slice(0, 2));
    const hourly: KioskWeatherHour[] = [];
    data.hourly?.time.forEach((time, index) => {
      const temp = data.hourly!.temperature_2m[index];
      const code = data.hourly!.weather_code[index];
      if (!twoDays.has(time.slice(0, 10)) || typeof temp !== "number" || typeof code !== "number") return;
      hourly.push({
        time,
        tempF: Math.round(temp),
        feelsLikeF: Math.round(data.hourly!.apparent_temperature[index] ?? temp),
        code,
        isDay: data.hourly!.is_day[index] === 1,
        // Metres to inches, one decimal.
        snowDepthIn: Math.round((data.hourly!.snow_depth[index] ?? 0) * 39.37 * 10) / 10,
        precipChancePct: typeof data.hourly!.precipitation_probability?.[index] === "number" ? Math.round(data.hourly!.precipitation_probability[index]!) : null,
        // Centimetres to inches, one decimal.
        snowfallIn: Math.round((data.hourly!.snowfall?.[index] ?? 0) / 2.54 * 10) / 10,
        windMph: Math.round(data.hourly!.wind_speed_10m?.[index] ?? 0),
      });
    });
    const forecast = data.daily.time.map((date, index) => ({
      date,
      highF: Math.round(data.daily.temperature_2m_max[index]),
      lowF: Math.round(data.daily.temperature_2m_min[index]),
      code: dayIconCode(data.daily.weather_code[index], data.daily.cloud_cover_mean[index]),
      rainChancePct: Math.round(data.daily.precipitation_probability_max[index] ?? 0),
    }));
    const value: KioskWeather = {
      temperatureF: Math.round(data.current.temperature_2m),
      feelsLikeF: Math.round(data.current.apparent_temperature),
      windMph: Math.round(data.current.wind_speed_10m),
      humidityPct: Math.round(data.current.relative_humidity_2m),
      code: data.current.weather_code,
      isDay: data.current.is_day === 1,
      highF: forecast[0]?.highF ?? Math.round(data.current.temperature_2m),
      lowF: forecast[0]?.lowF ?? Math.round(data.current.temperature_2m),
      rainChancePct: forecast[0]?.rainChancePct ?? 0,
      sunrise: data.daily.sunrise[0] ?? null,
      sunset: data.daily.sunset[0] ?? null,
      forecast,
      hourly,
      utcOffsetSeconds: typeof data.utc_offset_seconds === "number" ? data.utc_offset_seconds : undefined,
    };
    rememberCapped(weatherCache, key, { at: Date.now(), value });
    return value;
  } catch {
    return weatherCache.get(key)?.value ?? null;
  }
}
