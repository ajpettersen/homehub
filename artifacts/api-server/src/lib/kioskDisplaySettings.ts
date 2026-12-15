import { FIXED_DISPLAY } from "./wallScreenFixed";
import type { KioskDisplaySettings } from "./kioskDisplay";

export { DISPLAY_DEFAULTS, type KioskDisplaySettings } from "./kioskDisplay";

/**
 * The wall screen's light and dark: automatic, sunset to sunrise (fixed since
 * the 2026-12-15 Settings clean-up; kiosk_display_settings is left unread).
 */
export async function getDisplaySettings(_householdId: number): Promise<KioskDisplaySettings> {
  return { ...FIXED_DISPLAY };
}
