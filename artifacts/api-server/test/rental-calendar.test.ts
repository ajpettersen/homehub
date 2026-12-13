import assert from "node:assert/strict";
import {
  cleanChecklist, cleanShortText, parseRentalCalendar, planRentalSync, stayKind, turnoversFrom, uidHash, validTime,
  RentalCalendarFormatError, type StoredStay, type TurnoverStay,
} from "../src/lib/rentalCalendar";
import { openRentalLink, sealRentalLink, sourceHostOf } from "../src/lib/rentalTurnovers";

// A made-up Airbnb export, in Airbnb's shape: guest stays are "Reserved" with
// a reservation link and phone digits in DESCRIPTION; blocked nights are
// "Airbnb (Not available)". Every value here is fake.
function airbnb(events: string[]): string {
  return [
    "BEGIN:VCALENDAR", "PRODID;X-RICAL-TZSOURCE=TZINFO:-//Airbnb Inc//Hosting Calendar 1.0//EN",
    "CALSCALE:GREGORIAN", "VERSION:2.0", ...events, "END:VCALENDAR", "",
  ].join("\r\n");
}
function stay(uid: string, start: string, end: string, summary = "Reserved", extra: string[] = []): string {
  return [
    "BEGIN:VEVENT", "DTSTAMP:20261213T120000Z", `DTSTART;VALUE=DATE:${start}`, `DTEND;VALUE=DATE:${end}`,
    `SUMMARY:${summary}`, `UID:${uid}`,
    ...(summary === "Reserved" ? [
      "DESCRIPTION:Reservation URL: https://www.airbnb.com/hosting/reservations/details/HMFAKE1234\\nPhone Number (Last 4 Digits): 0000",
    ] : []),
    ...extra, "END:VEVENT",
  ].join("\r\n");
}

const today = "2026-12-13";
const feed = airbnb([
  stay("1418fb94e984-aaaa@airbnb.com", "20261218", "20261221"),
  stay("1418fb94e984-bbbb@airbnb.com", "20261221", "20261226"), // same-day turnover after the first
  stay("1418fb94e984-cccc@airbnb.com", "20261230", "20270102"),
  stay("1418fb94e984-dddd@airbnb.com", "20261226", "20261228", "Airbnb (Not available)"),
  stay("1418fb94e984-old@airbnb.com", "20260601", "20260605"), // long past: skipped
  stay("1418fb94e984-far@airbnb.com", "20290101", "20290105"), // too far ahead: skipped
  stay("1418fb94e984-gone@airbnb.com", "20270110", "20270112", "Reserved", ["STATUS:CANCELLED"]),
]);

const parsed = parseRentalCalendar(feed, today, "America/Chicago");
assert.deepEqual(parsed.map(s => [s.checkIn, s.checkOut, s.kind]), [
  ["2026-12-18", "2026-12-21", "reserved"],
  ["2026-12-21", "2026-12-26", "reserved"],
  ["2026-12-26", "2026-12-28", "blocked"],
  ["2026-12-30", "2027-01-02", "reserved"],
]);
// Nothing from the event but dates, kind and a hash leaves the parser.
for (const entry of parsed) {
  assert.deepEqual(Object.keys(entry).sort(), ["checkIn", "checkOut", "kind", "uidHash"]);
  assert.match(entry.uidHash, /^[0-9a-f]{32}$/);
}
const serialized = JSON.stringify(parsed);
for (const secret of ["HMFAKE1234", "0000", "airbnb.com", "Reserved", "1418fb94e984"]) assert.ok(!serialized.includes(secret), secret);
assert.equal(parsed[0].uidHash, uidHash("1418fb94e984-aaaa@airbnb.com"));

// Dates don't depend on the server's own time zone (Railway runs UTC, a Mac doesn't).
assert.deepEqual(parseRentalCalendar(feed, today, "UTC").map(s => s.checkIn), parsed.map(s => s.checkIn));

