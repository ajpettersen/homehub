// The wall screen's pop-ups and Home's small pills (src/lib/kioskPopups.ts):
// a thermostat alert, a routine starting, "leave by", rain on the way.
import assert from "node:assert/strict";
import {
  isQuietHour, leavePill, leavePopups, openRoutineGroups, rainArriving, rainPopups,
  routinePill, routinePopups, thermostatPill, thermostatPopups,
} from "../src/lib/kioskPopups.ts";

const today = "2026-12-14";
const at = (hhmm) => { const d = new Date(2026, 11, 14); const [h, m] = hhmm.split(":").map(Number); d.setHours(h, m, 0, 0); return d; };

// Quiet hours: no chimes from 10 pm to 6 am.
assert.equal(isQuietHour(at("21:59")), false);
assert.equal(isQuietHour(at("22:00")), true);
assert.equal(isQuietHour(at("05:59")), true);
assert.equal(isQuietHour(at("06:00")), false);

// Thermostats: one pop-up per alert (cold first), the sign-in notice last; the pill shows the worst one.
const cold = { name: "Living room", place: "Cabin", kind: "low", temperature: 48, unit: "F" };
const offline = { name: "Upstairs", place: "Home", kind: "offline", temperature: null, unit: "F" };
assert.deepEqual(thermostatPopups(null), []);
assert.deepEqual(thermostatPopups({ alerts: [] }), []);
const thermo = thermostatPopups({ alerts: [offline, cold], needsParent: true });
assert.deepEqual(thermo.map(item => item.key), ["thermostat:Cabin:Living room:low", "thermostat:Home:Upstairs:offline", "thermostat:sign-in"]);
assert.equal(thermo[0].title, "Cabin · Living room is down to 48°");
assert.equal(thermo[0].speak, "Heads up: the cabin living room is down to 48 degrees.");
assert.equal(thermo[2].speak, undefined, "the sign-in notice only chimes");
const pill = thermostatPill({ alerts: [offline, cold], needsParent: true });
assert.equal(pill.text, "48° +2");
assert.equal(pill.popupKey, "thermostat:Cabin:Living room:low", "the pill waits while its pop-up is up");
assert.equal(thermostatPill({ alerts: [], needsParent: true }).text, "Sign in");
assert.equal(thermostatPill({ alerts: [] }), null);

// Routines: open now only, grouped by name; the pop-up only in the first 15 minutes of the window.
const routine = (kidName, name, startsAt, endsAt, finished = false) => ({ id: `${kidName}${name}`, name, kidName, startsAt, endsAt, finished, done: finished ? 4 : 1, total: 4 });
const routines = [
  routine("Ava", "Morning", "07:30", "08:30"), routine("Ben", "Morning", "07:30", "08:30", true),
  routine("Ava", "Bedtime", "19:30", "20:30"),
];
assert.deepEqual(openRoutineGroups(routines, at("07:29")), [], "not open yet");
assert.deepEqual(openRoutineGroups(routines, at("08:00")).map(group => group.name), ["Morning"], "tonight's bedtime isn't open at 8 am");
const [popup] = routinePopups(routines, at("07:31"), today);
assert.equal(popup.title, "Time for the morning routine");
assert.equal(popup.detail, "Ava · Ben · until 8:30");
assert.equal(popup.key, "routine:Morning:07:30:2026-12-14");
assert.deepEqual(routinePopups(routines, at("07:46"), today), [], "a screen opened mid-routine doesn't pop it up");
assert.equal(routinePill(routines, at("08:10"), today).text, "Morning · 1 left");
assert.equal(routinePill(routines.map(r => ({ ...r, finished: true })), at("08:10"), today), null, "everyone finished: no pill");
assert.equal(routinePill(routines, at("12:00"), today), null);

// Leave by: a pill from an hour before, a pop-up from 15 minutes before.
const hockey = { id: "h", title: "Hockey", start: at("16:15").toISOString(), allDay: false, travelMinutes: 35 };
assert.equal(leavePill([hockey], at("14:30")), null, "more than an hour before leaving");
assert.equal(leavePill([hockey], at("15:00")).text, "Leave 3:40 · Hockey");
assert.deepEqual(leavePopups([hockey], at("15:00")), [], "no pop-up 40 minutes ahead");
const [leave] = leavePopups([hockey], at("15:30"));
assert.equal(leave.title, "Leave by 3:40 for Hockey");
assert.equal(leave.detail, "in 10 min");
assert.equal(leavePill([hockey], at("15:30")).popupKey, leave.key);

// Rain: only while the server says rain is near, from the first wet hour ahead, never when it's already falling.
const hourly = (wetFrom) => Array.from({ length: 24 }, (_, h) => ({ time: `${today}T${String(h).padStart(2, "0")}:00`, code: h >= wetFrom ? 61 : 2 }));
assert.equal(rainArriving({ radar: false, hourly: hourly(15) }, at("14:30")), null, "no radar flag, no pop-up");
assert.equal(rainArriving({ radar: true, hourly: hourly(14) }, at("14:30")), null, "already raining");
assert.equal(rainArriving({ radar: true, hourly: hourly(15) }, at("14:30")).minutes, 30);
assert.equal(rainPopups({ radar: true, hourly: hourly(15) }, at("14:30"))[0].title, "Rain in about 30 min");
assert.equal(rainPopups({ radar: true, hourly: hourly(15) }, at("14:05"))[0].title, "Rain around 3 PM", "nearly an hour off: the hour");
assert.equal(rainPopups({ radar: true, hourly: hourly(17) }, at("14:30"))[0].title, "Rain around 5 PM");
assert.deepEqual(rainPopups({ radar: true, hourly: hourly(20) }, at("14:30")), [], "more than 3 hours off");
const snow = hourly(15).map(hour => ({ ...hour, code: hour.code === 61 ? 73 : hour.code }));
assert.equal(rainPopups({ radar: true, hourly: snow }, at("14:40"))[0].title, "Snow in about 20 min");
console.log("kiosk popup tests passed");
