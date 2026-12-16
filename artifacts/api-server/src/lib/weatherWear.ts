/**
 * "What to wear" and "is the radar worth a look", from the forecast the wall
 * screen already has (Open-Meteo, lib/kioskFeeds.ts). Plain rules with fixed
 * thresholds, never AI, so the same forecast always gives the same answer.
 * What to wear is spoken only (Homie, the AI's household data); the radar is
 * the wall screen's. Tested in test/weather-wear.test.ts.
 */
import type { KioskWeather, KioskWeatherHour } from "./kioskFeeds";

/** The hours the kids are out: 7 am to 4 pm, the forecast place's own clock. */
export const WEAR_FROM_HOUR = 7;
export const WEAR_TO_HOUR = 16;
/** An hour counts as rain or snow from this chance up (with a rain or snow code). */
export const WET_CHANCE_PCT = 40;
/** The radar button: rain or snow at least this likely within RADAR_SOON_HOURS, or a thunderstorm within RADAR_STORM_HOURS. */
export const RADAR_CHANCE_PCT = 50;
export const RADAR_SOON_HOURS = 3;
export const RADAR_STORM_HOURS = 6;
export const WINDY_MPH = 25;

export interface WearAdvice {
  /** One short line, e.g. "Winter coat, hat, gloves and boots — snow by 2 pm". */
  line: string;
  day: "today" | "tomorrow";
}

const isStorm = (code: number) => code >= 95 && code <= 99;
const isSnow = (code: number) => (code >= 71 && code <= 77) || code === 85 || code === 86;
const isFreezing = (code: number) => code === 56 || code === 57 || code === 66 || code === 67;
/** Drizzle, rain, freezing rain, showers, thunderstorms (not fog, not snow). */
const isRain = (code: number) => (code >= 51 && code <= 67) || (code >= 80 && code <= 82) || isStorm(code);
const isPrecip = (code: number) => isRain(code) || isSnow(code);

/** Likely enough to dress for: the code says so and the chance isn't low (a missing chance trusts the code). */
function likely(hour: KioskWeatherHour, threshold: number): boolean {
  return hour.precipChancePct === null || hour.precipChancePct === undefined || hour.precipChancePct >= threshold;
}

const snowHour = (hour: KioskWeatherHour) => (isSnow(hour.code) && likely(hour, WET_CHANCE_PCT)) || (hour.snowfallIn ?? 0) >= 0.1;
const rainHour = (hour: KioskWeatherHour) => isRain(hour.code) && likely(hour, WET_CHANCE_PCT);

/** "2026-12-13T07:00" → 7 */
const hourOf = (time: string) => Number(time.slice(11, 13));

/** "7 am", "noon", "2 pm". */
export function clockWords(hour: number): string {
  if (hour === 12) return "noon";
  if (hour === 0) return "midnight";
  return `${hour % 12} ${hour < 12 ? "am" : "pm"}`;
}

/** The place's wall-clock time now, "2026-12-13T08:15", from its UTC offset. */
export function localNow(weather: Pick<KioskWeather, "utcOffsetSeconds">, now = Date.now()): string | null {
  if (typeof weather.utcOffsetSeconds !== "number") return null;
  return new Date(now + weather.utcOffsetSeconds * 1000).toISOString().slice(0, 16);
}

function addDays(date: string, days: number): string {
  const value = new Date(`${date}T12:00:00Z`);
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
}

