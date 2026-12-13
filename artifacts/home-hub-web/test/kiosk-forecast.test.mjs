// Home's forecast card: recess in the middle slot on school days, folded away otherwise
// unless rain, snow or a big swing is coming (src/components/kiosk/forecastPlan.ts).
import assert from "node:assert/strict";
import { forecastNotable, recessClock, recessPart, withRecess } from "../src/components/kiosk/forecastPlan.ts";

const today = "2026-12-14";
const at = (hhmm) => { const d = new Date(2026, 11, 14); const [h, m] = hhmm.split(":").map(Number); d.setHours(h, m, 0, 0); return d; };
const hourly = Array.from({ length: 24 }, (_, h) => ({ time: `${today}T${String(h).padStart(2, "0")}:00`, tempF: 20 + h, feelsLikeF: 14 + h, code: 2, isDay: h >= 7 && h < 17 }));
const recess = [{ label: "Recess", time: "11:30" }];

assert.equal(recessClock("11:30"), "11:30");
assert.equal(recessClock("13:00"), "1 PM");

// 11:30 reads the noon hour; the slot says the time and "feels like".
const part = recessPart(hourly, recess, today, at("08:15"), true);
assert.equal(part.label, "Recess · 11:30");
assert.equal(part.tempF, 32);
assert.equal(part.feelsLikeF, 26);
assert.equal(part.recess, true);
// Not on a non-school day, and gone once recess is over (15 minutes in).
assert.equal(recessPart(hourly, recess, today, at("08:15"), false), null);
assert.ok(recessPart(hourly, recess, today, at("11:40"), true), "still out at recess");
assert.equal(recessPart(hourly, recess, today, at("11:45"), true), null);
// Two recesses: the next one that isn't over; a named one keeps its name.
const two = [{ label: "Afternoon recess", time: "13:30" }, { label: "Recess", time: "11:30" }];
assert.equal(recessPart(hourly, two, today, at("12:00"), true).label, "Afternoon recess · 1:30");
assert.equal(recessPart(hourly, two, today, at("13:50"), true), null);
assert.equal(recessPart([], recess, today, at("08:15"), true), null, "no hourly forecast, no slot");

// The middle slot becomes recess.
const parts = ["Morning", "Midday", "Evening"].map((label, i) => ({ key: label, label, tempF: 20 + i, code: 2, isDay: true, tomorrow: false }));
assert.deepEqual(withRecess(parts, part).map(p => p.label), ["Morning", "Recess · 11:30", "Evening"]);
assert.deepEqual(withRecess(parts, null), parts);

// Folded unless rain or snow, the radar flag, or a big swing.
assert.equal(forecastNotable(parts, false), false);
assert.equal(forecastNotable(parts, true), true, "the server says rain is near");
assert.equal(forecastNotable([...parts.slice(0, 2), { ...parts[2], code: 73 }], false), true, "snow later");
assert.equal(forecastNotable([parts[0], { ...parts[1], tempF: 45 }], false), true, "a 25° swing");
console.log("kiosk forecast tests passed");
