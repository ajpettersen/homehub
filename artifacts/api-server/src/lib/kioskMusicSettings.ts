import { FIXED_ALLOW_EXPLICIT } from "./wallScreenFixed";

/**
 * Whether music search and playback may include songs Spotify marks explicit:
 * never (fixed since the 2026-12-15 Settings clean-up; the old
 * kiosk_music_settings table is left unread). Kept as a function so every
 * caller still asks one place.
 */
export async function getAllowExplicit(_householdId: number): Promise<boolean> {
  return FIXED_ALLOW_EXPLICIT;
}
