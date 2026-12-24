// Home's condensed "At the door" card (src/lib/ringLines.ts): one line per camera, rings first.
import assert from "node:assert/strict";
import { LOW_BATTERY, PER_CAMERA_HISTORY, ringLineText, ringLineTrouble, ringLines } from "../src/lib/ringLines.ts";

const now = new Date(2026, 11, 23, 18, 30);
const at = (day, hh, mm) => new Date(2026, 11, day, hh, mm).toISOString();
const text = (line) => ringLineText(line, now, "en-US");

const devices = [
  { name: "Front Door", kind: "doorbell", battery: 80, online: true },
  { name: "Driveway", kind: "camera", battery: null, online: true },
  { name: "Backyard", kind: "camera", battery: 12, online: true },
  { name: "Garage", kind: "camera", battery: null, online: false },
  { name: "Hallway Chime", kind: "chime", battery: null, online: true },
  { name: "Cabin Chime", kind: "chime", battery: null, online: false },
];
const events = [
  { at: at(23, 18, 12), device: "Driveway", deviceKind: "camera", kind: "motion" },
  { at: at(23, 17, 50), device: "Driveway", deviceKind: "camera", kind: "motion" },
  { at: at(23, 9, 5), device: "Driveway", deviceKind: "camera", kind: "motion" },
  { at: at(23, 8, 0), device: "Driveway", deviceKind: "camera", kind: "motion" },
  { at: at(23, 18, 20), device: "Front Door", deviceKind: "doorbell", kind: "motion" },
  { at: at(23, 18, 14), device: "Front Door", deviceKind: "doorbell", kind: "ding" },
  { at: at(23, 16, 2), device: "Front Door", deviceKind: "doorbell", kind: "ding" },
  { at: at(22, 21, 40), device: "Backyard", deviceKind: "camera", kind: "motion" },
  { at: at(19, 7, 15), device: "Front Door", deviceKind: "doorbell", kind: "motion" },
  { at: "not a date", device: "Driveway", deviceKind: "camera", kind: "motion" },
];

const lines = ringLines(devices, events, now);
// Rang today first, then the newest anything, then the quiet ones; chimes only when something's wrong.
assert.deepEqual(lines.map(line => line.name), ["Front Door", "Driveway", "Backyard", "Cabin Chime", "Garage"]);
const [front, drive, back, chime, garage] = lines;
assert.equal(text(front), "rang 6:14 PM · 2 rings, 1 motion today");
assert.equal(text(drive), "motion 6:12 PM · 4 today");
assert.equal(text(back), "motion yesterday 9:40 PM");
assert.equal(ringLineTrouble(back), `battery 12%`);
assert.ok(12 <= LOW_BATTERY);
assert.equal(text(garage), "nothing lately");
assert.equal(ringLineTrouble(garage), "offline");
assert.equal(ringLineTrouble(chime), "offline");
assert.equal(ringLineTrouble(front), null);
assert.equal(ringLineTrouble(drive), null, "plugged in is fine");

// One ring and nothing else: no count. One motion: no count.
const single = ringLines([], [{ at: at(23, 7, 3), device: "Side Door", deviceKind: "doorbell", kind: "ding" }], now);
assert.equal(text(single[0]), "rang 7:03 AM");
assert.equal(text(ringLines([], [{ at: at(23, 7, 3), device: "Yard", deviceKind: "camera", kind: "motion" }], now)[0]), "motion 7:03 AM");
// Earlier this week, and before that.
assert.equal(text(ringLines([], [{ at: at(21, 7, 3), device: "Yard", deviceKind: "camera", kind: "ding" }], now)[0]), "rang Mon 7:03 AM");
assert.equal(text(ringLines([], [{ at: at(10, 7, 3), device: "Yard", deviceKind: "camera", kind: "motion" }], now)[0]), "motion Dec 10");

// A busy camera: Ring's history gave every event it keeps and they're all today, so the count is a floor.
const busy = Array.from({ length: PER_CAMERA_HISTORY }, (_, i) => ({ at: at(23, 17, i), device: "Driveway", deviceKind: "camera", kind: "motion" }));
assert.equal(text(ringLines([], busy, now)[0]), `motion 5:19 PM · ${PER_CAMERA_HISTORY}+ today`);
// With one from yesterday among them, the count is exact.
assert.equal(text(ringLines([], [...busy.slice(1), { at: at(22, 9, 0), device: "Driveway", deviceKind: "camera", kind: "motion" }], now)[0]), `motion 5:19 PM · ${PER_CAMERA_HISTORY - 1} today`);

// Nothing at all: no lines.
assert.deepEqual(ringLines([], [], now), []);
console.log("ring-lines tests passed");
