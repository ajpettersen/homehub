import assert from "node:assert/strict";
import { alertLevel, alertsUrl, cleanAlertText, getWeatherAlerts, parseWeatherAlerts, setWeatherAlertsReaderForTests, weatherAlertsReply, WEATHER_ALERTS_USER_AGENT, type WeatherAlert } from "../src/lib/weatherAlerts";
import { parseVoiceCommand } from "../src/lib/voiceCommands";

const now = Date.parse("2026-12-14T15:00:00Z");
const feature = (properties: Record<string, unknown>) => ({ id: "x", properties: { status: "Actual", messageType: "Alert", ...properties } });

// Levels
assert.equal(alertLevel("Winter Storm Warning"), "warning");
assert.equal(alertLevel("Tornado Watch"), "watch");
assert.equal(alertLevel("Wind Chill Advisory"), "advisory");
assert.equal(alertLevel("Special Weather Statement"), "advisory");

// Text: NWS's hard-wrapped lines become paragraphs; control and direction characters go; capped.
assert.equal(cleanAlertText("* WHAT...Heavy snow. Total\nsnow 6 to 10 inches.\n\n* WHERE...Hennepin\ncounty.", 500), "* WHAT...Heavy snow. Total snow 6 to 10 inches.\n\n* WHERE...Hennepin county.");
assert.equal(cleanAlertText("a\u0007b‮c", 50), "abc");
assert.equal(cleanAlertText("x".repeat(30), 10), `${"x".repeat(9)}…`);
assert.equal(cleanAlertText(42, 10), "");

// Parsing: drops tests, cancellations, expired and duplicate updates; most serious first.
const alerts = parseWeatherAlerts({ features: [
  feature({ id: "a1", event: "Wind Chill Advisory", ends: "2026-12-15T15:00:00Z", description: "Cold." }),
  feature({ id: "a2", event: "Winter Storm Warning", ends: "2026-12-15T00:00:00Z", onset: "2026-12-14T12:00:00Z", headline: "Winter Storm Warning until 6 PM", description: "* WHAT...Snow.", instruction: "Stay home." }),
  feature({ id: "a3", event: "Winter Storm Warning", ends: "2026-12-15T00:00:00Z", description: "Updated." }),
  feature({ id: "a4", event: "Flood Warning", ends: "2026-12-14T14:00:00Z" }),
  feature({ id: "a5", event: "Test Message", status: "Test" }),
  feature({ id: "a6", event: "Blizzard Warning", messageType: "Cancel" }),
  feature({ id: "a7", event: "Tornado Watch", expires: "2026-12-14T20:00:00Z" }),
  { nonsense: true },
  null,
] }, now);
assert.deepEqual(alerts.map(alert => alert.event), ["Winter Storm Warning", "Tornado Watch", "Wind Chill Advisory"]);
assert.equal(alerts[0].instruction, "Stay home.");
assert.equal(alerts[0].startsAt, "2026-12-14T12:00:00.000Z");
assert.equal(alerts[1].endsAt, "2026-12-14T20:00:00.000Z");
assert.match(alerts[0].id, /^[0-9a-f]{16}$/);
assert.ok(!JSON.stringify(alerts).includes("a2"), "NWS's own id never reaches the screen");
assert.throws(() => parseWeatherAlerts({ type: "error" }));
assert.equal(parseWeatherAlerts({ features: Array.from({ length: 9 }, (_, i) => feature({ event: `Wind Advisory ${i}`, ends: `2026-12-15T0${i}:00:00Z` })) }, now).length, 5);

// The only address: weather.gov, two decimals.
assert.equal(alertsUrl(44.97776, -93.26501), "https://api.weather.gov/alerts/active?point=44.98,-93.27&status=actual");
assert.ok(!/@|mailto|\.com|\.org/.test(WEATHER_ALERTS_USER_AGENT), "User-Agent has no contact details");

// Cache and back-off.
const sample: WeatherAlert = { id: "1".repeat(16), event: "Winter Storm Warning", level: "warning", endsAt: new Date(Date.now() + 3_600_000).toISOString(), startsAt: null, headline: null, description: "Snow.", instruction: null };
let reads = 0;
let fail = false;
setWeatherAlertsReaderForTests(async () => { reads++; if (fail) throw new Error("down"); return [sample]; });
assert.deepEqual(await getWeatherAlerts(44.98, -93.27), [sample]);
assert.deepEqual(await getWeatherAlerts(44.98, -93.27), [sample]);
assert.equal(reads, 1, "cached");
setWeatherAlertsReaderForTests(async () => { reads++; throw new Error("down"); });
reads = 0;
assert.equal(await getWeatherAlerts(1, 2), null, "nothing cached and it failed");
assert.equal(await getWeatherAlerts(1, 2), null);
assert.equal(reads, 1, "backs off after a failure");
assert.equal(await getWeatherAlerts(Number.NaN, 2), null);
// An alert that has ended is dropped even from the cache.
setWeatherAlertsReaderForTests(async () => [{ ...sample, endsAt: new Date(Date.now() + 30).toISOString() }]);
assert.equal((await getWeatherAlerts(3, 4))?.length, 1);
await new Promise(resolve => setTimeout(resolve, 50));
assert.equal((await getWeatherAlerts(3, 4))?.length, 0);
setWeatherAlertsReaderForTests(null);
void fail;

// Homie's reply.
assert.equal(weatherAlertsReply(null, false), "The weather place isn't set up on this screen yet.");
assert.equal(weatherAlertsReply(null, true), "Sorry, I couldn't check for weather alerts just now.");
assert.equal(weatherAlertsReply([], true), "There are no weather alerts right now.");
assert.equal(weatherAlertsReply([{ ...sample, endsAt: "2026-12-15T00:00:00Z" }], true, "America/Chicago"), "There's a Winter Storm Warning until Monday 6:00 PM.");
assert.equal(weatherAlertsReply([{ ...sample, endsAt: null }, { ...sample, event: "Wind Chill Advisory", endsAt: null }], true), "There's a Winter Storm Warning and a Wind Chill Advisory.");

// Voice: these are the free weather-alerts read; plain weather stays weather.
for (const said of ["is there a weather warning", "any weather alerts?", "is there a winter storm warning", "are there any weather advisories", "is there a tornado watch"]) {
  const action = parseVoiceCommand(said);
  assert.equal(action.type === "read" && action.topic, "weather_alerts", said);
}
for (const said of ["what's the weather", "how cold is it outside"]) {
  const action = parseVoiceCommand(said);
  assert.equal(action.type === "read" && action.topic, "weather", said);
}
const timer = parseVoiceCommand("set a timer for 5 minutes");
assert.notEqual(timer.type === "read" && timer.topic, "weather_alerts");

console.log("weather alerts: ok");
