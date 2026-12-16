// Home's time-aware tile (src/lib/kioskTimeTile.ts).
import assert from "node:assert/strict";
import { timeTile, timeTilePhase } from "../src/lib/kioskTimeTile.ts";

const today = "2026-12-15"; // a Tuesday
const tomorrow = "2026-12-16";
const at = (hhmm, day = 15) => { const d = new Date(2026, 11, day); const [h, m] = hhmm.split(":").map(Number); d.setHours(h, m, 0, 0); return d; };
const morning = { start: at("06:45"), end: at("07:45") };

// Phases.
assert.equal(timeTilePhase(at("05:59"), morning), null, "night: hidden");
assert.equal(timeTilePhase(at("06:00"), morning), "today");
assert.equal(timeTilePhase(at("06:45"), morning), "school");
assert.equal(timeTilePhase(at("07:45"), morning), "tonight", "after the bus");
assert.equal(timeTilePhase(at("14:59"), morning), "tonight");
assert.equal(timeTilePhase(at("15:00"), morning), "tomorrow");
assert.equal(timeTilePhase(at("21:59"), morning), "tomorrow");
assert.equal(timeTilePhase(at("22:00"), morning), null);
assert.equal(timeTilePhase(at("11:59"), null), "today", "no school morning: Today until noon");
assert.equal(timeTilePhase(at("12:00"), null), "tonight");

const iso = (hhmm, day = 15) => at(hhmm, day).toISOString();
const base = {
  today, tomorrow, morning,
  isSchoolDay: date => date !== "2026-12-18",
  schoolDays: [{ date: tomorrow, kind: "late", time: "10:00" }],
  weather: { highF: 34.4, lowF: 19.6, forecast: [{ date: tomorrow, highF: 28, lowF: 12 }] },
  events: [
    { title: "Dentist", start: iso("08:30"), end: null, allDay: false },
    { title: "Standup", start: iso("09:00"), end: null, allDay: false, kind: "work" },
    { title: "Hockey", start: iso("18:30"), end: null, allDay: false },
    { title: "Piano", start: iso("17:00"), end: null, allDay: false },
    { title: "Swim", start: iso("16:15", 16), end: null, allDay: false },
  ],
  dinner: "Tacos",
  tomorrowInfo: { morningDeparture: "07:40", pickup: "trash_recycling" },
  occasions: [{ id: "b", text: "Daphne turns 6 tomorrow!", daysAway: 1 }],
};

const morningTile = timeTile({ ...base, now: at("06:10") });
assert.equal(morningTile.title, "Today");
assert.deepEqual(morningTile.lines.map(line => line.text), ["School day", "High 34° · Low 20°", "8:30am Dentist"]);

assert.deepEqual(timeTile({ ...base, now: at("07:00") }), { phase: "school", title: "School morning", lines: [] });

const tonight = timeTile({ ...base, now: at("09:00") });
assert.equal(tonight.title, "Tonight");
assert.deepEqual(tonight.lines.map(line => line.text), ["Dinner · Tacos", "5:00pm Piano", "6:30pm Hockey"], "work events never");
assert.deepEqual(timeTile({ ...base, now: at("09:00"), maxLines: 2 }).lines.map(line => line.text), ["Dinner · Tacos", "5:00pm Piano"], "the later event gives way");
assert.deepEqual(timeTile({ ...base, now: at("06:10"), maxLines: 2 }).lines.map(line => line.text), ["School day", "8:30am Dentist"], "today's high and low give way before the first event");
assert.deepEqual(timeTile({ ...base, now: at("09:00"), dinner: null, events: [] }).lines.map(line => line.text), ["Nothing on tonight"]);

const evening = timeTile({ ...base, now: at("16:00") });
assert.equal(evening.title, "Tomorrow");
assert.deepEqual(evening.lines.map(line => line.text), ["Late start · 10:00 · bus 7:40", "4:15pm Swim", "Garbage & recycling night", "Daphne turns 6 tomorrow!"],
  "the occasion keeps the last line; tomorrow's high and low (the header shows tomorrow) give way first");
assert.deepEqual(timeTile({ ...base, now: at("16:00"), maxLines: 2 }).lines.map(line => line.text), ["Late start · 10:00 · bus 7:40", "Daphne turns 6 tomorrow!"]);
assert.deepEqual(timeTile({ ...base, now: at("16:00"), occasions: [], maxLines: 5 }).lines.map(line => line.text), ["Late start · 10:00 · bus 7:40", "4:15pm Swim", "High 28° · Low 12°", "Garbage & recycling night"]);
// Friday evening: Saturday has no school line.
assert.deepEqual(timeTile({ ...base, today: "2026-12-18", tomorrow: "2026-12-19", now: at("16:00", 18), events: [], occasions: [], tomorrowInfo: null, weather: null }), null);
// Occasions: today's only before 3 PM.
assert.deepEqual(timeTile({ ...base, now: at("06:10"), occasions: [{ id: "a", text: "Happy anniversary, AJ & Emily!", daysAway: 0 }] }).lines.at(-1).text, "Happy anniversary, AJ & Emily!");
assert.equal(timeTile({ ...base, now: at("06:10") }).lines.some(line => line.icon === "occasion"), false, "tomorrow's birthday waits for the Tomorrow tile");
// No school tomorrow.
assert.equal(timeTile({ ...base, now: at("16:00", 17), today: "2026-12-17", tomorrow: "2026-12-18" }).lines[0].text, "No school");

console.log("kiosk time tile tests passed");
