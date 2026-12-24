// When a morning routine opens on the wall screen (src/lib/routineWindow.ts,
// the server's src/lib/routineWindowRules.ts byte for byte): the owner's
// 2026-12-23 asks, "No morning routine notification on non school days, maybe
// ability to turn it on once awake?" and "First hatch triggers morning
// routine". The pop-up and Home's pill follow it, a routine a kid started
// never pops up, and every place that decides a routine is open passes today's
// day along. The rule's own cases are in api-server test:routine-window.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { routinePill, routinePopups, openRoutineGroups } from "../src/lib/kioskPopups.ts";
import { canStartAt, routineWindow } from "../src/lib/routineWindow.ts";
import { shouldCelebrateReady } from "../src/lib/kioskCelebrate.ts";
import { summaryRoutinesForSchool, homeToday } from "../src/components/kiosk/homeToday.ts";

const read = (file) => readFileSync(new URL(file, import.meta.url), "utf8");
assert.equal(read("../src/lib/routineWindow.ts"), read("../../api-server/src/lib/routineWindowRules.ts"), "one rule: the screen's copy is the server's");

const today = "2026-12-22"; // a Tuesday of winter break
const at = (hhmm) => { const d = new Date(2026, 11, 22); const [h, m] = hhmm.split(":").map(Number); d.setHours(h, m, 0, 0); return d; };
const routine = (kidName, name, startsAt, endsAt, extra = {}) => ({ id: `${kidName}:${name}`, name, kidName, startsAt, endsAt, finished: false, done: 0, total: 6, ...extra });
const kids = [routine("Holden", "Morning", "06:45", "07:45"), routine("Daphne", "Morning", "06:45", "07:45"), routine("Holden", "Bedtime", "19:30", "20:30")];
const SCHOOL = { schoolDay: true, hatchWake: null };
const OFF = { schoolDay: false, hatchWake: null };

// A day off, no Hatch: nothing at 6:45 (the winter-break chime), no pill, all morning.
assert.deepEqual(routinePopups(kids, at("06:45"), today, OFF), []);
assert.equal(routinePill(kids, at("07:00"), today, OFF), null);
assert.deepEqual(openRoutineGroups(kids, at("09:00"), OFF), []);
// Bedtime keeps its set time either way.
assert.equal(routinePopups(kids, at("19:31"), today, OFF).length, 1);

// A day off, the first Hatch wake-up at 8:10: the pop-up then (with its chime), for an hour.
const hatch = { schoolDay: false, hatchWake: "08:10" };
assert.deepEqual(routinePopups(kids, at("06:45"), today, hatch), []);
const [hatchPopup] = routinePopups(kids, at("08:12"), today, hatch);
assert.equal(hatchPopup.key, `routine:Morning:08:10:${today}`, "remembered by when it opened");
assert.match(hatchPopup.detail, /Holden · Daphne · until 9:10/);
assert.deepEqual(routinePopups(kids, at("08:26"), today, hatch), [], "only in its first minutes, as before");
assert.equal(routinePill(kids, at("08:40"), today, hatch)?.text, "Morning · Holden & Daphne");
assert.equal(routinePill(kids, at("09:10"), today, hatch), null, "closed after the set window's length");

// A day off, started by a kid at 9:05: open (Home's pill), but no pop-up or chime: they're at the screen.
const started = kids.map(item => item.name === "Morning" ? { ...item, startedAt: "09:05" } : item);
assert.deepEqual(routinePopups(started, at("09:05"), today, OFF), []);
assert.equal(routinePill(started, at("09:06"), today, OFF)?.text, "Morning · Holden & Daphne");
assert.equal(routinePill(started, at("09:06"), today, OFF)?.popupKey, `routine:Morning:09:05:${today}`);
assert.equal(canStartAt(routineWindow(started[0], OFF), 9 * 60 + 30), false, "open: no Start");
assert.equal(canStartAt(routineWindow(started[0], OFF), 10 * 60 + 5), true, "closed again: any kid can Start it again");
// An early tap (5:30, closed at 6:30) doesn't stop the first Hatch wake-up opening it, with its pop-up.
const early = kids.map(item => item.name === "Morning" ? { ...item, startedAt: "05:30" } : item);
assert.equal(routinePopups(early, at("07:01"), today, { schoolDay: false, hatchWake: "07:00" })[0]?.key, `routine:Morning:07:00:${today}`);
assert.equal(canStartAt(routineWindow(kids[0], OFF), 7 * 60), true, "a day off: Start is offered");
assert.equal(canStartAt(routineWindow(kids[0], SCHOOL), 6 * 60), false, "a school day: no Start");

