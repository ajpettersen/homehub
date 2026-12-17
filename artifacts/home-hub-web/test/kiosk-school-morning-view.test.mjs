// The School morning view's window (src/components/kiosk/schoolMorningView.ts):
// from the earlier of the kids' first Hatch wake-up and the parent's time (else
// an hour before the bus) until the last morning departure leaves (no grace since 2026-12-15).
// Plus the per-kid columns, the verse's hours and chores waiting for the bus.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  allMorningRoutinesDone, choresWaitUntil, inMorningWindow, kidColumnState, kidDeparture, lastMorningDeparture, morningCountdownText,
  morningKids, morningRoutines, nextMorningDeparture, routineDone, columnDropLimit, columnRowsShown, openReminders, MAX_REMINDER_ROWS, schoolDayLine, schoolMorningShowing, schoolMorningWindow, verseHours, verseShowing,
} from "../src/components/kiosk/schoolMorningView.ts";
import { NIGHT_CLOCK, inNightClockHours } from "../src/lib/kioskFrame.ts";

const at = (hhmm, s = 0) => { const d = new Date(2026, 11, 14); const [h, m] = hhmm.split(":").map(Number); d.setHours(h, m, s, 0); return d; };
const bus = { id: "1", name: "Bus", time: "07:55" };
const carpool = { id: "2", name: "Carpool", time: "08:20" };
const soccer = { id: "3", name: "Soccer", time: "16:30" };
const config = (extra = {}) => ({ enabled: true, startTime: null, hatchWake: null, ...extra });
const window = (extra, departures = [bus, soccer], schoolDay = true) => schoolMorningWindow({ config: config(extra), schoolDay, departures });

// The earlier of the Hatch wake-up and the parent's time (2026-12-15: a later Hatch used to win).
let w = window({ hatchWake: "06:45", startTime: "06:30" });
assert.equal(w.startedBy, "time");
assert.equal(w.start, 6 * 60 + 30);
w = window({ hatchWake: "07:05", startTime: "06:45" });
assert.equal(w.start, 6 * 60 + 45); // production's 06:45 isn't pushed later by a 7:05 wake
assert.equal(window({ hatchWake: "06:20", startTime: "06:45" }).startedBy, "hatch");
assert.equal(window({ hatchWake: "06:45", startTime: "06:45" }).startedBy, "hatch"); // a tie
w = window({ hatchWake: "06:45" });
assert.equal(w.startedBy, "hatch");
assert.equal(w.start, 6 * 60 + 45);
assert.equal(w.end, 7 * 60 + 55);
assert.deepEqual(w.departures.map(d => d.id), ["1"]); // afternoon departures aren't the morning
// Minutes before the first morning departure (0115) win over the older clock time; still the earlier of it and the Hatch.
w = window({ startLeadMin: 90, startTime: "06:45" }); // bus 7:55
assert.equal(w.startedBy, "lead");
assert.equal(w.start, 6 * 60 + 25);
assert.equal(window({ startLeadMin: 30, hatchWake: "07:00" }).startedBy, "hatch");
assert.equal(window({ startLeadMin: 90, hatchWake: "07:00" }).start, 6 * 60 + 25);
assert.equal(window({ startLeadMin: 60 }, [bus, carpool]).start, 6 * 60 + 55); // counted from the first departure
assert.equal(window({ startLeadMin: null, startTime: "06:45" }).startedBy, "time");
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
// Ends when the last morning departure leaves, even a late-start one after 10:00.
assert.equal(window({}, [bus, carpool]).end, 8 * 60 + 20);
assert.equal(window({}, [{ id: "4", name: "Late", time: "10:25" }]).end, 10 * 60 + 25);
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
assert.equal(inMorningWindow(w, at("08:19", 59)), true);
assert.equal(inMorningWindow(w, at("08:20")), false);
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

assert.equal(lastMorningDeparture([bus, carpool, soccer]), "08:20");
assert.equal(lastMorningDeparture([soccer]), null);

