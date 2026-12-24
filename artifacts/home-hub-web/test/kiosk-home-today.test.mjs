// "Home today" on the wall screen (src/components/kiosk/homeToday.ts; owner,
// 2026-12-22): a kid a parent marked as staying home from school loses their
// School morning column, bus countdown, morning routine pop-up and Home's
// nags for the day, and counts for nothing in "Everyone's ready!" or
// "Chores after the bus"; the other kids are unchanged.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  NOBODY_HOME, choresForHome, departuresForSchool, homeToday, isHomeToday, kidsForSchool, routinesForSchool, summaryRoutinesForSchool,
} from "../src/components/kiosk/homeToday.ts";
import {
  allMorningRoutinesDone, choresWaitUntil, kidDeparture, morningKids, schoolMorningWindow,
} from "../src/components/kiosk/schoolMorningView.ts";
import { activeDeparture } from "../src/components/kiosk/departureTimes.ts";
import { routinePill, routinePopups } from "../src/lib/kioskPopups.ts";
import { timeTile } from "../src/lib/kioskTimeTile.ts";
import { isSchoolDay } from "../src/components/kiosk/kioskSchool.ts";

const today = "2026-12-22";
const at = (hhmm) => { const d = new Date(2026, 11, 22); const [h, m] = hhmm.split(":").map(Number); d.setHours(h, m, 0, 0); return d; };
const kids = [
  { id: "3", name: "Holden Pettersen", color: "#2563EB" },
  { id: "4", name: "Brody", color: "#059669" },
  { id: "5", name: "Daphne", color: "#DB2777" },
];
const person = (name) => ({ name, color: null, initials: null });
const step = (done) => ({ id: String(Math.random()), done });
const routine = (kidName, startsAt, done = false, name = "Morning") => ({
  id: `${kidName}-${startsAt}`, name, kidName, kidColor: null, startsAt, endsAt: startsAt < "12:00" ? "08:00" : "20:30",
  points: 10, streak: 0, finished: done, steps: [step(done), step(done)],
});
const routines = [
  routine("Holden Pettersen", "06:45"), routine("Brody", "06:45"), routine("Daphne", "07:00"),
  routine("Holden Pettersen", "19:30", false, "Bedtime"),
];
const departures = [
  { id: "1", name: "Bus", time: "07:55", windowMinutes: 10, announce: true, people: [person("Holden Pettersen"), person("Brody")] },
  { id: "2", name: "Daphne's carpool", time: "08:20", windowMinutes: 10, announce: true, people: [person("Daphne")] },
  { id: "3", name: "Pickup", time: "15:10", windowMinutes: 10, announce: true, people: [person("Holden Pettersen")] },
  { id: "4", name: "Leave for school", time: "08:30", windowMinutes: 10, announce: true },
  { id: "5", name: "Practice", time: "16:30", windowMinutes: 10, announce: true },
];
const chores = [
  { id: "c1", title: "Feed the dog", assigneeName: "Holden Pettersen" },
  { id: "c2", title: "Unload dishwasher", assigneeName: "Brody" },
  { id: "c3", title: "Water plants", assigneeName: null },
];
const config = { enabled: true, startTime: null, hatchWake: null };

// --- Nobody home: everything exactly as before (the same arrays back) ------------------------------------------
for (const ids of [undefined, null, [], ["99"], "3", [3]]) {
  const home = homeToday({ kids, homeToday: ids, routines });
  assert.equal(home, NOBODY_HOME, JSON.stringify(ids));
  assert.equal(departuresForSchool(departures, home), departures);
  assert.equal(routinesForSchool(routines, home), routines);
  assert.equal(choresForHome(chores, home), chores);
  assert.equal(kidsForSchool(kids, home), kids);
}
assert.equal(departuresForSchool(undefined, homeToday({ kids, homeToday: ["3"], routines })), undefined, "an older server: no departures");

// --- Holden is home ----------------------------------------------------------------------------------------------
const holden = homeToday({ kids, homeToday: ["3"], routines });
assert.deepEqual([...holden.names], ["holden"]);
assert.equal(holden.everyone, false);
assert.equal(isHomeToday(holden, "Holden"), true, "first names match, as the morning code does");
assert.equal(isHomeToday(holden, "Brody"), false);
assert.equal(isHomeToday(holden, null), false);

// His column goes; the others keep theirs.
const columns = morningKids(kidsForSchool(kids, holden), routinesForSchool(routines, holden));
assert.deepEqual(columns.map(column => column.name), ["Brody", "Daphne"]);
// His morning routine is gone from the morning; his bedtime routine stays.
assert.deepEqual(routinesForSchool(routines, holden).map(r => `${r.kidName} ${r.startsAt}`), ["Brody 06:45", "Daphne 07:00", "Holden Pettersen 19:30"]);

