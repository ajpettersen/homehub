import { FIXED_WEATHER_EFFECTS } from "./wallScreenFixed";

/**
 * Falling snow and rain behind the wall screen's Home: always on (fixed since
 * the 2026-12-15 Settings clean-up; kiosk_weather_effect_settings is left
 * unread). The screen decides from the current weather code whether anything falls.
 */
export async function getWeatherEffectsEnabled(_householdId: number): Promise<boolean> {
  return FIXED_WEATHER_EFFECTS;
}
