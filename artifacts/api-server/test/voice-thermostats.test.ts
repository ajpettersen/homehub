import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { voiceNeedsAi as needsAi, parseVoiceCommand } from "../src/lib/voiceCommands";
import { THERMOSTAT_CHANGE_REPLY, formatThermostats, thermostatSpokenReply, type ThermostatGlance } from "../src/lib/voiceThermostats";
import type { KioskThermostat } from "../src/lib/thermostatAlerts";

// "Is the cabin cold?": the thermostat tiles' cached reading, said as it is. Read-only.

let failed = 0;
function check(name: string, fn: () => void) {
  try { fn(); } catch (err) { failed++; console.error(`✗ ${name}\n`, err); }
}

const NOW = Date.parse("2026-12-15T18:00:00Z");
function stat(over: Partial<KioskThermostat>): KioskThermostat {
  return {
    name: "Main Floor", place: "Home", temperature: 68, unit: "F", mode: "heat", heatSetpoint: 68, coolSetpoint: null,
    running: "idle", humidity: 30, online: true, main: true, alert: null, asOf: new Date(NOW - 2 * 60_000).toISOString(), ...over,
  };
}
const home = stat({});
const cabin = stat({ name: "Cabin Thermostat", place: "Cabin", temperature: 58, heatSetpoint: 55, main: false });
const glance: ThermostatGlance = { thermostats: [home, cabin], alerts: [], needsParent: false };

check("questions become a thermostat read, with the place said", () => {
  const cases: Array<[string, unknown]> = [
    ["Is the cabin cold?", { kind: "cabin" }],
    ["What's it at the cabin?", { kind: "cabin" }],
    ["How warm is the house?", { kind: "home" }],
    ["what's the temperature inside", { kind: "home" }],
    ["What's the thermostat at?", null],
    ["is it cold in here", { kind: "home" }],
    ["how cold is it upstairs", { kind: "name", word: "upstairs" }],
    ["is the heat on at the cabin", { kind: "cabin" }],
  ];
  for (const [said, place] of cases) {
    const action = parseVoiceCommand(said);
    assert.deepEqual(action, { type: "read", topic: "thermostats", mealType: null, place }, said);
    assert.equal(needsAi(action, said), false, `${said} is answered for free`);
  }
});

check("asking to change one is refused, never acted on", () => {
  for (const said of ["Turn up the heat at the cabin", "set the thermostat to 72", "turn the heat down", "make the house warmer", "raise the temperature in the house"]) {
    assert.deepEqual(parseVoiceCommand(said), { type: "refused", reply: THERMOSTAT_CHANGE_REPLY }, said);
  }
});

check("weather, the tablet and music stay theirs", () => {
  for (const said of ["is it cold outside", "how cold is it going to be at the cabin tomorrow", "what's the weather", "how hot is the tablet", "turn it up", "turn the volume up", "is it cold"]) {
    const action = parseVoiceCommand(said);
    assert.ok(!(action.type === "read" && action.topic === "thermostats"), said);
    assert.ok(!(action.type === "refused" && action.reply === THERMOSTAT_CHANGE_REPLY), said);
  }
});

check("the spoken answer says only what the tiles show", () => {
  assert.equal(thermostatSpokenReply(glance, { kind: "cabin" }, NOW), "The Cabin is 58 degrees, heat set to 55.");
  assert.equal(thermostatSpokenReply(glance, { kind: "home" }, NOW), "The house is 68 degrees, heat set to 68.");
  assert.equal(thermostatSpokenReply(glance, null, NOW), "The house is 68 degrees, heat set to 68. The Cabin is 58 degrees, heat set to 55.");
  const low = { ...glance, thermostats: [home, { ...cabin, temperature: 49, alert: "low" as const }] };
  assert.match(thermostatSpokenReply(low, { kind: "cabin" }, NOW), /below its low limit/);
  const stale = { ...glance, thermostats: [{ ...cabin, asOf: new Date(NOW - 45 * 60_000).toISOString() }] };
  assert.match(thermostatSpokenReply(stale, { kind: "cabin" }, NOW), /45 minutes old/);
  const off = { ...glance, thermostats: [{ ...cabin, online: false, temperature: null }] };
  assert.equal(thermostatSpokenReply(off, { kind: "cabin" }, NOW), "The Cabin thermostat isn't reporting right now.");
  const two = { ...glance, thermostats: [home, stat({ name: "Upstairs", main: false, temperature: 66, mode: "auto", heatSetpoint: 65, coolSetpoint: 74 })] };
  assert.equal(thermostatSpokenReply(two, { kind: "name", word: "upstairs" }, NOW), "Upstairs is 66 degrees, set between 65 and 74.");
  assert.equal(thermostatSpokenReply(glance, { kind: "name", word: "basement" }, NOW), "I don't have a thermostat for basement.");
  assert.equal(thermostatSpokenReply({ thermostats: [], alerts: [], needsParent: true }, null, NOW), "The thermostats need a parent to reconnect them in the HomeHub app.");
  assert.equal(thermostatSpokenReply({ thermostats: [], alerts: [], needsParent: false }, null, NOW), "I don't have a thermostat reading right now.");
  assert.equal(thermostatSpokenReply(null, null, NOW), "Sorry, I couldn't check the thermostats just now.");
});

check("the AI's read has named fields only", () => {
  const leaky = { ...cabin, key: "SECRET-KEY", deviceId: "SECRET-ID", token: "SECRET-TOKEN" } as KioskThermostat;
  const text = formatThermostats({ thermostats: [home, leaky], alerts: [], needsParent: false });
  assert.doesNotMatch(text, /SECRET/);
  assert.match(text, /Cabin Thermostat \(Cabin\): 58°F, heat set to 55, mode heat/);
  assert.match(text, /read-only/);
});

check("voice reaches thermostats only through the wall screen's cached glance", () => {
  const src = (file: string) => readFileSync(path.resolve("src", file), "utf8").replace(/\/\/.*$/gm, "");
  const mine = src("lib/voiceThermostats.ts");
  assert.doesNotMatch(mine, /^import (?!type )/m, "voiceThermostats.ts imports types only");
  for (const file of ["routes/kioskVoice.ts", "lib/voiceHouseholdData.ts"]) {
    const code = src(file);
    assert.doesNotMatch(code, /getThermostats|changeThermostat|ecobeeClient|honeywellClient|lib\/thermostats"/, file);
    assert.match(code, /import \{ kioskThermostats \} from "\.\.?\/(?:lib\/)?thermostatAlerts";/, file);
  }
});

if (failed) {
  console.error(`${failed} thermostat voice check(s) failed`);
  process.exit(1);
}
console.log("voice thermostats: ok");
