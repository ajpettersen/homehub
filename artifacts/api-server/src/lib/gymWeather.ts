import type { KioskWeather } from "./kioskFeeds";

// The gym screen's resting screen shows the date and the weather now (AJ, 2026-12-24: "really only need weather
// and date on lock screen"). It reads the server's cached forecast for the household's weather place (the
// kitchen's), and gets only what it shows: never the place, its coordinates, the hours, the days ahead or alerts.

export interface GymWeather {
  temperatureF: number;
  code: number;
  isDay: boolean;
  highF: number | null;
  lowF: number | null;
}

const finite = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);

/** The five things the resting screen shows, or null without a usable reading. */
export function gymWeatherView(weather: KioskWeather | null | undefined): GymWeather | null {
  if (!weather || !finite(weather.temperatureF) || !finite(weather.code)) return null;
  return {
    temperatureF: Math.round(weather.temperatureF),
    code: Math.round(weather.code),
    isDay: weather.isDay === true,
    highF: finite(weather.highF) ? Math.round(weather.highF) : null,
    lowF: finite(weather.lowF) ? Math.round(weather.lowF) : null,
  };
}
