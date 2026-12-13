// Home's forecast card: folded away unless rain, snow or a big swing is coming
// (src/components/kiosk/forecastPlan.ts).
import assert from "node:assert/strict";
import { forecastNotable } from "../src/components/kiosk/forecastPlan.ts";

const parts = ["Morning", "Midday", "Evening"].map((label, i) => ({ key: label, label, tempF: 20 + i, code: 2, isDay: true, tomorrow: false }));
assert.equal(forecastNotable(parts, false), false);
assert.equal(forecastNotable(parts, true), true, "the server says rain is near");
assert.equal(forecastNotable([...parts.slice(0, 2), { ...parts[2], code: 73 }], false), true, "snow later");
assert.equal(forecastNotable([parts[0], { ...parts[1], tempF: 45 }], false), true, "a 25° swing");
console.log("kiosk forecast tests passed");
