// Which weather makes snow or rain fall behind the wall screen's Home, and how much
// (components/kiosk/KioskWeatherEffect.tsx draws it). Test: test:kiosk-weather-effect.

export type WeatherEffectKind = "snow" | "rain";

/** What falls for an Open-Meteo weather code now, or null (thunderstorms count as rain; fog and drizzle-free clouds don't). */
export function weatherEffectFor(code: number | null | undefined): WeatherEffectKind | null {
  if (typeof code !== "number" || !Number.isFinite(code)) return null;
  if ((code >= 71 && code <= 77) || code === 85 || code === 86) return "snow";
  if ((code >= 51 && code <= 67) || (code >= 80 && code <= 82) || code >= 95) return "rain";
  return null;
}

/** How many to draw: a few dozen, fewer in the dark. */
export function effectCount(kind: WeatherEffectKind, dark: boolean): number {
  const base = kind === "snow" ? 36 : 32;
  return dark ? Math.round(base * 0.55) : base;
}
