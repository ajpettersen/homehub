import { FIXED_NIGHT_DIM } from "./wallScreenFixed";
import type { NightDimSettings } from "./kioskNightDimRules";

export { NIGHT_DIM_DEFAULTS, NIGHT_DIM_MAX, NIGHT_DIM_MIN, type NightDimSettings } from "./kioskNightDimRules";

/**
 * Dimming the wall tablet at night: fixed since the 2026-12-15 Settings
 * clean-up (kiosk_night_dim_settings, migration 0120, is left unread). The
 * screen gets it read-only in /api/kiosk/summary as `nightDim`; the wall
 * screen app (11 and later) does the dimming.
 */
export async function getNightDim(_householdId: number): Promise<NightDimSettings> {
  return { ...FIXED_NIGHT_DIM };
}
