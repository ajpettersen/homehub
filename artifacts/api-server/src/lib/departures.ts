// "Leave in 12 minutes" and countdowns (wall screen → Home): input checks and
// date logic, free of database imports so it can be unit tested on its own.
// Dates and times are the household's own (the screen's time zone).

import { addMaintenanceDays, isDateOnly } from "./maintenanceDates";
import { ALL_DAYS } from "./reminders";

export const DEPARTURE_NAME_MAX = 40;
export const COUNTDOWN_NAME_MAX = 60;
/** Most departures and countdowns one household can have. */
export const MAX_DEPARTURES = 10;
export const MAX_COUNTDOWNS = 30;
/** Dates with another time or none, per departure (a school year's late starts and days off). */
export const MAX_EXCEPTIONS = 60;
/** The full-screen countdown opens this long before (10: shoes and coats, without taking the screen for long). */
export const DEFAULT_WINDOW_MINUTES = 10;
export const MIN_WINDOW_MINUTES = 5;
export const MAX_WINDOW_MINUTES = 30;
/** Family members one departure can be for. */
export const MAX_DEPARTURE_MEMBERS = 8;
/** How far ahead a countdown may be. */
export const MAX_COUNTDOWN_DAYS = 3 * 366;
/** Travel minutes a parent can set for an event series. */
export const MAX_TRAVEL_MINUTES = 180;

const TIME_PATTERN = /^([01]\d|2[0-3]):[0-5]\d$/;

export interface DepartureException { date: string; time: string | null }

export interface DepartureInput {
  name: string;
  time: string;
  days: number;
  exceptions: DepartureException[];
  windowMinutes: number;
  announce: boolean;
  memberIds: number[];
  enabled: boolean;
}

export type ParseResult<T> = { ok: true; value: T } | { ok: false; error: string };

/** One line of plain text, trimmed, or "" if it isn't a string. */
function oneLine(value: unknown): string {
  return typeof value === "string" ? value.replace(/[\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2066-\u2069]+/g, " ").trim().replace(/\s+/g, " ") : "";
}

/**
 * Checks a departure sent by the app. `current` fills in fields a PATCH
 * leaves out; a POST passes null. A departure always has weekdays; dates in
 * `exceptions` change or cancel it on that day (late start, no school).
 */
export function parseDepartureInput(body: unknown, current: DepartureInput | null): ParseResult<DepartureInput> {
  if (!body || typeof body !== "object") return { ok: false, error: "Send the departure as JSON." };
  const input = body as Record<string, unknown>;
  const pick = <K extends keyof DepartureInput>(key: K): unknown => (key in input ? input[key] : current?.[key]);

  const name = oneLine(pick("name"));
  if (!name) return { ok: false, error: "Give it a name, like School bus." };
  if (name.length > DEPARTURE_NAME_MAX) return { ok: false, error: `Keep the name under ${DEPARTURE_NAME_MAX} characters.` };

  const time = pick("time");
  if (typeof time !== "string" || !TIME_PATTERN.test(time)) return { ok: false, error: "Pick a time." };

  const days = Number(pick("days") ?? 0);
  if (!Number.isInteger(days) || days < 1 || days > ALL_DAYS) return { ok: false, error: "Pick the days it runs." };

  const rawExceptions = pick("exceptions") ?? [];
  if (!Array.isArray(rawExceptions)) return { ok: false, error: "Those dates aren't valid." };
  if (rawExceptions.length > MAX_EXCEPTIONS) return { ok: false, error: `Up to ${MAX_EXCEPTIONS} special dates.` };
  const byDate = new Map<string, DepartureException>();
  for (const raw of rawExceptions) {
    const item = raw as { date?: unknown; time?: unknown } | null;
    if (!item || !isDateOnly(item.date)) return { ok: false, error: "One of the special dates isn't valid." };
    const other = item.time === null || item.time === undefined || item.time === "" ? null : item.time;
    if (other !== null && (typeof other !== "string" || !TIME_PATTERN.test(other))) return { ok: false, error: "One of the special times isn't valid." };
    byDate.set(item.date, { date: item.date, time: other as string | null });
  }
  const exceptions = [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date));

  const windowMinutes = Number(pick("windowMinutes") ?? DEFAULT_WINDOW_MINUTES);
  if (!Number.isInteger(windowMinutes) || windowMinutes < MIN_WINDOW_MINUTES || windowMinutes > MAX_WINDOW_MINUTES) {
    return { ok: false, error: `Show it between ${MIN_WINDOW_MINUTES} and ${MAX_WINDOW_MINUTES} minutes before.` };
  }

  const announce = pick("announce") ?? true;
  const enabled = pick("enabled") ?? true;
  if (typeof announce !== "boolean" || typeof enabled !== "boolean") return { ok: false, error: "On/off must be true or false." };

  // Checked against the household's members by the route.
  const rawMembers = pick("memberIds") ?? [];
  if (!Array.isArray(rawMembers) || rawMembers.length > MAX_DEPARTURE_MEMBERS
    || !rawMembers.every(id => Number.isInteger(id) && (id as number) > 0)) return { ok: false, error: "Those people aren't valid." };
  const memberIds = [...new Set(rawMembers as number[])];

  return { ok: true, value: { name, time, days, exceptions, windowMinutes, announce, memberIds, enabled } };
}