// Departures: off the shared bus, his own pickup gone, the unnamed ones stay (Brody and Daphne still go).
const forSchool = departuresForSchool(departures, holden);
assert.deepEqual(forSchool.map(d => [d.id, (d.people ?? []).map(p => p.name)]), [
  ["1", ["Brody"]], ["2", ["Daphne"]], ["4", []], ["5", []],
]);
assert.equal(departures[0].people.length, 2, "the summary's own list isn't changed");
// The shared bus still counts down for Brody; Holden's own column (if he had one) would have no departure of his.
const bus = activeDeparture(forSchool, at("07:50"));
assert.equal(bus?.key, "1@07:55", "same key as before, so a takeover already closed stays closed");
assert.deepEqual(bus.departure.people.map(p => p.name), ["Brody"]);
// A departure only for him never takes over: his pickup at 3:10.
assert.equal(activeDeparture(departures, at("15:05"))?.departure.id, "3");
assert.equal(activeDeparture(forSchool, at("15:05")), null);
assert.equal(kidDeparture("Brody", forSchool)?.id, "1");
assert.equal(kidDeparture("Daphne", forSchool)?.id, "2");
// The morning still has its window.
assert.ok(schoolMorningWindow({ config, schoolDay: true, departures: forSchool }));

// "Everyone's ready!": Holden's unfinished morning routine doesn't hold it back.
const ready = [routine("Holden Pettersen", "06:45", false), routine("Brody", "06:45", true), routine("Daphne", "07:00", true)];
assert.equal(allMorningRoutinesDone(ready), false, "as before, Holden's open routine holds it");
assert.equal(allMorningRoutinesDone(routinesForSchool(ready, holden)), true, "home today: the kids at school are all ready");
assert.deepEqual(morningKids(kidsForSchool(kids, holden), routinesForSchool(ready, holden)).filter(c => c.routine).map(c => c.name), ["Brody", "Daphne"], "and only they bounce");

// Home: his chores don't nag (Kids → Chores keeps them); "Chores after the bus · N waiting" counts the others.
assert.deepEqual(choresForHome(chores, holden).map(c => c.id), ["c2", "c3"]);
assert.equal(choresWaitUntil(forSchool, true, at("07:00")), "08:30", "the others still wait for their bus");

// Pop-ups and Home's pill: Holden's morning routine doesn't pop up or show; Brody's and Daphne's do.
const progress = [
  { name: "Morning", kidName: "Holden Pettersen", startsAt: "06:45", endsAt: "08:00", finished: false, done: 0, total: 4 },
  { name: "Morning", kidName: "Brody", startsAt: "06:45", endsAt: "08:00", finished: false, done: 1, total: 4 },
  { name: "Bedtime", kidName: "Holden Pettersen", startsAt: "19:30", endsAt: "20:30", finished: false, done: 0, total: 3 },
  null, { kidName: 4 },
];
const popups = routinePopups(summaryRoutinesForSchool(progress, holden), at("06:50"), today);
assert.equal(popups.length, 1);
assert.match(popups[0].detail, /^Brody · until/);
assert.equal(routinePill(summaryRoutinesForSchool(progress, holden), at("06:50"), today)?.text, "Morning · Brody");
assert.equal(routinePopups(summaryRoutinesForSchool(progress, holden), at("19:31"), today).length, 1, "his bedtime routine still pops up");
assert.deepEqual(summaryRoutinesForSchool("nope", holden), []);

// --- Everyone who goes to school is home ---------------------------------------------------------------------------
const all = homeToday({ kids, homeToday: ["3", "4", "5"], routines });
assert.equal(all.everyone, true);
const none = departuresForSchool(departures, all);
assert.deepEqual(none.map(d => d.id), ["5"], "the named ones and the unnamed morning bus stop; an unnamed afternoon one stays");
assert.equal(schoolMorningWindow({ config, schoolDay: true, departures: none }), null, "no School morning view");
assert.equal(activeDeparture(none, at("08:25")), null, "no takeover");
assert.equal(choresWaitUntil(none, true, at("07:00")), null, "chores don't wait for a bus nobody takes");
assert.deepEqual(morningKids(kidsForSchool(kids, all), routinesForSchool(routines, all)), [], "no columns");
assert.equal(allMorningRoutinesDone(routinesForSchool(routines, all)), false, "no celebration with no one to celebrate");

// "School kids" are those with a morning routine or a recess time: a toddler with neither doesn't keep the bus going.
const withToddler = [...kids, { id: "6", name: "Baby", color: null }];
const schoolKidsHome = homeToday({ kids: withToddler, homeToday: ["3", "4", "5"], routines });
assert.equal(schoolKidsHome.everyone, true);
const recessOnly = homeToday({ kids: withToddler, homeToday: ["3", "4"], routines: [routine("Holden Pettersen", "06:45")], recessNames: ["Brody"] });
assert.equal(recessOnly.everyone, true, "Brody counts by his recess time");
assert.equal(homeToday({ kids: withToddler, homeToday: ["3"], routines: [], recessNames: [] }).everyone, false, "no routines or recess: every kid counts");