// A school day: the set start, or the first Hatch if earlier (a later Hatch changes nothing).
assert.equal(routinePopups(kids, at("06:46"), today, SCHOOL)[0]?.key, `routine:Morning:06:45:${today}`);
assert.equal(routinePopups(kids, at("06:46"), today)[0]?.key, `routine:Morning:06:45:${today}`, "no day given: the set windows, as before");
assert.equal(routinePopups(kids, at("06:22"), today, { schoolDay: true, hatchWake: "06:20" })[0]?.key, `routine:Morning:06:20:${today}`);
assert.deepEqual(routinePopups(kids, at("06:22"), today, { schoolDay: true, hatchWake: "07:00" }), []);
assert.equal(routinePopups(kids, at("06:46"), today, { schoolDay: true, hatchWake: "07:00" }).length, 1);

// Home today (#284) still applies on a school day: a kid at home is left out of the pop-up.
const holdenHome = homeToday({ kids: [{ id: "1", name: "Holden" }, { id: "2", name: "Daphne" }], homeToday: ["1"], routines: kids, schoolDay: true, recessNames: [] });
assert.match(routinePopups(summaryRoutinesForSchool(kids, holdenHome), at("06:50"), today, SCHOOL)[0]?.detail ?? "", /^Daphne · until/);

// "Everyone's ready!" stays a school-morning thing: never on a day off.
assert.equal(shouldCelebrateReady({ schoolMorning: false, allDone: true, shownOn: null, today }), false);

// Every place that decides a routine is open is given today's day.
const page = read("../src/pages/Kiosk.tsx");
assert.match(page, /const routineSchoolDay = schoolToday && readySummary\?\.routineDay\?\.schoolDay !== false;/, "a day off by the screen's isSchoolDay or the server's");
assert.match(page, /useKioskRoutines\(state\.kind === "ready", routineDay\)/);
assert.match(page, /routinePopups\(summaryRoutinesForSchool\(withStartedAt\(readySummary\.routines, routines\.routines\), home\), now, readySummary\.today, routineDay\)/);
assert.match(page, /routineDay=\{routineDay\}/, "Home's pill");
assert.ok(read("../src/components/kiosk/KioskHomeTab.tsx").includes("routinePill((summary as { routines?: unknown }).routines, now, today, routineDay)"));
assert.match(read("../src/components/kiosk/KioskKidsTab.tsx"), /openRoutinesLeft\(routines\.routines, now, routines\.day\)/);
const section = read("../src/components/kiosk/KioskRoutines.tsx");
assert.match(section, /body: JSON\.stringify\(\{ done, timezone: timeZone, schoolDay \}\)/, "ticks say what the screen thinks of today");
assert.match(section, /body: JSON\.stringify\(\{ timezone: timeZone, schoolDay \}\)/, "and so does Start");
assert.match(section, /\/api\/kiosk\/routines\/\$\{encodeURIComponent\(routineId\)\}\/start/);
assert.doesNotMatch(section, /minutesOf\(routine\.startsAt\)/, "no window read straight off the set times any more");
assert.match(section, /routineOpen\(routine, now, data\.day\)/);
// The dev fake can show a day off.
assert.match(read("../dev/kiosk-fake-summary.js"), /__kioskFakeRoutineDay/);

console.log("kiosk routine window tests passed");