// ── The verse of the day: from the night clock's end for N hours (owner, 2026-12-15) ──
// The night clock is 10 PM to 6 AM, read from one constant the verse shares.
assert.deepEqual(NIGHT_CLOCK, { startHour: 22, endHour: 6 });
assert.equal(inNightClockHours(5), true);
assert.equal(inNightClockHours(6), false);
assert.equal(inNightClockHours(21), false);
assert.equal(inNightClockHours(22), true);
// Default 3 hours: 6:00 to 9:00, every day alike.
assert.equal(verseShowing(at("05:59", 59)), false); // still the night clock
assert.equal(verseShowing(at("06:00")), true); // the moment the night clock ends
assert.equal(verseShowing(at("08:59", 59)), true);
assert.equal(verseShowing(at("09:00")), false);
assert.equal(verseShowing(at("23:00")), false);
// The household's hours.
assert.equal(verseShowing(at("06:59"), 1), true);
assert.equal(verseShowing(at("07:00"), 1), false);
assert.equal(verseShowing(at("17:59"), 12), true);
assert.equal(verseShowing(at("18:00"), 12), false);
// It follows the night clock's end, wherever that is.
assert.equal(verseShowing(at("06:30"), 3, { endHour: 7 }), false);
assert.equal(verseShowing(at("07:00"), 3, { endHour: 7 }), true);
assert.equal(verseShowing(at("09:59"), 3, { endHour: 7 }), true);
assert.equal(verseShowing(at("10:00"), 3, { endHour: 7 }), false);
// The summary's hours: a whole number 1–12, else 3 (before the migration, or anything odd).
assert.equal(verseHours({ verseHours: 5 }), 5);
assert.equal(verseHours({ verseHours: 12 }), 12);
assert.equal(verseHours({}), 3);
assert.equal(verseHours(null), 3);
assert.equal(verseHours({ verseHours: 0 }), 3);
assert.equal(verseHours({ verseHours: 13 }), 3);
assert.equal(verseHours({ verseHours: 2.5 }), 3);
assert.equal(verseHours({ verseHours: "4" }), 3);

// ── Chores wait for the bus on a school day ──
assert.equal(choresWaitUntil([bus, carpool], true, at("07:00")), "08:20");
assert.equal(choresWaitUntil([bus, carpool], true, at("08:20")), null);
assert.equal(choresWaitUntil([bus], false, at("07:00")), null); // not a school day
assert.equal(choresWaitUntil([soccer], true, at("07:00")), null); // no morning departure

// ── One column per kid ──
const kids = [{ name: "Holden", color: "blue" }, { name: "Brody", color: "red" }, { name: "Daphne", color: "pink" }, { name: "Baby", color: null }];
const routine = (kidName, steps, extra = {}) => ({ id: kidName, kidName, kidColor: null, startsAt: "06:45", finished: false, steps: steps.map((done, i) => ({ id: `${kidName}${i}`, done })), ...extra });
const routines = [routine("Brody", [true, false]), routine("Holden", [true, true]), routine("Daphne", [false]), routine("Holden", [false], { id: "eve", startsAt: "19:00" })];
// Household order; a kid with neither a morning routine nor recess (Baby) gets no column.
assert.deepEqual(morningKids(kids, routines).map(column => column.name), ["Holden", "Brody", "Daphne"]);
assert.equal(morningKids(kids, routines)[0].routine.startsAt, "06:45"); // the morning one, not the evening one
// A recess time makes a school kid without a routine a column; no one qualifying shows every kid.
assert.deepEqual(morningKids(kids, [], ["Daphne"]).map(column => column.name), ["Daphne"]);
assert.deepEqual(morningKids(kids.slice(0, 2), []).map(column => column.name), ["Holden", "Brody"]);
// A routine for a name not on the list still gets a column, after the kids.
assert.deepEqual(morningKids(kids.slice(0, 1), [routine("Cousin", [false])]).map(column => column.name), ["Cousin"]);
// Each kid's own departure, else the household's, else the earliest.
const holdenBus = { id: "h", name: "Bus", time: "07:20", people: [{ name: "Holden" }] };
const others = { id: "o", name: "Bus", time: "08:05", people: [] };
assert.equal(kidDeparture("Holden", [others, holdenBus]).id, "h");
assert.equal(kidDeparture("Brody", [others, holdenBus]).id, "o");
assert.equal(kidDeparture("Brody", [holdenBus]).id, "h");
assert.equal(kidDeparture("Brody", [soccer]), null);
// A column finishes on its own: done when everything is, gone once their bus has left (whichever is first).
assert.equal(routineDone(routine("x", [true, true])), true);
assert.equal(routineDone(routine("x", [true, false])), false);
assert.equal(routineDone(routine("x", [false], { finished: true })), true);
assert.equal(kidColumnState({ departure: holdenBus, done: false, now: at("07:00") }), "going");
assert.equal(kidColumnState({ departure: holdenBus, done: true, now: at("07:00") }), "done");
assert.equal(kidColumnState({ departure: holdenBus, done: false, now: at("07:20") }), "gone");
assert.equal(kidColumnState({ departure: null, done: false, now: at("09:00") }), "going");
// Sports news waits for every morning routine (evening ones don't count; none at all: no reward to give).
assert.equal(allMorningRoutinesDone(routines), false);
assert.equal(allMorningRoutinesDone([routine("Holden", [true]), routine("Brody", [false], { finished: true }), routine("Eve", [false], { startsAt: "19:00" })]), true);
assert.equal(allMorningRoutinesDone([]), false);
// Late start or early release: one line for every column.
assert.equal(schoolDayLine([{ date: "2026-12-14", kind: "late", time: "10:00", delayMinutes: null }], "2026-12-14"), "Late start: school at 10:00");
assert.equal(schoolDayLine([{ date: "2026-12-14", kind: "late", time: null, delayMinutes: 120 }], "2026-12-14"), "Late start: 120 min later");
assert.equal(schoolDayLine([{ date: "2026-12-14", kind: "early", time: "13:00", delayMinutes: null }], "2026-12-14"), "Early release at 1:00");
assert.equal(schoolDayLine([{ date: "2026-12-14", kind: "off", time: null, delayMinutes: null }], "2026-12-14"), null);
assert.equal(schoolDayLine(undefined, "2026-12-14"), null);

