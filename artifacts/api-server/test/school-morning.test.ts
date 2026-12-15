import assert from "node:assert/strict";
import { earliestKidWake, isKidsHatch, parseSchoolMorningSettings } from "../src/lib/schoolMorningRules";

// ── settings ──────────────────────────────────────────────────────────────────
assert.deepEqual(parseSchoolMorningSettings({ enabled: true, startTime: null }), { enabled: true, startTime: null, startLeadMin: null });
assert.deepEqual(parseSchoolMorningSettings({ enabled: false }), { enabled: false, startTime: null, startLeadMin: null });
assert.deepEqual(parseSchoolMorningSettings({ enabled: true, startTime: "06:30" }), { enabled: true, startTime: "06:30", startLeadMin: null });
// Minutes before the bus (0115): 15–180 in steps of 5; the older start time is kept alongside.
assert.deepEqual(parseSchoolMorningSettings({ enabled: true, startTime: "06:45", startLeadMin: 90 }), { enabled: true, startTime: "06:45", startLeadMin: 90 });
assert.equal(parseSchoolMorningSettings({ enabled: true, startLeadMin: 15 })?.startLeadMin, 15);
assert.equal(parseSchoolMorningSettings({ enabled: true, startLeadMin: 180 })?.startLeadMin, 180);
for (const lead of [10, 185, 92, 60.5, "60", -60]) assert.equal(parseSchoolMorningSettings({ enabled: true, startLeadMin: lead }), null, String(lead));
for (const bad of [null, "x", {}, { enabled: "yes" }, { enabled: true, startTime: "6:30" }, { enabled: true, startTime: "24:00" }, { enabled: true, startTime: 630 }, { enabled: true, startTime: "06:30; drop" }]) {
  assert.equal(parseSchoolMorningSettings(bad), null, JSON.stringify(bad));
}

// ── Hatch: the kids' first wake-up today ──────────────────────────────────────
assert.equal(isKidsHatch("riot"), true);
assert.equal(isKidsHatch("restMini"), true);
assert.equal(isKidsHatch("restoreIot"), false);
assert.equal(isKidsHatch("restoreV5"), false);

const WEEKDAYS = 2 | 4 | 8 | 16 | 32;
const alarm = (wakeTime: string | null, daysMask: number, enabled = true, kind: "wake" | "bedtime" = "wake") =>
  ({ id: "1", kind, name: "Wake", enabled, wakeTime, days: "", daysMask });
const device = (product: string, alarms: ReturnType<typeof alarm>[]) =>
  ({ id: "d", name: "Hatch", product, modelName: null, alarmsSupported: true, alarms });

const monday = "2026-12-14"; // a Monday
const saturday = "2026-12-19";
const snapshot = {
  devices: [
    device("riot", [alarm("07:00", WEEKDAYS), alarm("19:30", 127, true, "bedtime")]),
    device("restMini", [alarm("06:45", WEEKDAYS), alarm("06:00", WEEKDAYS, false)]),
    // A parent's Restore never starts the kids' morning.
    device("restoreV5", [alarm("05:30", WEEKDAYS)]),
    device("restPlus", [alarm("08:30", 1 | 64), alarm(null, WEEKDAYS)]),
  ],
};
assert.equal(earliestKidWake(snapshot, monday), "06:45");
assert.equal(earliestKidWake(snapshot, saturday), "08:30");
// "Once" alarms (no days) don't count, nor bedtimes.
assert.equal(earliestKidWake({ devices: [device("riot", [alarm("06:00", 0), alarm("05:00", 127, true, "bedtime")])] }, monday), null);
assert.equal(earliestKidWake(null, monday), null);
assert.equal(earliestKidWake({ devices: [] }, monday), null);

console.log("school-morning: all checks passed");
