import { createHash } from "node:crypto";
import { fetchPublicText } from "./kioskFeeds";

/**
 * Active National Weather Service alerts for the household's weather place
 * (Settings → Calendar & weather), for the wall screen's "breaking news"
 * banner and for Homie ("is there a weather warning?"). The server reads
 * api.weather.gov (free, US only, no key) and passes on a short, cleaned
 * copy; the tablet never contacts weather.gov. Only the place, rounded to two
 * decimals, is sent. weather.gov asks for a User-Agent naming the app: it gets
 * a generic one, with no contact details.
 *
 * Cached 5 minutes per place. A failure backs off from 1 minute, doubling to
 * 15, and the last good list is used for up to an hour meanwhile. Expired
 * alerts are always dropped by their own end time.
 */

export type WeatherAlertLevel = "warning" | "watch" | "advisory";

export interface WeatherAlert {
  /** A short hash of NWS's id: stable across reads, nothing else. */
  id: string;
  /** "Winter Storm Warning" */
  event: string;
  level: WeatherAlertLevel;
  /** ISO time it ends (NWS "ends", else "expires"), or null if NWS gives none. */
  endsAt: string | null;
  /** ISO time it starts (onset, else effective), or null. */
  startsAt: string | null;
  /** NWS's one-line headline, or null. */
  headline: string | null;
  /** The full text, paragraphs separated by blank lines. */
  description: string;
  /** What to do, or null. */
  instruction: string | null;
}

const API = "https://api.weather.gov/alerts/active";
export const WEATHER_ALERTS_USER_AGENT = "HomeHub family wall screen";
const FRESH_MS = 5 * 60_000;
const STALE_OK_MS = 60 * 60_000;
const BACKOFF_START_MS = 60_000;
const BACKOFF_MAX_MS = 15 * 60_000;
const MAX_BYTES = 2 * 1024 * 1024;
const TIMEOUT_MS = 8_000;
const MAX_ALERTS = 5;
const ORDER: Record<WeatherAlertLevel, number> = { warning: 0, watch: 1, advisory: 2 };

/** Warnings red, watches orange, everything else (advisories, statements) yellow. */
export function alertLevel(event: string): WeatherAlertLevel {
  if (/\bwarning\b/i.test(event)) return "warning";
  if (/\bwatch\b/i.test(event)) return "watch";
  return "advisory";
}

/** Plain text: no control characters, NWS's hard-wrapped lines joined into paragraphs, capped. */
export function cleanAlertText(value: unknown, max: number): string {
  if (typeof value !== "string") return "";
  const text = value
    .replace(/\r\n?/g, "\n")
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f​-‏‪-‮⁦-⁩]/g, "")
    .split(/\n\s*\n/)
    .map(paragraph => paragraph.replace(/\s*\n\s*/g, " ").replace(/\s+/g, " ").trim())
    .filter(Boolean)
    .join("\n\n");
  return text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text;
}

const isoOrNull = (value: unknown): string | null => {
  if (typeof value !== "string") return null;
  const time = Date.parse(value);
  return Number.isFinite(time) ? new Date(time).toISOString() : null;
};

/** The alerts in a weather.gov answer that are real, current and not cancellations; most serious first. Throws on a non-answer. */
export function parseWeatherAlerts(body: unknown, now = Date.now()): WeatherAlert[] {
  const features = (body as { features?: unknown } | null)?.features;
  if (!Array.isArray(features)) throw new Error("Not a weather.gov alerts answer");
  const seen = new Set<string>();
  const alerts = features.flatMap((feature): WeatherAlert[] => {
    const p = (feature as { properties?: Record<string, unknown> } | null)?.properties;
    if (!p || p.status !== "Actual" || p.messageType === "Cancel") return [];
    const event = cleanAlertText(p.event, 80);
    if (!event) return [];
    const endsAt = isoOrNull(p.ends) ?? isoOrNull(p.expires);
    if (endsAt && Date.parse(endsAt) <= now) return [];
    // An update repeats the same event: keep one per event and end time.
    const key = `${event}|${endsAt}`;
    if (seen.has(key)) return [];
    seen.add(key);
    const rawId = typeof p.id === "string" ? p.id : key;
    return [{
      id: createHash("sha256").update(rawId).digest("hex").slice(0, 16),
      event,
      level: alertLevel(event),
      endsAt,
      startsAt: isoOrNull(p.onset) ?? isoOrNull(p.effective),
      headline: cleanAlertText(p.headline, 240) || null,
      description: cleanAlertText(p.description, 2400),
      instruction: cleanAlertText(p.instruction, 1200) || null,
    }];
  });
  return alerts
    .sort((a, b) => ORDER[a.level] - ORDER[b.level] || (a.endsAt ?? "9").localeCompare(b.endsAt ?? "9"))
    .slice(0, MAX_ALERTS);
}