// A kid's column: the whole routine first (2026-12-17). Done reminders fall off; info rows, then reminders, give way
// before any step hides.
{
  const rem = (id, time, doneToday = false) => ({ id, time, doneToday });
  assert.deepEqual(openReminders([rem("b", "15:00"), rem("a", "07:10"), rem("c", "07:05", true)]).map(x => x.id), ["a", "b"]);
  const row = (key, icon) => ({ key, icon });
  const info = [row("school", "school"), row("r1", "reminder"), row("r2", "reminder"), row("r3", "reminder"), row("recess", "recess"), row("breakfast", "breakfast")];
  assert.equal(MAX_REMINDER_ROWS, 2);
  // breakfast, recess, school (3) + two listed reminders + the "+N more" line.
  assert.equal(columnDropLimit(info), 6);
  const keys = (drop) => columnRowsShown(info, drop).rows.map(x => x.key);
  const more = (drop) => columnRowsShown(info, drop).moreReminders;
  assert.deepEqual(keys(0), ["school", "r1", "r2", "recess", "breakfast"]);
  assert.equal(more(0), 1); // the third reminder
  assert.deepEqual(keys(1), ["school", "r1", "r2", "recess"]); // breakfast first
  assert.deepEqual(keys(3), ["r1", "r2"]); // then recess, then the school line
  assert.deepEqual(keys(4), ["r1"]); // the latest reminder next
  assert.equal(more(4), 2);
  assert.deepEqual(keys(5), []);
  assert.equal(more(5), 3);
  assert.equal(more(6), 0); // and last that line: only now may a step hide
  // No reminders: no "+N more" step.
  assert.equal(columnDropLimit([row("recess", "recess")]), 1);
  assert.equal(columnRowsShown([row("recess", "recess")], 0).moreReminders, 0);
  // The component steps reminders down before steps (the order in its fit loop).
  const view = readFileSync(new URL("../src/components/kiosk/KioskSchoolMorningView.tsx", import.meta.url), "utf8");
  assert.match(view, /else if \(fit\.drop < dropLimit\) setSqueeze\(\{ \.\.\.fit, drop: fit\.drop \+ 1 \}\);\s*else if \(listing && showing > MIN_STEPS\)/);
  assert.match(view, /openReminders\(reminders\)/);
}

console.log("kiosk school morning view tests passed");
