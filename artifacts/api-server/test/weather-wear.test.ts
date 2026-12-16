import assert from "node:assert/strict";
import type { KioskWeather, KioskWeatherHour } from "../src/lib/kioskFeeds";
import { COLD_STEP_BELOW_F, clockWords, localNow, radarSuggested, snowOrColdDay, wearAdvice, wearReply, withRadar } from "../src/lib/weatherWear";
import { parseVoiceCommand } from "../src/lib/voiceCommands";

const TODAY = "2026-12-14";
const TOMORROW = "2026-12-15";

/** Hours 0–23 of a day, all alike unless `at` changes some. */
function day(date: string, base: Partial<KioskWeatherHour>, at: Record<number, Partial<KioskWeatherHour>> = {}): KioskWeatherHour[] {
  return Array.from({ length: 24 }, (_, hour) => ({
    time: `${date}T${String(hour).padStart(2, "0")}:00`,
    tempF: 50, feelsLikeF: 50, code: 1, isDay: hour >= 7 && hour < 17, snowDepthIn: 0,
    precipChancePct: 0, snowfallIn: 0, windMph: 5,
    ...base,
    ...at[hour],
  }));
}
const line = (hours: KioskWeatherHour[], now = `${TODAY}T06:30`, which?: "today" | "tomorrow") => wearAdvice(hours, now, which)?.line;

// --- Temperature bands (coldest feels-like while the kids are out, 7 am–4 pm) ---
assert.equal(line(day(TODAY, { tempF: 15, feelsLikeF: 5 })), "Winter coat, hat and gloves");
assert.equal(line(day(TODAY, { tempF: 20, feelsLikeF: 20 })), "Winter coat, hat and gloves", "20 is still gloves");
assert.equal(line(day(TODAY, { tempF: 30, feelsLikeF: 30 })), "Winter coat and hat");
assert.equal(line(day(TODAY, { tempF: 40, feelsLikeF: 40 })), "Warm jacket");
assert.equal(line(day(TODAY, { tempF: 55, feelsLikeF: 55 })), "Light jacket");
assert.equal(line(day(TODAY, { tempF: 64, feelsLikeF: 64 })), "Long sleeves");
assert.equal(line(day(TODAY, { tempF: 62, feelsLikeF: 62 }, { 14: { tempF: 78, feelsLikeF: 78 } })), "T-shirt and a sweatshirt for the morning");
assert.equal(line(day(TODAY, { tempF: 80, feelsLikeF: 82 })), "Shorts weather");
// The coldest hour decides, and only inside 7 am–4 pm: a 5 am chill doesn't count.
assert.equal(line(day(TODAY, { tempF: 55, feelsLikeF: 55 }, { 5: { tempF: 10, feelsLikeF: 0 } })), "Light jacket");
assert.equal(line(day(TODAY, { tempF: 55, feelsLikeF: 55 }, { 8: { tempF: 33, feelsLikeF: 25 } })), "Winter coat and hat");
// Feels-like is never warmer than the air for this purpose.
assert.equal(line(day(TODAY, { tempF: 30, feelsLikeF: 40 })), "Winter coat and hat");

// --- Rain, snow, storms, ice and wind ---
assert.equal(line(day(TODAY, { tempF: 55, feelsLikeF: 55, code: 61, precipChancePct: 80 })), "Rain jacket — rain from 7 am");
assert.equal(line(day(TODAY, { tempF: 55, feelsLikeF: 55 }, { 11: { code: 63, precipChancePct: 70 } })), "Rain jacket — rain by 11 am");
assert.equal(line(day(TODAY, { tempF: 40, feelsLikeF: 36 }, { 12: { code: 61, precipChancePct: 60 } })), "Warm jacket and umbrella — rain by noon");
assert.equal(line(day(TODAY, { tempF: 55, feelsLikeF: 55 }, { 11: { code: 61, precipChancePct: 20 } })), "Light jacket", "a 20% shower isn't rain to dress for");
assert.equal(line(day(TODAY, { tempF: 25, feelsLikeF: 15 }, { 14: { code: 73, precipChancePct: 70, snowfallIn: 0.4 } })), "Winter coat, hat, gloves and boots — snow by 2 pm");
assert.equal(line(day(TODAY, { tempF: 25, feelsLikeF: 25, snowDepthIn: 3 })), "Winter coat, hat and boots", "snow on the ground means boots, no 'snow by'");
assert.equal(line(day(TODAY, { tempF: 33, feelsLikeF: 28 }, { 9: { code: 66, precipChancePct: 60 } })), "Winter coat, hat and boots — icy");
assert.equal(line(day(TODAY, { tempF: 75, feelsLikeF: 75 }, { 15: { code: 95, precipChancePct: 60 } })), "Rain jacket — storms by 3 pm");
assert.equal(line(day(TODAY, { tempF: 75, feelsLikeF: 75, code: 61, precipChancePct: 60 }, { 13: { code: 95, precipChancePct: 60 } })), "Rain jacket — storms by 1 pm", "storms outrank rain");
assert.equal(line(day(TODAY, { tempF: 45, feelsLikeF: 40 }, { 10: { windMph: 30 } })), "Warm jacket — windy");
// A missing chance trusts the code.
assert.equal(line(day(TODAY, { tempF: 55, feelsLikeF: 55 }, { 10: { code: 61, precipChancePct: null } })), "Rain jacket — rain by 10 am");