/** The one address ever fetched: weather.gov takes at most 4 decimals; two (about a kilometre) is plenty for "which county". */
export function alertsUrl(latitude: number, longitude: number): string {
  return `${API}?point=${latitude.toFixed(2)},${longitude.toFixed(2)}&status=actual`;
}

const allowWeatherGov = (url: URL) => url.protocol === "https:" && url.hostname === "api.weather.gov";

interface CacheEntry { at: number; alerts: WeatherAlert[] }
const cache = new Map<string, CacheEntry>();
const failures = new Map<string, { at: number; wait: number }>();
const running = new Map<string, Promise<WeatherAlert[]>>();

type Reader = (url: string) => Promise<WeatherAlert[]>;
const readFromWeatherGov: Reader = async url => {
  const text = await fetchPublicText(url, { maxBytes: MAX_BYTES, timeoutMs: TIMEOUT_MS, accept: "application/geo+json", userAgent: WEATHER_ALERTS_USER_AGENT, allowUrl: allowWeatherGov });
  return parseWeatherAlerts(JSON.parse(text));
};
let reader: Reader = readFromWeatherGov;

/** Tests only: replace the network read, and forget what's cached. */
export function setWeatherAlertsReaderForTests(next: Reader | null): void {
  reader = next ?? readFromWeatherGov;
  cache.clear(); failures.clear(); running.clear();
}

const stillOn = (alerts: WeatherAlert[]) => alerts.filter(alert => !alert.endsAt || Date.parse(alert.endsAt) > Date.now());

/** Active alerts for the place, or null when they can't be read and nothing recent is cached. Never throws. */
export async function getWeatherAlerts(latitude: number, longitude: number): Promise<WeatherAlert[] | null> {
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return null;
  const url = alertsUrl(latitude, longitude);
  const now = Date.now();
  const cached = cache.get(url);
  if (cached && now - cached.at < FRESH_MS) return stillOn(cached.alerts);
  const usable = cached && now - cached.at < STALE_OK_MS ? stillOn(cached.alerts) : null;
  const failure = failures.get(url);
  if (failure && now - failure.at < failure.wait) return usable;
  let read = running.get(url);
  if (!read) {
    read = reader(url)
      .then(alerts => {
        failures.delete(url);
        if (!cache.has(url) && cache.size >= 50) cache.delete(cache.keys().next().value!);
        cache.set(url, { at: Date.now(), alerts });
        return alerts;
      }, (err: unknown) => {
        const wait = failure ? Math.min(BACKOFF_MAX_MS, failure.wait * 2) : BACKOFF_START_MS;
        if (!failures.has(url) && failures.size >= 50) failures.delete(failures.keys().next().value!);
        failures.set(url, { at: Date.now(), wait });
        throw err;
      })
      .finally(() => running.delete(url));
    running.set(url, read);
  }
  try {
    return stillOn(await read);
  } catch {
    return usable;
  }
}

const until = (iso: string, timeZone: string | undefined) => {
  try {
    return new Date(iso).toLocaleString("en-US", { weekday: "long", hour: "numeric", minute: "2-digit", timeZone });
  } catch {
    return new Date(iso).toLocaleString("en-US", { weekday: "long", hour: "numeric", minute: "2-digit" });
  }
};

/** What Homie says for "is there a weather warning?" (free, never the AI). */
export function weatherAlertsReply(alerts: WeatherAlert[] | null, configured: boolean, timeZone?: string): string {
  if (!configured) return "The weather place isn't set up on this screen yet.";
  if (alerts === null) return "Sorry, I couldn't check for weather alerts just now.";
  if (alerts.length === 0) return "There are no weather alerts right now.";
  const parts = alerts.slice(0, 3).map(alert => `a ${alert.event}${alert.endsAt ? ` until ${until(alert.endsAt, timeZone)}` : ""}`);
  const list = parts.length === 1 ? parts[0] : `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}`;
  return `There's ${list}.${alerts.length > 3 ? ` And ${alerts.length - 3} more.` : ""}`;
}
