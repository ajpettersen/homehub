import assert from "node:assert/strict";
import { pickupOn } from "../src/lib/kioskTomorrow";

// 2026-12-17 is a Thursday (weekday 4).
assert.equal(pickupOn(null, "2026-12-17"), null);
assert.equal(pickupOn({ trashWeekday: null, recycling: "none", recyclingStart: null }, "2026-12-17"), null);
assert.equal(pickupOn({ trashWeekday: 4, recycling: "none", recyclingStart: null }, "2026-12-17"), "trash");
assert.equal(pickupOn({ trashWeekday: 4, recycling: "none", recyclingStart: null }, "2026-12-18"), null);
assert.equal(pickupOn({ trashWeekday: 4, recycling: "weekly", recyclingStart: null }, "2026-12-17"), "trash_recycling");
const biweekly = { trashWeekday: 4, recycling: "biweekly" as const, recyclingStart: "2026-12-03" };
assert.equal(pickupOn(biweekly, "2026-12-17"), "trash_recycling");
assert.equal(pickupOn(biweekly, "2026-12-24"), "trash");
assert.equal(pickupOn(biweekly, "2026-11-19"), "trash_recycling", "before the start date counts back too");
console.log("kiosk-tomorrow tests passed");