// Timed events (some property managers export times) are dated in the property's zone.
const timed = parseRentalCalendar([
  "BEGIN:VCALENDAR", "VERSION:2.0",
  "BEGIN:VEVENT", "UID:pm-1", "SUMMARY:Booked", "DTSTART:20261219T220000Z", "DTEND:20261221T170000Z", "END:VEVENT",
  "END:VCALENDAR", "",
].join("\r\n"), today, "America/Chicago");
assert.deepEqual(timed.map(s => [s.checkIn, s.checkOut, s.kind]), [["2026-12-19", "2026-12-21", "reserved"]]);
assert.deepEqual(parseRentalCalendar([
  "BEGIN:VCALENDAR", "VERSION:2.0",
  "BEGIN:VEVENT", "UID:pm-2", "SUMMARY:Booked", "DTSTART:20261220T030000Z", "DTEND:20261221T170000Z", "END:VEVENT",
  "END:VCALENDAR", "",
].join("\r\n"), today, "America/Chicago").map(s => s.checkIn), ["2026-12-19"]);

// Not a calendar at all (an Airbnb sign-in page, say).
assert.throws(() => parseRentalCalendar("<!doctype html><html>Log in</html>", today), RentalCalendarFormatError);

// Other services' words.
assert.equal(stayKind("Reserved - Jane"), "reserved"); // VRBO
assert.equal(stayKind("Blocked"), "blocked"); // VRBO
assert.equal(stayKind("CLOSED - Not available"), "blocked"); // Booking.com
assert.equal(stayKind("Airbnb (Not available)"), "blocked");
assert.equal(stayKind("Owner stay"), "blocked");
assert.equal(stayKind("Booked"), "reserved");
assert.equal(stayKind(""), "reserved");

// ── Syncing: moved, cancelled, back again, and history left alone
const stored = (id: number, uid: string, checkIn: string, checkOut: string, cancelledAt: Date | null = null): StoredStay =>
  ({ id, uidHash: uidHash(uid), kind: "reserved", checkIn, checkOut, cancelledAt });
const existing: StoredStay[] = [
  stored(1, "1418fb94e984-aaaa@airbnb.com", "2026-12-17", "2026-12-20"), // moved a day later
  stored(2, "1418fb94e984-bbbb@airbnb.com", "2026-12-21", "2026-12-26"), // unchanged
  stored(3, "1418fb94e984-zzzz@airbnb.com", "2026-12-14", "2026-12-16"), // cancelled: gone from the feed
  stored(4, "1418fb94e984-past@airbnb.com", "2026-11-01", "2026-11-05"), // ended long ago: just dropped from the export
  stored(5, "1418fb94e984-cccc@airbnb.com", "2026-12-30", "2027-01-02", new Date()), // cancelled, then rebooked
];
const plan = planRentalSync(existing, parsed, today);
assert.deepEqual(plan.insert.map(s => s.checkIn), ["2026-12-26"]); // the blocked nights are new
assert.deepEqual(plan.update, [
  { id: 1, kind: "reserved", checkIn: "2026-12-18", checkOut: "2026-12-21" },
  { id: 5, kind: "reserved", checkIn: "2026-12-30", checkOut: "2027-01-02" },
]);
assert.deepEqual(plan.cancel, [3]);
assert.equal(plan.suspiciousEmpty, false);

// A stay checking out today or yesterday that leaves the feed is a cancellation; older ones are history.
assert.deepEqual(planRentalSync([stored(6, "x", "2026-12-10", "2026-12-12")], parsed, today).cancel, [6]);
assert.deepEqual(planRentalSync([stored(7, "y", "2026-12-08", "2026-12-11")], parsed, today).cancel, []);

// An empty export never wipes out what's coming.
const empty = planRentalSync(existing, [], today);
assert.deepEqual(empty.cancel, []);
assert.equal(empty.suspiciousEmpty, true);

// ── Cleanings
const turnoverStay = (id: number, checkIn: string, checkOut: string, extra: Partial<TurnoverStay> = {}): TurnoverStay =>
  ({ id, kind: "reserved", checkIn, checkOut, cancelledAt: null, cleanedAt: null, cleanedBy: null, checklistDone: [], ...extra });
