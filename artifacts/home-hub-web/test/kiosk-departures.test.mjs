// The wall screen's "Bus in 12 min" and "Leave by" timing (src/components/kiosk/departureTimes.ts).
import assert from "node:assert/strict";
const { activeDeparture, departureText, nextLeaveBy } = await import("../src/components/kiosk/departureTimes.ts");

const at = (hhmm) => { const d = new Date(2026, 11, 14); const [h, m] = hhmm.split(":").map(Number); d.setHours(h, m, 0, 0); return d; };
const bus = { id: "1", name: "Bus", time: "07:10", windowMinutes: 30, chime: false };

assert.equal(activeDeparture([bus], at("06:39")), null, "before the window");
assert.equal(departureText(activeDeparture([bus], at("06:40"))), "Bus in 30 min", "the window opens");
assert.equal(departureText(activeDeparture([bus], at("06:58"))), "Bus in 12 min");
assert.equal(activeDeparture([bus], at("07:06")).state, "soon", "amber in the last 5 minutes");
assert.equal(activeDeparture([bus], at("06:59")).state, "later");
const nearly = new Date(at("07:09").getTime() + 30_000);
assert.equal(departureText(activeDeparture([bus], nearly)), "Bus in 1 min", "rounds up: 30 s left is still 1 min");
assert.equal(departureText(activeDeparture([bus], at("07:10"))), "Bus now");
assert.equal(departureText(activeDeparture([bus], at("07:12"))), "Bus now", "stays a few minutes");
assert.equal(activeDeparture([bus], at("07:13")), null, "then goes away");
const carpool = { id: "2", name: "Carpool", time: "07:25", windowMinutes: 30, chime: false };
assert.equal(activeDeparture([carpool, bus], at("07:00")).departure.name, "Bus", "the earliest of two wins");
assert.equal(activeDeparture([carpool, bus], at("07:14")).departure.name, "Carpool", "then the next");

const hockey = { id: "h", title: "Hockey", start: at("16:15").toISOString(), allDay: false, travelMinutes: 35 };
assert.equal(nextLeaveBy([hockey], at("14:30")), null, "more than an hour before leaving");
assert.equal(nextLeaveBy([hockey], at("15:00")).minutesLeft, 40, "leave at 3:40");
assert.equal(nextLeaveBy([hockey], at("15:40")).minutesLeft, 0, "time to leave");
assert.equal(nextLeaveBy([{ ...hockey, travelMinutes: null }], at("15:00")), null, "no travel time, no guess");
assert.equal(nextLeaveBy([{ ...hockey, allDay: true }], at("15:00")), null, "all-day events don't count");
assert.equal(nextLeaveBy([{ ...hockey, start: new Date(at("16:15").getTime() + 86_400_000).toISOString() }], at("15:00")), null, "today only");
console.log("kiosk departure tests passed");
