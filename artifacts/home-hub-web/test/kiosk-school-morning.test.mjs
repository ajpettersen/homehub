// Home's school morning card (src/components/kiosk/schoolMorning.ts): lunch and
// each kid's recess weather, from an hour before the bus until it leaves.
import assert from "node:assert/strict";
import { inSchoolMorningWindow, kidsOnMenu, morningDepartureFor, recessText, rotationDayText, schoolMorning, weatherAt } from "../src/components/kiosk/schoolMorning.ts";

const today = "2026-12-14";
const at = (hhmm) => { const d = new Date(2026, 11, 14); const [h, m] = hhmm.split(":").map(Number); d.setHours(h, m, 0, 0); return d; };
const hourly = Array.from({ length: 24 }, (_, h) => ({ time: `${today}T${String(h).padStart(2, "0")}:00`, tempF: 20 + h, feelsLikeF: h === 12 ? 32 : 14 + h }));
const kids = [{ name: "Holden", color: "#2563eb" }, { name: "Brody", color: "#16a34a" }, { name: "Daphne", color: "#db2777" }];
const bus = { time: "08:40", people: [] };
const lunch = (label, entrees) => ({ label, today: { date: today, entrees } });
const base = {
  schoolDay: true, today, now: at("08:00"), kids,
  kidRecesses: [{ name: "Holden", color: null, times: ["12:15"] }, { name: "Brody", color: null, times: ["11:30", "13:30"] }],
  lunches: [lunch("Holden/Brody/Daphne", ["Beef Sambusa", "Cheez Dippin' Bitez"])],
  departures: [bus], hourly,
};

// The window: an hour before the bus until it leaves.
assert.equal(inSchoolMorningWindow("08:40", at("07:39")), false);
assert.equal(inSchoolMorningWindow("08:40", at("07:40")), true);
assert.equal(inSchoolMorningWindow("08:40", at("08:39")), true);
assert.equal(inSchoolMorningWindow("08:40", at("08:40")), false, "gone once the bus leaves");

// A kid's own departure first, then the household's (no one named), then the earliest morning one; never an afternoon one.
const own = { time: "07:50", people: [{ name: "Daphne" }] };
assert.equal(morningDepartureFor("Daphne", [bus, own]), own);
assert.equal(morningDepartureFor("Holden", [bus, own]), bus);
assert.equal(morningDepartureFor("Holden", [own]), own);
assert.equal(morningDepartureFor("Holden", [{ time: "15:10", people: [] }]), null);

// Menu labels name kids: "Holden/Brody/Daphne", "Brody & Holden", "Brody's lunch".
assert.deepEqual(kidsOnMenu("Holden/Brody/Daphne", kids).map(k => k.name), ["Holden", "Brody", "Daphne"]);
assert.deepEqual(kidsOnMenu("Brody & holden", kids).map(k => k.name), ["Holden", "Brody"]);
assert.deepEqual(kidsOnMenu("Brody's lunch", kids).map(k => k.name), ["Brody"]);
assert.deepEqual(kidsOnMenu("Clear Springs", kids), []);

// Recess reads the nearest hour.
assert.deepEqual(weatherAt(hourly, today, "11:30"), { tempF: 32, feelsLikeF: 32 });
assert.deepEqual(weatherAt(hourly, today, "11:20"), { tempF: 31, feelsLikeF: 25 });

// The owner's setup: one shared menu shown once, then a row per kid with a recess time (Daphne has none).
const card = schoolMorning(base);
assert.deepEqual(card.rows.map(r => r.kind === "lunch" ? `lunch:${r.label}` : r.name), ["lunch:null", "Holden", "Brody"]);
assert.deepEqual(card.rows[0].entrees, ["Beef Sambusa", "Cheez Dippin' Bitez"]);
assert.equal(card.rows[2].entrees, null, "a shared lunch isn't repeated on each row");
assert.equal(recessText(card.rows[1].recess), "Recess 12:15 · 32°");
assert.equal(recessText(card.rows[2].recess), "Recess 11:30 · 32° · 1:30 · 34°", "feels like only when it differs, and on the first recess");
assert.equal("wear" in card, false); // what to wear left the wall screen (2026-12-15)

// Outside the window, on a non-school day, or with no departure: no card.
assert.equal(schoolMorning({ ...base, now: at("07:30") }), null);
assert.equal(schoolMorning({ ...base, now: at("08:45") }), null);
assert.equal(schoolMorning({ ...base, schoolDay: false }), null);
assert.equal(schoolMorning({ ...base, departures: [] }), null);

// A menu with one kid's name folds into that kid's row; an unknown label keeps its own row, named.
const each = schoolMorning({ ...base, lunches: [lunch("Brody", ["Pizza"]), lunch("Clear Springs", ["Tacos"])] });
assert.deepEqual(each.rows.map(r => r.kind === "lunch" ? `lunch:${r.label}` : r.name), ["lunch:Clear Springs", "Holden", "Brody"]);
assert.deepEqual(each.rows[2].entrees, ["Pizza"]);
// Daphne with her own menu and no recess still gets a row for her lunch.
const daphne = schoolMorning({ ...base, lunches: [lunch("Daphne", ["Soup"])] });
assert.deepEqual(daphne.rows.map(r => r.kind === "lunch" ? "lunch" : r.name), ["Holden", "Brody", "Daphne"]);

// A kid whose own bus already left drops out; the others stay.
const split = schoolMorning({ ...base, now: at("08:00"), departures: [bus, { time: "07:55", people: [{ name: "Holden" }] }] });
assert.deepEqual(split.rows.map(r => r.kind === "lunch" ? "lunch" : r.name), ["lunch", "Brody"]);
// The school rotation day ("Day 3"), on this card and the School morning view.
assert.equal(rotationDayText(3), "Day 3");
assert.equal(rotationDayText(6), "Day 6");
for (const bad of [0, 7, 2.5, null, undefined, "3"]) assert.equal(rotationDayText(bad), null, String(bad));
console.log("kiosk school morning tests passed");