/** "A, B and C". */
function joinItems(items: string[]): string {
  if (items.length <= 1) return items[0] ?? "";
  return `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;
}

/** What to put on for how cold it feels at its coldest while they're out. */
function clothesFor(coldestF: number, warmestF: number): string[] {
  if (coldestF <= 20) return ["Winter coat", "hat", "gloves"];
  if (coldestF <= 34) return ["Winter coat", "hat"];
  if (coldestF <= 47) return ["Warm jacket"];
  if (coldestF <= 59) return ["Light jacket"];
  if (coldestF <= 67) return warmestF >= 75 ? ["T-shirt", "a sweatshirt for the morning"] : ["Long sleeves"];
  return ["Shorts weather"];
}

/**
 * What to wear for the hours the kids are out: the rest of today's 7 am–4 pm,
 * or tomorrow's once today's is over (from 4 pm). Null when the forecast
 * doesn't cover those hours (an older server, or no hourly data).
 *
 * `day` asks for a given day ("tomorrow" by voice); without it, the next one.
 */
export function wearAdvice(hours: KioskWeatherHour[], nowLocal: string, day?: "today" | "tomorrow"): WearAdvice | null {
  const today = nowLocal.slice(0, 10);
  const nowHour = Number(nowLocal.slice(11, 13));
  const forDay = day ?? (nowHour >= WEAR_TO_HOUR ? "tomorrow" : "today");
  const date = forDay === "today" ? today : addDays(today, 1);
  const from = forDay === "today" ? Math.max(WEAR_FROM_HOUR, nowHour) : WEAR_FROM_HOUR;
  const window = hours.filter(hour => hour.time.slice(0, 10) === date && hourOf(hour.time) >= from && hourOf(hour.time) <= WEAR_TO_HOUR);
  if (window.length === 0) return null;
  const underWay = forDay === "today" && nowHour >= WEAR_FROM_HOUR;

  const coldest = Math.min(...window.map(hour => Math.min(hour.tempF, hour.feelsLikeF)));
  const warmest = Math.max(...window.map(hour => hour.feelsLikeF));
  const items = clothesFor(coldest, warmest);

  const firstStorm = window.find(hour => isStorm(hour.code) && likely(hour, WET_CHANCE_PCT));
  const firstSnow = window.find(snowHour);
  const firstRain = window.find(rainHour);
  const icy = window.some(hour => isFreezing(hour.code) && likely(hour, WET_CHANCE_PCT));
  const snowOnGround = window.some(hour => hour.snowDepthIn >= 1);

  if (firstSnow || snowOnGround || icy) {
    items.push("boots");
  } else if (firstRain) {
    // Mild rain: the rain jacket is the jacket. Cold rain: keep the warm one, add an umbrella.
    if (coldest > 47) items.splice(0, items.length, "Rain jacket");
    else items.push("umbrella");
  }

  // What's coming and when, most notable first.
  let when = "";
  const coming = firstStorm ? { what: "storms", hour: firstStorm }
    : firstSnow ? { what: "snow", hour: firstSnow }
    : icy ? { what: "icy", hour: null }
    : firstRain ? { what: "rain", hour: firstRain }
    : null;
  if (coming?.what === "icy") when = "icy";
  else if (coming?.hour) {
    const at = hourOf(coming.hour.time);
    when = at > from ? `${coming.what} by ${clockWords(at)}` : underWay ? `${coming.what} now` : `${coming.what} from ${clockWords(at)}`;
  } else if (Math.max(...window.map(hour => hour.windMph ?? 0)) >= WINDY_MPH) {
    when = "windy";
  }

  const line = `${forDay === "tomorrow" && !day ? "Tomorrow: " : ""}${joinItems(items)}${when ? ` — ${when}` : ""}`;
  return { line, day: forDay };
}

/**
 * Whether the radar is worth showing: it's raining or snowing now, rain or
 * snow is likely within a few hours, or a thunderstorm is in the next six.
 */
export function radarSuggested(weather: Pick<KioskWeather, "code" | "hourly">, nowLocal: string): boolean {
  if (isPrecip(weather.code)) return true;
  const hourStart = `${nowLocal.slice(0, 13)}:00`;
  const ahead = (weather.hourly ?? []).filter(hour => hour.time >= hourStart);
  return ahead.slice(0, RADAR_SOON_HOURS + 1).some(hour => isPrecip(hour.code) && likely(hour, RADAR_CHANCE_PCT))
    || ahead.slice(0, RADAR_STORM_HOURS + 1).some(hour => isStorm(hour.code));
}

/** The wall screen's weather plus whether to offer the radar. (What to wear is voice only since 2026-12-15: the screen doesn't show it.) */
export function withRadar<T extends KioskWeather>(weather: T, now = Date.now()): T & { radar: boolean } {
  const nowLocal = localNow(weather, now);
  return { ...weather, radar: nowLocal ? radarSuggested(weather, nowLocal) : false };
}

/** By voice: "what should I wear (tomorrow)?" */
export function wearReply(weather: KioskWeather | null, day: "today" | "tomorrow" | undefined, now = Date.now()): string {
  if (!weather) return "The weather isn't set up on this screen yet.";
  const nowLocal = localNow(weather, now);
  const advice = nowLocal ? wearAdvice(weather.hourly ?? [], nowLocal, day) : null;
  if (!advice) return "Sorry, I don't have the forecast for that yet.";
  const [clothes, when] = advice.line.replace(/^Tomorrow: /, "").split(" — ");
  const lead = advice.day === "tomorrow" ? "For tomorrow" : "For today";
  const extra = when === "windy" ? " It'll be windy." : when === "icy" ? " It could be icy." : when ? ` Expect ${when}.` : "";
  return `${lead}: ${clothes.charAt(0).toLowerCase()}${clothes.slice(1)}.${extra}`.replace(": shorts weather.", ": it's shorts weather.");
}

// ---------------------------------------------------------------------------
// Routine steps "only on snowy or cold days" (Kids → Routines; owner, 2026-12-16: "Pack snow bag")

/** A day counts as cold when its low is under this. */
export const COLD_STEP_BELOW_F = 32;
/** Snow on the ground (Open-Meteo's depth) at least this deep during the kids' hours counts as snowy. */
export const SNOW_GROUND_IN = 1;

/**
 * Whether `date` (the forecast place's "YYYY-MM-DD") is a snowy or cold day: snow likely during the kids' hours
 * (7 am–4 pm, the same rule as what to wear), snow on the ground then, a snow code for the day, or a low under
 * COLD_STEP_BELOW_F. Null when the forecast doesn't cover the day. Fixed rules, never AI.
 */
export function snowOrColdDay(weather: Pick<KioskWeather, "forecast" | "hourly"> | null | undefined, date: string): boolean | null {
  if (!weather) return null;
  const daily = weather.forecast?.find(day => day.date === date) ?? null;
  const hours = (weather.hourly ?? []).filter(hour => hour.time.slice(0, 10) === date && hourOf(hour.time) >= WEAR_FROM_HOUR && hourOf(hour.time) <= WEAR_TO_HOUR);
  if (!daily && hours.length === 0) return null;
  if (daily && daily.lowF < COLD_STEP_BELOW_F) return true;
  if (daily && isSnow(daily.code) && daily.rainChancePct >= WET_CHANCE_PCT) return true;
  if (hours.some(hour => snowHour(hour) || hour.snowDepthIn >= SNOW_GROUND_IN)) return true;
  if (hours.length && Math.min(...hours.map(hour => hour.tempF)) < COLD_STEP_BELOW_F) return true;
  return false;
}
