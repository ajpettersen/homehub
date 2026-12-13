// The wall screen's bus countdown and "Leave by" timing (src/components/kiosk/departureTimes.ts)
// and Home's now-strip lines for them (src/lib/kioskNowDepartures.ts).
import assert from "node:assert/strict";
const { activeDeparture, announcementDue, announcementText, countdownClock, departureText, nextLeaveBy } = await import("../src/components/kiosk/departureTimes.ts");
const { departuresNowSource } = await import("../src/lib/kioskNowDepartures.ts");

const at = (hhmm, seconds = 0) => { const d = new Date(2026, 11, 14); const [h, m] = hhmm.split(":").map(Number); d.setHours(h, m, seconds, 0); return d; };
const bus = { id: "1", name: "Bus", time: "07:10", windowMinutes: 10, announce: true };

// The window: from 10 minutes before until 3 after.
assert.equal(activeDeparture([bus], at("06:59", 59)), null, "before the window");
assert.equal(departureText(activeDeparture([bus], at("07:00"))), "Bus in 10 min", "the window opens");
assert.equal(activeDeparture([bus], at("07:04")).state, "later");
assert.equal(activeDeparture([bus], at("07:05", 1)).state, "soon", "amber in the last 5 minutes");
assert.equal(departureText(activeDeparture([bus], at("07:09", 30))), "Bus in 1 min", "rounds up");
assert.equal(departureText(activeDeparture([bus], at("07:10"))), "Bus now!");
assert.equal(departureText(activeDeparture([bus], at("07:12", 50))), "Bus now!", "stays a few minutes");
assert.equal(activeDeparture([bus], at("07:13")), null, "then closes itself");
const carpool = { ...bus, id: "2", name: "Carpool", time: "07:12" };
assert.equal(activeDeparture([carpool, bus], at("07:05")).departure.name, "Bus", "the earliest of two wins");
assert.equal(activeDeparture([carpool, bus], at("07:13")).departure.name, "Carpool", "then the next");
assert.notEqual(activeDeparture([bus], at("07:05")).key, activeDeparture([{ ...bus, time: "07:20" }], at("07:15")).key, "a new time is a new countdown");

// Minutes:seconds.
assert.equal(countdownClock(9 * 60_000 + 58_200), "9:59", "seconds round up");
assert.equal(countdownClock(500), "0:01");
assert.equal(countdownClock(-5000), "0:00");

// Spoken once when it opens and at 5 minutes; never when opened late, never when off.
assert.equal(announcementDue(activeDeparture([bus], at("07:00", 10))), "open");
assert.equal(announcementDue(activeDeparture([bus], at("07:01", 5))), null, "a screen that opens late says nothing");
assert.equal(announcementDue(activeDeparture([bus], at("07:05", 20))), "five");
assert.equal(announcementDue(activeDeparture([{ ...bus, announce: false }], at("07:00", 10))), null, "announcing off");
assert.equal(announcementDue(activeDeparture([{ ...bus, windowMinutes: 5 }], at("07:05", 20))), "open", "a 5-minute window says it once");
assert.equal(announcementText("open", bus), "Bus in 10 minutes. Time to get ready.");

// Leave by.
const hockey = { id: "h", title: "Hockey", start: at("16:15").toISOString(), allDay: false, travelMinutes: 35 };
assert.equal(nextLeaveBy([hockey], at("14:30")), null, "more than an hour before leaving");
assert.equal(nextLeaveBy([hockey], at("15:00")).minutesLeft, 40, "leave at 3:40");
assert.equal(nextLeaveBy([{ ...hockey, travelMinutes: null }], at("15:00")), null, "no travel time, no guess");
assert.equal(nextLeaveBy([{ ...hockey, allDay: true }], at("15:00")), null, "all-day events don't count");

// Home's strip lines.
const lines = (summary, now) => departuresNowSource({ summary: { today: "2026-12-14", ...summary }, now, openTab: () => {} });
assert.deepEqual(lines({}, at("07:00")), [], "nothing in the summary, no lines");
const [busLine] = lines({ departures: [bus] }, at("07:06"));
assert.equal(busLine.priority, 100); assert.equal(busLine.text, "Bus in 4 min"); assert.ok(busLine.tone, "amber"); assert.equal(typeof busLine.onTap, "function");
assert.equal(lines({ calendar: { events: [hockey] } }, at("15:00"))[0].priority, 50, "leave by, later");
assert.equal(lines({ calendar: { events: [hockey] } }, at("15:30"))[0].priority, 100, "leave by within 15 minutes");
assert.equal(lines({ calendar: { events: [hockey] } }, at("15:00"))[0].text, "Leave by 3:40 for Hockey");
const countdowns = [{ id: "a", name: "Holden's birthday", date: "2026-12-19", daysLeft: 5, emoji: "🎂", source: "countdown" }, { id: "b", name: "Disney", date: "2027-01-06", daysLeft: 23, emoji: null, source: "countdown" }];
const [countLine] = lines({ countdowns }, at("12:00"));
assert.equal(countLine.priority, 10); assert.equal(countLine.text, "🎂 Holden's birthday in 5 days"); assert.equal(countLine.detail, "Disney 23 days");
assert.equal(lines({ countdowns: [{ ...countdowns[1], daysLeft: 1 }] }, at("12:00"))[0].text, "Disney tomorrow");
console.log("kiosk departure tests passed");