// Two kids who share a first name: the screen can't tell them apart, so the one at home changes nothing.
const twins = [{ id: "3", name: "Sam A", color: null }, { id: "4", name: "Sam B", color: null }];
assert.equal(homeToday({ kids: twins, homeToday: ["3"] }), NOBODY_HOME);
assert.deepEqual([...homeToday({ kids: twins, homeToday: ["3", "4"] }).names], ["sam"]);

// --- Only on a school day (PM, 2026-12-22) -------------------------------------------------------------------
// A weekend, a school day off or Calendar's one-tap "No school today": nobody is home from school, so a kid
// marked home keeps their chores on Home like everyone (the server then sends no ids at all; homeTodayCounts).
for (const schoolDay of [false]) {
  const off = homeToday({ kids, homeToday: ["3"], routines, schoolDay });
  assert.equal(off, NOBODY_HOME, "not a school day: no effect");
  assert.deepEqual(choresForHome(chores, off).map(c => c.id), ["c1", "c2", "c3"], "Holden's chores stay on Home");
  assert.equal(departuresForSchool(departures, off), departures);
}
assert.equal(homeToday({ kids, homeToday: ["3"], routines, schoolDay: true }).names.has("holden"), true, "a school day: as above");
assert.equal(homeToday({ kids, homeToday: ["3"], routines }).names.has("holden"), true, "an older caller without schoolDay: as before");
// isSchoolDay is what Kiosk.tsx passes: a weekend or a calendar's "No school" day isn't one.
assert.equal(isSchoolDay("2026-12-26", [], null), false, "Saturday");
assert.equal(isSchoolDay("2026-12-23", [{ title: "No school", start: "2026-12-23", end: "2026-12-24", allDay: true }], null), false);
assert.equal(isSchoolDay(today, [], null), true);

// --- The Today tile when everyone who goes to school is home --------------------------------------------------
{
  const input = {
    now: at("07:30"), today, tomorrow: "2026-12-23", morning: null, isSchoolDay: () => true,
    weather: { highF: 34, lowF: 20, forecast: [{ date: "2026-12-23", highF: 30, lowF: 18 }] }, events: [], dinner: null,
    tomorrowInfo: { morningDeparture: "07:55", pickup: null },
  };
  const usual = timeTile(input);
  assert.equal(usual.lines[0].text, "School day");
  const allHome = timeTile({ ...input, everyoneHome: true });
  assert.equal(allHome.title, "Today");
  assert.ok(!allHome.lines.some(line => /School day/.test(line.text)), "never \"School day\"");
  assert.deepEqual(allHome.lines[0], { key: "school", icon: "noschool", text: "Everyone's home today", rank: 0 });
  assert.equal(timeTile({ ...input, everyoneHome: true, isSchoolDay: () => false }).lines[0].text, "No school", "a day off is still just that");
  // Home today is today only: tomorrow's tile is the usual one.
  assert.equal(timeTile({ ...input, now: at("16:00"), everyoneHome: true }).lines[0].text, "School day · bus 7:55");
}

// --- Wiring: Kiosk.tsx hands the filtered lists to the morning view, Home, the bus and the celebration --------------
const page = readFileSync(new URL("../src/pages/Kiosk.tsx", import.meta.url), "utf8");
assert.match(page, /homeToday: readySummary\.homeToday[^}]*schoolDay: schoolToday/);
assert.match(page, /everyoneHome=\{home\.everyone\}/);
assert.match(page, /readySummary && !home\.everyone \? schoolMorningWindow\(\{[\s\S]*?departures: schoolDepartures \?\? \[\]/);
assert.match(page, /activeDeparture\(schoolDepartures \?\? \[\], now\)/);
assert.match(page, /routinePopups\(summaryRoutinesForSchool\(withStartedAt\(readySummary\.routines, routines\.routines\), home\)/);
assert.match(page, /departures: schoolDepartures, routines: withStartedAt\(state\.summary\.routines, routines\.routines\) \};/);
assert.match(page, /<HomeTab [^\n]*summary=\{homeSummary\}/);
assert.match(page, /<SchoolMorningView [^>]*home=\{home\}[^>]*routines=\{schoolRoutines\}/s);
assert.match(page, /<ReadyCelebration [^>]*allDone=\{allMorningRoutinesDone\(schoolRoutines\.routines\)\}/);
// Home's Today never says "All done" while a kid at home still has chores today.
assert.match(page, /choresSetAside=\{choresSetAside\}/);
const todayCard = readFileSync(new URL("../src/components/kiosk/KioskHomeToday.tsx", import.meta.url), "utf8");
assert.match(todayCard, /setAside \? null : <span[^>]*>All done/);
// Kids → Chores and Routines keep everything.
assert.match(page, /<KidsTab[\s\S]*?summary=\{summary\}[\s\S]*?routines=\{routines\}/);

console.log("kiosk home today: ok");
