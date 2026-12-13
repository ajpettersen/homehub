import assert from "node:assert/strict";
import { parseFrameSettings } from "../src/lib/kioskFrame";

assert.deepEqual(parseFrameSettings({ enabled: true, days: 127, from: "22:00", until: "06:30" }), { enabled: true, days: 127, from: "22:00", until: "06:30" });
assert.deepEqual(parseFrameSettings({ enabled: false, days: 62, from: "09:00", until: "15:00" }), { enabled: false, days: 62, from: "09:00", until: "15:00" });
// Times must be real and different.
assert.equal(parseFrameSettings({ enabled: true, days: 127, from: "24:00", until: "06:00" }), null);
assert.equal(parseFrameSettings({ enabled: true, days: 127, from: "07:00", until: "07:00" }), null);
assert.equal(parseFrameSettings({ enabled: true, days: 127, from: "7:00", until: "08:00" }), null);
// At least one day, nothing past Saturday.
assert.equal(parseFrameSettings({ enabled: true, days: 0, from: "22:00", until: "06:00" }), null);
assert.equal(parseFrameSettings({ enabled: true, days: 128, from: "22:00", until: "06:00" }), null);
assert.equal(parseFrameSettings({ enabled: true, days: 1.5, from: "22:00", until: "06:00" }), null);
assert.equal(parseFrameSettings({ enabled: "yes", days: 127, from: "22:00", until: "06:00" }), null);
assert.equal(parseFrameSettings(null), null);

console.log("kiosk frame tests passed");