const stays: TurnoverStay[] = [
  turnoverStay(10, "2026-12-05", "2026-12-08", { cleanedAt: new Date("2026-12-08T18:00:00Z"), cleanedBy: "Maria" }), // done
  turnoverStay(11, "2026-12-09", "2026-12-12"), // not done, past: overdue
  turnoverStay(12, "2026-12-10", "2026-12-13"), // checkout today
  turnoverStay(13, "2026-12-18", "2026-12-21"),
  turnoverStay(14, "2026-12-21", "2026-12-26"), // arrives the day 13 leaves
  turnoverStay(15, "2026-12-14", "2026-12-16", { cancelledAt: new Date() }), // cancelled, not cleaned: gone
  turnoverStay(16, "2026-11-20", "2026-11-22", { cancelledAt: new Date(), cleanedAt: new Date() }), // too old to show
  turnoverStay(17, "2026-12-26", "2026-12-28", { kind: "blocked" }), // blocked: no cleaning, not an arrival
  turnoverStay(18, "2026-12-18", "2026-12-21", { cleanedAt: new Date("2026-12-21T19:00:00Z") }), // same stay on a second calendar
  turnoverStay(19, "2026-12-30", "2027-01-02", { cancelledAt: new Date("2026-12-12T00:00:00Z"), cleanedAt: new Date("2026-12-11T00:00:00Z") }), // done, then cancelled: stays done
];
const cleanings = turnoversFrom(stays, today);
assert.deepEqual(cleanings.map(c => [c.stayId, c.date, c.status, c.nextCheckIn, c.sameDay]), [
  [10, "2026-12-08", "done", "2026-12-09", false],
  [11, "2026-12-12", "overdue", "2026-12-18", false],
  [12, "2026-12-13", "today", "2026-12-18", false],
  [18, "2026-12-21", "done", "2026-12-21", true],
  [14, "2026-12-26", "upcoming", null, false],
  [19, "2027-01-02", "done", null, false],
]);
assert.equal(cleanings[0].cleanedBy, "Maria");
assert.equal(cleanings.find(c => c.stayId === 19)?.cancelled, true);
// A cancelled stay is never anyone's deadline.
assert.equal(cleanings.find(c => c.stayId === 14)?.nextCheckIn, null);

// The reservation moved: its cleaning moves with it (same stay, new dates), and the deadline follows.
const moved = turnoversFrom(stays.map(s => s.id === 14 ? { ...s, checkIn: "2026-12-23", checkOut: "2026-12-27" } : s), today);
assert.deepEqual(moved.filter(c => c.stayId === 18 || c.stayId === 14).map(c => [c.stayId, c.date, c.nextCheckIn, c.sameDay]), [
  [18, "2026-12-21", "2026-12-23", false],
  [14, "2026-12-27", null, false],
]);

// ── What parents type
assert.equal(validTime("16:00"), true);
assert.equal(validTime("4pm"), false);
assert.equal(validTime("24:00"), false);
assert.equal(cleanShortText("  Maria  &  Ana "), "Maria & Ana");
assert.equal(cleanShortText("see https://evil.example"), null);
assert.equal(cleanShortText("<b>x</b>"), "b x /b");
assert.equal(cleanShortText("a".repeat(100))?.length, 60);
assert.deepEqual(cleanChecklist(["Restock coffee", "restock coffee", "", "Swap linens", 4]), ["Restock coffee", "Swap linens"]);
assert.equal(cleanChecklist("Restock"), null);
assert.equal(cleanChecklist(Array.from({ length: 30 }, (_, i) => `Item ${i}`))?.length, 15);

// ── The link: sealed, bound to its household and property
const secret = "test-secret-that-is-long-enough-for-tests";
const sealed = sealRentalLink({ householdId: 1, propertyId: 2, url: "https://www.airbnb.com/calendar/ical/123.ics?s=abc" }, secret);
assert.ok(!sealed.includes("airbnb"));
assert.equal(openRentalLink(sealed, 1, 2, secret), "https://www.airbnb.com/calendar/ical/123.ics?s=abc");
assert.equal(openRentalLink(sealed, 1, 3, secret), null);
assert.equal(openRentalLink(sealed, 9, 2, secret), null);
assert.equal(openRentalLink(sealed, 1, 2, "another-secret-entirely-for-the-test"), null);
assert.equal(sourceHostOf("https://www.airbnb.com/calendar/ical/123.ics?s=abc"), "airbnb.com");

console.log("rental calendar tests passed");