/** Sunday = 1 … Saturday = 64, for a household-local date. */
export function dayBit(dateOnly: string): number {
  return 1 << new Date(`${dateOnly}T12:00:00Z`).getUTCDay();
}

/**
 * The departure's time on this household-local day ("HH:MM"), or null when
 * it doesn't run: off, not one of its weekdays, or a special date with no
 * time. A special date with a time runs even on a day it normally doesn't.
 */
export function departureTimeOn(departure: Pick<DepartureInput, "time" | "days" | "exceptions" | "enabled">, dateOnly: string): string | null {
  if (!departure.enabled) return null;
  const special = (departure.exceptions ?? []).find(item => item.date === dateOnly);
  if (special) return special.time;
  return (departure.days & dayBit(dateOnly)) !== 0 ? departure.time : null;
}

/** Departures that sound like the school run follow the school calendar unless a parent said otherwise. */
const SCHOOL_RUN = /\b(school|bus|carpool|car pool|drop[- ]?off|class|classes)\b/i;

/** Whether a departure's countdown follows the school calendar (Settings → School calendar). */
export function followsSchool(departure: { id: number; name: string }, rules: Record<string, boolean> | null | undefined): boolean {
  const rule = rules?.[String(departure.id)];
  return typeof rule === "boolean" ? rule : SCHOOL_RUN.test(departure.name);
}

/** "HH:MM" plus minutes, or null past midnight. */
function addMinutes(time: string, minutes: number): string | null {
  const [hour, minute] = time.split(":").map(Number);
  const total = hour * 60 + minute + minutes;
  return total < 24 * 60 ? `${String(Math.floor(total / 60)).padStart(2, "0")}:${String(total % 60).padStart(2, "0")}` : null;
}

/**
 * departureTimeOn, plus the school calendar for a departure that follows it:
 * no countdown on a day with no school; on a late start it moves by the
 * delay ("2 hour late start": 7:10 → 9:10), or, when the calendar doesn't
 * say how late, doesn't run at all (a countdown to the wrong time is worse
 * than none). An early release changes nothing (it's about pick-up, not
 * leaving). A special date a parent typed always wins over the calendar.
 */
export function departureTimeWithSchool(
  departure: Pick<DepartureInput, "time" | "days" | "exceptions" | "enabled">,
  dateOnly: string,
  schoolDay: { kind: "off" | "late" | "early"; delayMinutes: number | null } | null,
  follows: boolean,
): string | null {
  const time = departureTimeOn(departure, dateOnly);
  if (!time || !follows || !schoolDay) return time;
  if ((departure.exceptions ?? []).some(item => item.date === dateOnly)) return time;
  if (schoolDay.kind === "off") return null;
  if (schoolDay.kind === "late") return schoolDay.delayMinutes ? addMinutes(time, schoolDay.delayMinutes) : null;
  return time;
}

