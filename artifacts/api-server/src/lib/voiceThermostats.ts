// "Is the cabin cold?", "what's it at the cabin?", "how warm is the house?"
// READ-ONLY, and only what the wall screen's thermostat tiles already show
// (lib/thermostatAlerts.ts kioskThermostats: names, places, temperatures,
// setpoints, mode, alerts), from the server's cache: never a provider call
// and never a change. HomeHub never changes a thermostat from the wall screen
// or by voice (test:thermostat-control); asking to is answered with how a
// parent can.

import type { KioskAlert, KioskThermostat } from "./thermostatAlerts";

export interface ThermostatGlance { thermostats: KioskThermostat[]; alerts: KioskAlert[]; needsParent: boolean }

/** A place said in the question: "cabin" (anywhere but Home), "home", or a word to find in a thermostat's name. */
export type ThermostatPlace = { kind: "cabin" } | { kind: "home" } | { kind: "name"; word: string } | null;

export const THERMOSTAT_CHANGE_REPLY = "I can't change the thermostat from here. A parent can in the HomeHub app.";

const PLACES: Array<[RegExp, ThermostatPlace]> = [
  [/\b(cabin|lake house|lake place|up north)\b/, { kind: "cabin" }],
  // "Inside", but not "the inside of a volcano".
  [/\b(house|home|inside(?! (?:of|a|an)\b)|indoors|in here|in the house)\b/, { kind: "home" }],
  [/\bupstairs\b/, { kind: "name", word: "upstairs" }],
  [/\bdownstairs\b/, { kind: "name", word: "downstairs" }],
  [/\bbasement\b/, { kind: "name", word: "basement" }],
  [/\bmain floor\b/, { kind: "name", word: "main" }],
];
const THERMOSTAT_WORDS = /\b(thermostats?|furnace|heater|air conditioning|the ac|the a c|the heat)\b/;
const TEMP_WORDS = /\b(cold|colder|chilly|freezing|frozen|warm|warmer|hot|hotter|temperature|temp|degrees)\b/;
// The forecast, the tablet itself, food and water, the furnace's filter (maintenance): someone else's question.
const NOT_THIS = /\b(filters?|outside|out there|weather|forecast|tomorrow|tonight|this week|weekend|later|going to|gonna|will it|rain|snow|wind|tablet|battery|screen|wall screen|oven|water|pool|bath|shower|food|dinner|coffee|remind|timer|play|music|song)\b/;
const QUESTION = /^(is|are|how|how's|hows|what|what's|whats|check|tell|does|do|did|has|any|was)\b/;
// About houses and furnaces in general, not this one: "how does a furnace work", "how warm should a house
// be in the winter", "how hot is a house fire". The AI answers those.
const GENERAL = /^how (?:do|does|did) .*\bwork\b|\b(?:a|an|any|most|other|people's) (?:house|houses|home|homes|cabin|cabins|furnace|furnaces|thermostat|thermostats|heater|heaters)\b|\bshould\b|\b(?:house|home) fires?\b|\bhow much (?:does|do|is|are) (?:a|an|it|new)\b|\bcost\b|\b(?:invented|invent|made of|made from)\b/;
const CHANGE = /^(?:please )?(?:turn|set|change|raise|lower|bump|crank|put|make)\b.*\b(heat|thermostats?|temperature|temp|furnace|ac|air conditioning|degrees|warmer|cooler|colder|hotter)\b/;

function placeIn(text: string): ThermostatPlace {
  for (const [pattern, place] of PLACES) if (pattern.test(text)) return place;
  return null;
}

/**
 * A thermostat question, a request to change one (always refused), or null.
 * `text` is the normalized transcript (lowercase, no punctuation).
 */
export function parseThermostatPhrase(text: string): { kind: "read"; place: ThermostatPlace } | { kind: "change" } | null {
  if (NOT_THIS.test(text)) return null;
  const place = placeIn(text);
  if (CHANGE.test(text) && (THERMOSTAT_WORDS.test(text) || place !== null || /\b(heat|temperature)\b/.test(text))) return { kind: "change" };
  const whatsItAt = /^(what's|whats|what is) it (at|like) (?:in |at )?(the )?/.test(text) && place !== null;
  if (!QUESTION.test(text) || GENERAL.test(text)) return null;
  if (THERMOSTAT_WORDS.test(text) || whatsItAt || (place !== null && TEMP_WORDS.test(text))) return { kind: "read", place };
  return null;
}

function matches(thermostat: KioskThermostat, place: ThermostatPlace): boolean {
  if (!place) return true;
  const where = thermostat.place.toLowerCase();
  const name = thermostat.name.toLowerCase();
  if (place.kind === "home") return where === "home";
  if (place.kind === "cabin") return where !== "home" || name.includes("cabin");
  return name.includes(place.word) || where.includes(place.word);
}

function setpointClause(t: KioskThermostat): string {
  const mode = t.mode.toLowerCase();
  if (mode === "off") return ", with the system off";
  if (mode === "heat" && t.heatSetpoint !== null) return `, heat set to ${Math.round(t.heatSetpoint)}`;
  if (mode === "cool" && t.coolSetpoint !== null) return `, cooling set to ${Math.round(t.coolSetpoint)}`;
  if (t.heatSetpoint !== null && t.coolSetpoint !== null) return `, set between ${Math.round(t.heatSetpoint)} and ${Math.round(t.coolSetpoint)}`;
  return "";
}

const MINUTE = 60_000;

/** One spoken line, from the cached glance only. */
export function thermostatSpokenReply(glance: ThermostatGlance | null, place: ThermostatPlace, now = Date.now()): string {
  if (!glance) return "Sorry, I couldn't check the thermostats just now.";
  if (glance.thermostats.length === 0) {
    return glance.needsParent ? "The thermostats need a parent to reconnect them in the HomeHub app." : "I don't have a thermostat reading right now.";
  }
  const found = glance.thermostats.filter(t => matches(t, place));
  if (found.length === 0) {
    const where = place?.kind === "cabin" ? "the cabin" : place?.kind === "home" ? "the house" : place?.kind === "name" ? place.word : "there";
    return `I don't have a thermostat for ${where}.`;
  }
  // The main one first, then the rest; three at most.
  const picked = [...found].sort((a, b) => Number(b.main) - Number(a.main)).slice(0, 3);
  // Named by its place ("The house") when it's that place's only one, else by its own name ("Upstairs").
  const onePerPlace = (t: KioskThermostat) => glance.thermostats.filter(other => other.place === t.place).length === 1;
  const lines = picked.map(t => {
    const label = onePerPlace(t) ? (t.place.toLowerCase() === "home" ? "The house" : `The ${t.place}`) : t.name;
    if (!t.online || t.temperature === null) return `${label} thermostat isn't reporting right now.`;
    let line = `${label} is ${Math.round(t.temperature)} degrees${setpointClause(t)}.`;
    if (t.alert === "low") line += " That's below its low limit.";
    if (t.alert === "high") line += " That's above its high limit.";
    const age = t.asOf ? now - Date.parse(t.asOf) : 0;
    if (age > 20 * MINUTE) line += ` That reading is ${age > 90 * MINUTE ? `about ${Math.round(age / (60 * MINUTE))} hours` : `${Math.round(age / MINUTE)} minutes`} old.`;
    return line;
  });
  if (found.length > picked.length) lines.push(`There are ${found.length - picked.length} more on the Home screen.`);
  return lines.join(" ");
}

/** The same glance for the voice model's household_info read: named fields only. */
export function formatThermostats(glance: ThermostatGlance): string {
  if (glance.thermostats.length === 0) {
    return glance.needsParent ? "Thermostats: they need a parent to reconnect them in the HomeHub app." : "Thermostats: no reading right now.";
  }
  const lines = ["Thermostats (read-only; nobody can change them from the wall screen or by voice):"];
  for (const t of glance.thermostats) {
    const reading = !t.online || t.temperature === null ? "not reporting" : `${Math.round(t.temperature)}°${t.unit}`;
    const set = setpointClause(t).replace(/^, /, "");
    const alert = t.alert === "low" ? ", below its low limit" : t.alert === "high" ? ", above its high limit" : t.alert === "offline" ? ", not reporting" : "";
    lines.push(`- ${t.name} (${t.place}): ${reading}${set ? `, ${set}` : ""}, mode ${t.mode}${alert}${t.asOf ? `, read ${t.asOf}` : ""}`);
  }
  return lines.join("\n");
}