// --- Which hours: the rest of today, then tomorrow from 4 pm ---
const twoDays = [
  ...day(TODAY, { tempF: 40, feelsLikeF: 40 }, { 9: { code: 61, precipChancePct: 90 } }),
  ...day(TOMORROW, { tempF: 15, feelsLikeF: 5 }),
];
assert.equal(line(twoDays, `${TODAY}T08:10`), "Warm jacket and umbrella — rain by 9 am");
assert.equal(line(twoDays, `${TODAY}T09:30`), "Warm jacket and umbrella — rain now", "already raining while they're out");
assert.equal(line(twoDays, `${TODAY}T10:00`), "Warm jacket", "rain earlier today is over");
assert.equal(line(twoDays, `${TODAY}T16:05`), "Tomorrow: Winter coat, hat and gloves");
assert.equal(wearAdvice(twoDays, `${TODAY}T16:05`)?.day, "tomorrow");
assert.equal(line(twoDays, `${TODAY}T08:00`, "tomorrow"), "Winter coat, hat and gloves", "asked for tomorrow: no prefix");
assert.equal(line(day(TODAY, {}), `${TODAY}T17:00`), undefined, "no hours for tomorrow: nothing rather than a guess");
assert.equal(wearAdvice([], `${TODAY}T08:00`), null);

assert.equal(clockWords(7), "7 am");
assert.equal(clockWords(12), "noon");
assert.equal(clockWords(15), "3 pm");
assert.equal(localNow({ utcOffsetSeconds: -6 * 3600 }, Date.parse("2026-12-14T14:30:00Z")), "2026-12-14T08:30");
assert.equal(localNow({}), null);

// --- Radar: rain or snow likely within 3 hours, a storm within 6, or wet now ---
const dry = { code: 1, hourly: day(TODAY, {}) };
assert.equal(radarSuggested(dry, `${TODAY}T08:20`), false);
assert.equal(radarSuggested({ ...dry, code: 61 }, `${TODAY}T08:20`), true, "raining now");
assert.equal(radarSuggested({ ...dry, code: 45 }, `${TODAY}T08:20`), false, "fog isn't radar weather");
assert.equal(radarSuggested({ code: 1, hourly: day(TODAY, {}, { 11: { code: 61, precipChancePct: 60 } }) }, `${TODAY}T08:20`), true, "rain at 11 from 8:20");
assert.equal(radarSuggested({ code: 1, hourly: day(TODAY, {}, { 12: { code: 61, precipChancePct: 60 } }) }, `${TODAY}T08:20`), false, "noon is more than 3 hours off");
assert.equal(radarSuggested({ code: 1, hourly: day(TODAY, {}, { 10: { code: 61, precipChancePct: 30 } }) }, `${TODAY}T08:20`), false, "unlikely rain");
assert.equal(radarSuggested({ code: 1, hourly: day(TODAY, {}, { 14: { code: 95, precipChancePct: 30 } }) }, `${TODAY}T08:20`), true, "a storm within 6 hours, even at 30%");
assert.equal(radarSuggested({ code: 1, hourly: day(TODAY, {}, { 15: { code: 95 } }) }, `${TODAY}T08:20`), false);
assert.equal(radarSuggested({ code: 1, hourly: day(TODAY, {}, { 7: { code: 61, precipChancePct: 90 } }) }, `${TODAY}T08:20`), false, "rain that's over");