/** Special dates already gone are dropped when a departure is saved, so the list stays short. */
export function pruneExceptions(exceptions: DepartureException[], today: string): DepartureException[] {
  const yesterday = addMaintenanceDays(today, -1);
  return exceptions.filter(item => item.date >= yesterday);
}

export interface CountdownInput { name: string; onDate: string; emoji: string | null }

/** A single emoji (or a short symbol), nothing that reads as text. */
function parseEmoji(value: unknown): ParseResult<string | null> {
  if (value === null || value === undefined || value === "") return { ok: true, value: null };
  if (typeof value !== "string") return { ok: false, error: "That icon isn't valid." };
  const trimmed = value.trim();
  const graphemes = [...new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(trimmed)];
  if (graphemes.length !== 1 || trimmed.length > 16 || /[\p{L}\p{N}]/u.test(trimmed.replace(/[\u{1F1E6}-\u{1F1FF}]/gu, ""))) {
    return { ok: false, error: "Pick one emoji for the icon." };
  }
  return { ok: true, value: trimmed };
}

/** Checks a countdown sent by the app; `today` is the household's day. */
export function parseCountdownInput(body: unknown, current: CountdownInput | null, today: string): ParseResult<CountdownInput> {
  if (!body || typeof body !== "object") return { ok: false, error: "Send the countdown as JSON." };
  const input = body as Record<string, unknown>;
  const pick = <K extends keyof CountdownInput>(key: K): unknown => (key in input ? input[key] : current?.[key]);
  const name = oneLine(pick("name"));
  if (!name) return { ok: false, error: "Give the countdown a name." };
  if (name.length > COUNTDOWN_NAME_MAX) return { ok: false, error: `Keep the name under ${COUNTDOWN_NAME_MAX} characters.` };
  const onDate = pick("onDate");
  if (!isDateOnly(onDate)) return { ok: false, error: "Pick a date." };
  if (onDate < today) return { ok: false, error: "Pick a date that hasn't passed." };
  if (onDate > addMaintenanceDays(today, MAX_COUNTDOWN_DAYS)) return { ok: false, error: "Pick a date in the next three years." };
  const emoji = parseEmoji(pick("emoji"));
  if (!emoji.ok) return emoji;
  return { ok: true, value: { name, onDate, emoji: emoji.value } };
}

/** Whole days from `today` to `dateOnly` (0 = today). */
export function daysUntil(today: string, dateOnly: string): number {
  return Math.round((Date.parse(`${dateOnly}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86_400_000);
}

/** Travel minutes for an event series: null (none) or a whole number up to MAX_TRAVEL_MINUTES. */
export function parseTravelMinutes(value: unknown): ParseResult<number | null> {
  if (value === null || value === undefined || value === "" || value === 0) return { ok: true, value: null };
  const minutes = Number(value);
  if (!Number.isInteger(minutes) || minutes < 1 || minutes > MAX_TRAVEL_MINUTES) {
    return { ok: false, error: `Travel time is 1 to ${MAX_TRAVEL_MINUTES} minutes, or none.` };
  }
  return { ok: true, value: minutes };
}

export interface ScreenCountdown {
  id: string;
  name: string;
  date: string;
  daysLeft: number;
  emoji: string | null;
  /** "countdown": added in Settings; "calendar": a calendar event a parent marked. */
  source: "countdown" | "calendar";
}

/**
 * The wall screen's countdowns: today and later only (hidden once past),
 * nearest first, one per name and date, at most `max`.
 */
export function screenCountdowns(items: Array<Omit<ScreenCountdown, "daysLeft">>, today: string, max = 12): ScreenCountdown[] {
  const seen = new Set<string>();
  return items
    .filter(item => item.date >= today)
    .sort((a, b) => a.date.localeCompare(b.date))
    .filter(item => {
      const key = `${item.name.toLowerCase()}|${item.date}`;
      return !seen.has(key) && seen.add(key);
    })
    .slice(0, max)
    .map(item => ({ ...item, daysLeft: daysUntil(today, item.date) }));
}
