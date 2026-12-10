import { lookup } from "node:dns";
import { request } from "node:https";
import { BlockList, isIP, type LookupFunction } from "node:net";
import ical, { type VEvent } from "node-ical";

export interface KioskCalendarEvent {
  id: string;
  title: string;
  /** ISO timestamp, or YYYY-MM-DD for all-day events. */
  start: string;
  end: string | null;
  allDay: boolean;
  calendar: string;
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
}

const CACHE_MS = 10 * 60_000;
const FETCH_TIMEOUT_MS = 8_000;
const calendarCache = new Map<string, { at: number; events: KioskCalendarEvent[] }>();
let weatherCache: { at: number; key: string; value: KioskWeather } | null = null;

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

const MAX_CALENDAR_BYTES = 2 * 1024 * 1024;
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
    callback(null, list[0].address, list[0].family);
  });
};

/**
 * GET a calendar link: public https hosts only, at most 2 MB, a few
 * redirects (each one checked like the original link), 8 seconds overall.
 */
function fetchCalendarText(url: string, deadline = Date.now() + FETCH_TIMEOUT_MS, redirects = 0): Promise<string> {
  return new Promise((resolve, reject) => {
    const remaining = deadline - Date.now();
    if (remaining <= 0) return reject(new Error("Calendar took too long"));
    const req = request(url, {
      method: "GET",
      lookup: publicOnlyLookup,
      timeout: remaining,
      headers: { Accept: "text/calendar, text/plain, */*", "Accept-Encoding": "identity", "User-Agent": "HomeHub calendar" },
    }, response => {
      const status = response.statusCode ?? 0;
      if (status >= 300 && status < 400 && response.headers.location) {
        response.resume();
        const next = normalizeCalendarUrl(new URL(response.headers.location, url).toString());
        if (!next || redirects >= MAX_REDIRECTS) return reject(new Error("Calendar redirected somewhere HomeHub won't follow"));
        return resolve(fetchCalendarText(next, deadline, redirects + 1));
      }
      if (status < 200 || status >= 300) {
        response.resume();
        return reject(new Error(`Calendar returned ${status}`));
      }
      if (Number(response.headers["content-length"]) > MAX_CALENDAR_BYTES) {
        response.destroy();
        return reject(new Error("Calendar is too large"));
      }
      const chunks: Buffer[] = [];
      let size = 0;
      response.on("data", (chunk: Buffer) => {
        size += chunk.length;
        if (size > MAX_CALENDAR_BYTES) {
          response.destroy();
          reject(new Error("Calendar is too large"));
          return;
        }
        chunks.push(chunk);
      });
      response.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
      response.on("error", reject);
    });
    req.on("timeout", () => req.destroy(new Error("Calendar took too long")));
    req.on("error", reject);
    req.end();
  });
}

/** rrule's frequencies: HOURLY = 4, MINUTELY = 5, SECONDLY = 6. A family calendar never needs those. */
function tooFrequent(event: VEvent): boolean {
  const freq = (event.rrule as unknown as { options?: { freq?: number } } | undefined)?.options?.freq;
  return typeof freq === "number" && freq >= 4;
}

function localDateOnly(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

export async function fetchCalendarEvents(label: string, url: string, from: Date, to: Date): Promise<KioskCalendarEvent[]> {
  const cached = calendarCache.get(url);
  if (cached && Date.now() - cached.at < CACHE_MS) return cached.events;

  if (!normalizeCalendarUrl(url)) throw new Error(`Calendar "${label}" has a link HomeHub won't fetch`);
  const text = await fetchCalendarText(url);
  if (!text.slice(0, 2048).includes("BEGIN:VCALENDAR")) throw new Error(`Calendar "${label}" isn't an iCal calendar`);
  const parsed = ical.parseICS(text);

  const events: KioskCalendarEvent[] = [];
  for (const item of Object.values(parsed)) {
    if (!item || item.type !== "VEVENT") continue;
    const event = item as VEvent;
    if (events.length >= MAX_EVENTS_PER_CALENDAR) break;
    if (tooFrequent(event)) continue;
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
      events.push({
        id: `${label}:${event.uid}:${start.toISOString()}`,
        title: summary?.trim() || "(No title)",
        start: allDay ? localDateOnly(start) : start.toISOString(),
        end: end ? (allDay ? localDateOnly(end) : end.toISOString()) : null,
        allDay,
        calendar: label,
      });
    }
  }
  if (calendarCache.size >= 50) calendarCache.delete(calendarCache.keys().next().value!);
  calendarCache.set(url, { at: Date.now(), events });
  return events;
}

export async function getKioskCalendar(
  sources: Array<{ label: string; url: string }>,
  days = 14,
): Promise<{ events: KioskCalendarEvent[]; errors: string[] }> {
  const from = new Date(Date.now() - 24 * 60 * 60_000);
  const to = new Date(Date.now() + days * 24 * 60 * 60_000);
  const results = await Promise.allSettled(sources.map(source => fetchCalendarEvents(source.label, source.url, from, to)));
  const events: KioskCalendarEvent[] = [];
  const errors: string[] = [];
  results.forEach((result, index) => {
    if (result.status === "fulfilled") events.push(...result.value);
    else errors.push(sources[index].label);
  });
  events.sort((a, b) => a.start.localeCompare(b.start));
  return { events, errors };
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

export async function getKioskWeather(latitude: number, longitude: number): Promise<KioskWeather | null> {
  const key = `${latitude},${longitude}`;
  if (weatherCache && weatherCache.key === key && Date.now() - weatherCache.at < 15 * 60_000) return weatherCache.value;
  try {
    const url = new URL("https://api.open-meteo.com/v1/forecast");
    url.searchParams.set("latitude", String(latitude));
    url.searchParams.set("longitude", String(longitude));
    url.searchParams.set("current", "temperature_2m,apparent_temperature,relative_humidity_2m,wind_speed_10m,weather_code,is_day");
    url.searchParams.set("daily", "weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max,cloud_cover_mean,sunrise,sunset");
    url.searchParams.set("temperature_unit", "fahrenheit");
    url.searchParams.set("wind_speed_unit", "mph");
    url.searchParams.set("timezone", "auto");
    url.searchParams.set("forecast_days", "5");
    const response = await fetch(url, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
    if (!response.ok) return weatherCache?.key === key ? weatherCache.value : null;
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
    };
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
    };
    weatherCache = { at: Date.now(), key, value };
    return value;
  } catch {
    return weatherCache?.key === key ? weatherCache.value : null;
  }
}
