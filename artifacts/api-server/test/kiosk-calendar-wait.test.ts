import assert from "node:assert/strict";
import { getKioskCalendar } from "../src/lib/kioskFeeds";

// A real public calendar (US holidays). The wall screen must not wait on a slow
// download: with a tiny wait it answers at once with the calendar "pending",
// and once the download lands the next call has the events from the cache.
const source = { label: "Holidays", url: "https://calendar.google.com/calendar/ical/en.usa%23holiday%40group.v.calendar.google.com/public/basic.ics" };

const started = Date.now();
const first = await getKioskCalendar([source], 60, 1);
assert.ok(Date.now() - started < 500, "answered without waiting for the download");
assert.deepEqual(first.pending, ["Holidays"]);
assert.deepEqual(first.errors, []);

let later = first;
for (let i = 0; i < 40 && later.pending.length; i++) {
  await new Promise(resolve => setTimeout(resolve, 500));
  later = await getKioskCalendar([source], 60, 1);
}
assert.deepEqual(later.pending, [], "the background download finished and was cached");
assert.deepEqual(later.errors, []);
console.log(`kiosk calendar wait tests passed (${later.events.length} events cached)`);
