// The wall screen's thermostat − / + (src/components/kiosk/kioskThermostatControl.ts).
import assert from "node:assert/strict";
import { hasChange, modeWord, rangeFor, runningWord, setpointLabel, setpointsFor, shownSetpoint, stepSetpoint } from "../src/components/kiosk/kioskThermostatControl.ts";

const control = { heat: [50, 80], cool: [62, 88], gap: 2, step: 1, held: false };
const heating = { mode: "heat", heatSetpoint: 68, coolSetpoint: 76 };

// + and − move one step from the thermostat's own setpoint, then from the pending target.
let pending = stepSetpoint(heating, control, "heat", null, 1);
assert.deepEqual(pending, { kind: "heat", value: 69 });
pending = stepSetpoint(heating, control, "heat", pending, 1);
assert.deepEqual(pending, { kind: "heat", value: 70 });
assert.equal(shownSetpoint(heating, "heat", pending), 70);
assert.equal(hasChange(heating, pending), true);
assert.equal(hasChange(heating, { kind: "heat", value: 68 }), false, "back where it was: nothing to send");
assert.equal(hasChange(heating, null), false);

// Ends of the range turn the button off; a setpoint already outside moves in, never further out.
assert.equal(stepSetpoint({ ...heating, heatSetpoint: 80 }, control, "heat", null, 1), null);
assert.equal(stepSetpoint({ ...heating, heatSetpoint: 50 }, control, "heat", null, -1), null);
assert.deepEqual(stepSetpoint({ ...heating, heatSetpoint: 45 }, control, "heat", null, 1), { kind: "heat", value: 50 });
assert.equal(stepSetpoint({ ...heating, heatSetpoint: 45 }, control, "heat", null, -1), null);
assert.equal(stepSetpoint({ ...heating, heatSetpoint: null }, control, "heat", null, 1), null, "unknown setpoint: no guess");
assert.equal(stepSetpoint(heating, { ...control, heat: null }, "heat", null, 1), null);

// Auto keeps the gap from the other setpoint.
const auto = { mode: "auto", heatSetpoint: 70, coolSetpoint: 73 };
assert.deepEqual(rangeFor(auto, control, "heat"), [50, 71]);
assert.deepEqual(rangeFor(auto, control, "cool"), [72, 88]);
assert.deepEqual(stepSetpoint(auto, control, "heat", null, 1), { kind: "heat", value: 71 });
assert.equal(stepSetpoint(auto, control, "heat", { kind: "heat", value: 71 }, 1), null);
assert.equal(rangeFor({ mode: "auto", heatSetpoint: 49, coolSetpoint: 51 }, control, "heat"), null, "no room left");
// A pending heat target doesn't move cool's own number.
assert.equal(shownSetpoint(auto, "cool", { kind: "heat", value: 71 }), 73);

// Celsius: half degrees.
const celsius = { heat: [10, 27], cool: [17, 31], gap: 1, step: 0.5, held: false };
assert.deepEqual(stepSetpoint({ mode: "heat", heatSetpoint: 20, coolSetpoint: null }, celsius, "heat", null, 1), { kind: "heat", value: 20.5 });

// Words.
assert.equal(setpointLabel("heat", 68, "F"), "Heat to 68");
assert.equal(setpointLabel("cool", 23.4, "C"), "Cool to 23.5");
assert.equal(setpointLabel("heat", null, "F"), "Heat to –");
assert.deepEqual(setpointsFor("auto"), ["heat", "cool"]);
assert.deepEqual(setpointsFor("off"), []);
assert.equal(modeWord("auto"), "Auto");
assert.equal(runningWord("heating"), "Heating");
assert.equal(runningWord("idle"), null);

console.log("kiosk thermostat control tests passed");
