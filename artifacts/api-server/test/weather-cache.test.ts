// The forecast is asked for once however many screens want it, and not again for a minute after a failure
// (lib/kioskFeeds.ts getKioskWeather). A stubbed fetch and clock: nothing reaches Open-Meteo.
import assert from "node:assert/strict";
import { WEATHER_RETRY_MS, forgetKioskWeather, getKioskWeather } from "../src/lib/kioskFeeds";

const realFetch = globalThis.fetch;
const realNow = Date.now;
let now = realNow();
let calls = 0;
let up = true;
const hours = Array.from({ length: 24 }, (_, hour) => `2026-12-24T${String(hour).padStart(2, "0")}:00`);
const days = ["2026-12-24", "2026-12-25", "2026-12-26"];
const series = (keys: string[], times: string[]) => Object.fromEntries([["time", times], ...keys.map(key => [key, times.map(() => 30)])]);
Date.now = () => now;
globalThis.fetch = (async (input: URL | string) => {
  calls += 1;
  await new Promise(resolve => setTimeout(resolve, 5));
  if (!up) return new Response("busy", { status: 429 });
  const url = new URL(String(input));
  const named = (name: string) => (url.searchParams.get(name) ?? "").split(",").filter(Boolean);
  return Response.json({
    utc_offset_seconds: 0, timezone: "UTC",
    current: Object.fromEntries([["time", hours[12]], ...named("current").map(key => [key, 28])]),
    hourly: series(named("hourly"), hours), daily: series(named("daily"), days),
  });
}) as typeof fetch;

const many = (latitude: number) => Promise.all(Array.from({ length: 20 }, () => getKioskWeather(latitude, -93)));
try {
  assert.ok((await many(44)).every(Boolean), "20 at once all get it");
  assert.equal(calls, 1, "from one call");

  // Two places keep their own forecasts.
  for (let i = 0; i < 10; i += 1) { await getKioskWeather(44, -93); await getKioskWeather(46, -93); }
  assert.equal(calls, 2);

  // 20 minutes on and the provider refuses: the old one still answers, one call a minute.
  now += 20 * 60_000;
  up = false;
  for (let i = 0; i < 20; i += 1) { assert.ok(await getKioskWeather(44, -93)); await new Promise(resolve => setTimeout(resolve, 1)); }
  assert.equal(calls, 3);
  now += WEATHER_RETRY_MS;
  await getKioskWeather(44, -93);
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(calls, 4);

  // Nothing kept and refused: null, still one call a minute; back as soon as it answers after that.
  forgetKioskWeather();
  calls = 0;
  for (let i = 0; i < 20; i += 1) assert.equal(await getKioskWeather(44, -93), null);
  assert.equal(calls, 1);
  up = true;
  now += WEATHER_RETRY_MS;
  assert.ok(await getKioskWeather(44, -93));
  assert.equal(calls, 2);
  console.log("weather-cache: ok");
} finally {
  globalThis.fetch = realFetch;
  Date.now = realNow;
}