// --- The summary field ---
const weather: KioskWeather = {
  temperatureF: 30, feelsLikeF: 25, windMph: 5, humidityPct: 60, code: 3, isDay: true, highF: 33, lowF: 20, rainChancePct: 70,
  sunrise: null, sunset: null, forecast: [], hourly: day(TODAY, { tempF: 25, feelsLikeF: 15 }, { 14: { code: 73, precipChancePct: 70 } }),
  utcOffsetSeconds: -6 * 3600,
};
const at = Date.parse(`${TODAY}T13:30:00Z`); // 7:30 am at -6
const shaped = withRadar(weather, at);
assert.deepEqual(wearAdvice(weather.hourly!, `${TODAY}T07:30`), { line: "Winter coat, hat, gloves and boots — snow by 2 pm", day: "today" });
assert.ok(!("wear" in shaped), "the summary no longer carries what to wear");
assert.equal(shaped.radar, false, "snow at 2 pm is more than 3 hours from 7:30");
assert.equal(withRadar(weather, Date.parse(`${TODAY}T18:30:00Z`)).radar, true, "12:30: snow within the hour");
assert.equal(withRadar({ ...weather, utcOffsetSeconds: undefined }).radar, false, "an older cached forecast: nothing");

// --- Voice ---
assert.equal(wearReply(weather, undefined, at), "For today: winter coat, hat, gloves and boots. Expect snow by 2 pm.");
assert.equal(wearReply(null, undefined), "The weather isn't set up on this screen yet.");
assert.equal(wearReply({ ...weather, hourly: day(TODAY, { tempF: 80, feelsLikeF: 85 }) }, undefined, at), "For today: it's shorts weather.");
for (const phrase of ["what should I wear", "what should the kids wear today", "what to wear", "do I need a coat", "should I bring an umbrella", "do we need a jacket"]) {
  const action = parseVoiceCommand(phrase);
  assert.equal(action.type === "read" && action.topic, "wear", phrase);
}
const tomorrowAction = parseVoiceCommand("what should I wear tomorrow");
assert.ok(tomorrowAction.type === "read" && tomorrowAction.topic === "wear" && tomorrowAction.day === "tomorrow");
for (const phrase of ["what's the weather", "is it going to rain", "how cold is it outside"]) {
  const action = parseVoiceCommand(phrase);
  assert.equal(action.type === "read" && action.topic, "weather", phrase);
}

console.log("weather-wear tests passed");

// --- Routine steps "only on snowy or cold days" (2026-12-16): fixed rules, never AI ---
{
  const daily = (lowF: number, code = 1, rainChancePct = 0) => [{ date: TODAY, highF: lowF + 15, lowF, code, rainChancePct }];
  const mild = day(TODAY, { tempF: 45, feelsLikeF: 45 });
  assert.equal(COLD_STEP_BELOW_F, 32);
  assert.equal(snowOrColdDay({ forecast: daily(36), hourly: mild }, TODAY), false, "a mild, dry day");
  assert.equal(snowOrColdDay({ forecast: daily(31), hourly: mild }, TODAY), true, "a low under 32");
  assert.equal(snowOrColdDay({ forecast: daily(32), hourly: mild }, TODAY), false, "32 itself isn't under 32");
  assert.equal(snowOrColdDay({ forecast: daily(36, 73, 70), hourly: mild }, TODAY), true, "snow likely today");
  assert.equal(snowOrColdDay({ forecast: daily(36, 73, 20), hourly: mild }, TODAY), false, "a snow code with a low chance");
  assert.equal(snowOrColdDay({ forecast: daily(36), hourly: day(TODAY, { tempF: 40, feelsLikeF: 40 }, { 13: { code: 73, precipChancePct: 60 } }) }, TODAY), true, "snow during school hours");
  assert.equal(snowOrColdDay({ forecast: daily(36), hourly: day(TODAY, { tempF: 40, feelsLikeF: 40, snowDepthIn: 3 }) }, TODAY), true, "snow on the ground");
  assert.equal(snowOrColdDay({ forecast: daily(36), hourly: day(TODAY, { tempF: 40, feelsLikeF: 40 }, { 22: { code: 73, precipChancePct: 90 } }) }, TODAY), false, "snow after the kids' hours");
  assert.equal(snowOrColdDay({ forecast: [], hourly: day(TODAY, { tempF: 28, feelsLikeF: 20 }) }, TODAY), true, "hourly only: below 32 during the day");
  assert.equal(snowOrColdDay({ forecast: daily(20), hourly: [] }, TOMORROW), null, "a day the forecast doesn't cover");
  assert.equal(snowOrColdDay(null, TODAY), null);
}
