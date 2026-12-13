import { precipitation } from "../../lib/kioskPopups.ts";

// ── When Home shows the full forecast card, and its recess slot ─────────────
//
// On school days, until the last recess is over, the forecast's middle slot is
// recess ("Recess · 11:30", 34°, feels like 28°) from the hourly forecast.
// Otherwise the card folds away (the clock already says now, high and low),
// unless rain or snow is coming or the day swings a lot. Pure, for
// test/kiosk-forecast.test.mjs.

export interface DayPart {
  key: string; label: string; tempF: number; code: number; isDay: boolean; tomorrow: boolean;
  /** The recess slot: shows "feels like" instead of a word. */
  feelsLikeF?: number;
  recess?: boolean;
}

export interface Recess { label: string; time: string }
interface HourLike { time: string; tempF: number; feelsLikeF: number; code: number; isDay: boolean }

/** Recess keeps its slot this long after it starts (the kids are still out). */
export const RECESS_SHOWN_FOR_MIN = 15;
/** A difference across the day's parts this big counts as a big swing. */
export const BIG_SWING_F = 20;

function minutesOf(time: string): number {
  const [hour, minute] = time.split(":").map(Number);
  return hour * 60 + minute;
}

/** "11:30", "1 PM": short, for a third of a card. */
export function recessClock(time: string): string {
  const [hour, minute] = time.split(":").map(Number);
  return minute ? `${hour % 12 || 12}:${String(minute).padStart(2, "0")}` : `${hour % 12 || 12} ${hour < 12 ? "AM" : "PM"}`;
}

/** The next recess today that isn't over, on a school day, with its hour's weather; else null. */
export function recessPart(
  hourly: HourLike[] | undefined, recesses: Recess[], today: string, now: Date, schoolDay: boolean,
): DayPart | null {
  if (!schoolDay || !hourly?.length) return null;
  const nowMinutes = now.getHours() * 60 + now.getMinutes();
  const next = [...recesses]
    .sort((a, b) => minutesOf(a.time) - minutesOf(b.time))
    .find(recess => nowMinutes < minutesOf(recess.time) + RECESS_SHOWN_FOR_MIN);
  if (!next) return null;
  const [hours, minutes] = next.time.split(":").map(Number);
  // The nearest hour: 11:30 reads the noon forecast, 11:20 the 11 o'clock one.
  const hour = Math.min(23, minutes >= 30 ? hours + 1 : hours);
  const found = hourly.find(entry => entry.time === `${today}T${String(hour).padStart(2, "0")}:00`);
  if (!found) return null;
  // "Recess · 11:30"; a named one ("Brody's recess") keeps its name.
  const name = next.label && next.label.toLowerCase() !== "recess" ? next.label : "Recess";
  return {
    key: `recess-${next.time}`, label: `${name} · ${recessClock(next.time)}`,
    tempF: found.tempF, feelsLikeF: found.feelsLikeF, code: found.code, isDay: found.isDay, tomorrow: false, recess: true,
  };
}

/** The forecast's three slots with recess in the middle. */
export function withRecess(parts: DayPart[], recess: DayPart | null): DayPart[] {
  if (!recess) return parts;
  if (parts.length === 0) return [recess];
  return [parts[0], recess, ...parts.slice(2, 3)];
}

/** Rain or snow in the slots (or near, by the server's radar flag), or a big swing across them. */
export function forecastNotable(parts: DayPart[], radar: boolean | undefined): boolean {
  if (radar) return true;
  if (parts.some(part => precipitation(part.code))) return true;
  if (parts.length < 2) return false;
  const temps = parts.map(part => part.tempF);
  return Math.max(...temps) - Math.min(...temps) >= BIG_SWING_F;
}
