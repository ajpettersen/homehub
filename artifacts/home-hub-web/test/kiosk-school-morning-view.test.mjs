// The School morning view's window (src/components/kiosk/schoolMorningView.ts):
// from the kids' first Hatch wake-up (else the parent's time, else an hour
// before the bus) until 10 minutes after the last morning departure, 10:00 at most.
import assert from "node:assert/strict";
import {
  inMorningWindow, morningCountdownText, morningRoutines, nextMorningDeparture, schoolMorningShowing, schoolMorningWindow,
} from "../src/components/kiosk/schoolMorningView.ts";

const at = (hhmm, s = 0) => { const d = new Date(2026, 11, 14); const [h, m] = hhmm.split(":").map(Number); d.setHours(h, m, s, 0); return d; };
const bus = { id: "1", name: "Bus", time: "07:55" };
const carpool = { id: "2", name: "Carpool", time: "08:20" };
const soccer = { id: "3", name: "Soccer", time: "16:30" };
const config = (extra = {}) => ({ enabled: true, startTime: null, hatchWake: null, ...extra });
const window = (extra, departures = [bus, soccer], schoolDay = true) => schoolMorningWindow({ config: config(extra), schoolDay, departures });

// Hatch first.
let w = window({ hatchWake: "06:45", startTime: "06:30" });
assert.equal(w.startedBy, "hatch");
assert.equal(w.start, 6 * 60 + 45);
assert.equal(w.end, 7 * 60 + 55 + 10);
assert.deepEqual(w.departures.map(d => d.id), ["1"]); // afternoon departures aren't the morning
// No Hatch: the parent's time; neither: an hour before the bus.
assert.equal(window({ startTime: "06:30" }).startedBy, "time");
assert.equal(window({ startTime: "06:30" }).start, 6 * 60 + 30);
w = window({});
assert.equal(w.startedBy, "bus");
assert.equal(w.start, 6 * 60 + 55);
// A wake-up after the bus, or more than 3 hours before it, is ignored.
assert.equal(window({ hatchWake: "08:30" }).startedBy, "bus");
assert.equal(window({ hatchWake: "04:30", startTime: "06:00" }).startedBy, "time");
assert.equal(window({ hatchWake: "04:55" }).startedBy, "hatch");
// Ends after the last morning departure, never past 10:00.
assert.equal(window({}, [bus, carpool]).end, 8 * 60 + 30);
assert.equal(window({}, [{ id: "4", name: "Late", time: "09:55" }]).end, 10 * 60);
// Off, not a school day, or no morning departure: no view.
assert.equal(schoolMorningWindow({ config: config({ enabled: false }), schoolDay: true, departures: [bus] }), null);
assert.equal(schoolMorningWindow({ config: null, schoolDay: true, departures: [bus] }), null);
assert.equal(window({}, [bus], false), null);
assert.equal(window({}, [soccer]), null);
assert.equal(window({}, []), null);

// In and out of the window by the screen's clock.
w = window({ hatchWake: "06:45" }, [bus, carpool]);
assert.equal(inMorningWindow(w, at("06:44", 59)), false);
assert.equal(inMorningWindow(w, at("06:45")), true);
assert.equal(inMorningWindow(w, at("08:29", 59)), true);
assert.equal(inMorningWindow(w, at("08:30")), false);
assert.equal(inMorningWindow(null, at("07:00")), false);
// Left with Home today: not again today; tomorrow is a new day.
assert.equal(schoolMorningShowing(w, at("07:00"), "2026-12-14", null), true);
assert.equal(schoolMorningShowing(w, at("07:00"), "2026-12-14", "2026-12-14"), false);
assert.equal(schoolMorningShowing(w, at("07:00"), "2026-12-14", "2026-12-13"), true);

// The countdown: the next departure still to come, then the last one once all have gone.
let next = nextMorningDeparture(w, at("07:30"));
assert.equal(next.departure.id, "1");
assert.equal(next.later.id, "2");
assert.equal(next.msLeft, 25 * 60_000);
next = nextMorningDeparture(w, at("08:00"));
assert.equal(next.departure.id, "2");
assert.equal(next.later, null);
next = nextMorningDeparture(w, at("08:25"));
assert.equal(next.departure.id, "2");
assert.ok(next.msLeft < 0);
assert.equal(morningCountdownText(25 * 60_000), "25:00");
assert.equal(morningCountdownText(59_001), "1:00");
assert.equal(morningCountdownText(0), "Now!");
assert.equal(morningCountdownText(65 * 60_000), "1 h 05 min");

// Morning routines: those that start before noon, earliest first.
assert.deepEqual(morningRoutines([{ id: "b", startsAt: "19:00" }, { id: "m2", startsAt: "07:00" }, { id: "m1", startsAt: "06:30" }]).map(r => r.id), ["m1", "m2"]);

console.log("kiosk school morning view tests passed");
