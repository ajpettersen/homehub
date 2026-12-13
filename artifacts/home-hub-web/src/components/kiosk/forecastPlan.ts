import { precipitation } from "../../lib/kioskPopups.ts";

// ── When Home shows the full forecast card ───────────────────────────────────
//
// The card folds away (the clock already says now, high and low) unless rain
// or snow is coming or the day swings a lot. Recess weather lives on the
// school morning card (schoolMorning.ts). Pure, for test/kiosk-forecast.test.mjs.

export interface DayPart { key: string; label: string; tempF: number; code: number; isDay: boolean; tomorrow: boolean }

/** A difference across the day's parts this big counts as a big swing. */
export const BIG_SWING_F = 20;

/** Rain or snow in the slots (or near, by the server's radar flag), or a big swing across them. */
export function forecastNotable(parts: DayPart[], radar: boolean | undefined): boolean {
  if (radar) return true;
  if (parts.some(part => precipitation(part.code))) return true;
  if (parts.length < 2) return false;
  const temps = parts.map(part => part.tempF);
  return Math.max(...temps) - Math.min(...temps) >= BIG_SWING_F;
}
