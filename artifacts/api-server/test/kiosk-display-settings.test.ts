import assert from "node:assert/strict";
import { parseDisplaySettings } from "../src/lib/kioskDisplay";

assert.deepEqual(parseDisplaySettings({ themeMode: "auto" }), { themeMode: "auto", darkFrom: null, darkUntil: null });
// Times only count for "custom".
assert.deepEqual(parseDisplaySettings({ themeMode: "dark", darkFrom: "20:00", darkUntil: "06:00" }), { themeMode: "dark", darkFrom: null, darkUntil: null });
assert.deepEqual(parseDisplaySettings({ themeMode: "custom", darkFrom: "20:30", darkUntil: "06:45" }), { themeMode: "custom", darkFrom: "20:30", darkUntil: "06:45" });
assert.equal(parseDisplaySettings({ themeMode: "custom", darkFrom: "20:30" }), null);
assert.equal(parseDisplaySettings({ themeMode: "custom", darkFrom: "24:00", darkUntil: "06:00" }), null);
assert.equal(parseDisplaySettings({ themeMode: "custom", darkFrom: "07:00", darkUntil: "07:00" }), null);
assert.equal(parseDisplaySettings({ themeMode: "sepia" }), null);
assert.equal(parseDisplaySettings(null), null);

console.log("kiosk display settings tests passed");
