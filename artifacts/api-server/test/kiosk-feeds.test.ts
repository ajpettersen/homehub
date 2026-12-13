import assert from "node:assert/strict";
import { isPublicAddress, normalizeCalendarUrl, parseCalendarEvents } from "../src/lib/kioskFeeds";
import { tooFrequent } from "../src/lib/icalRepeats";
import { roundCoordinate, validLocation } from "../src/lib/kioskFeedSettings";

// Links a parent might paste.
assert.equal(normalizeCalendarUrl("webcal://calendar.google.com/calendar/ical/x/private-abc/basic.ics"),
  "https://calendar.google.com/calendar/ical/x/private-abc/basic.ics");
assert.equal(normalizeCalendarUrl(" https://www.teamsideline.com/sites/x/calendar.ics "), "https://www.teamsideline.com/sites/x/calendar.ics");
assert.ok(normalizeCalendarUrl("webcals://p12-caldav.icloud.com/published/2/abc"));

// Nothing that could point HomeHub at itself or a private network.
for (const bad of [
  "http://calendar.google.com/x.ics",
  "https://localhost/x.ics",
  "https://127.0.0.1/x.ics",
  "https://[::1]/x.ics",
  "https://10.0.0.5/x.ics",
  "https://postgres.railway.internal/x",
  "https://printer.local/x",
  "https://intranet/x",
  "https://user:pass@calendar.google.com/x",
  "https://calendar.google.com:8443/x",
  "file:///etc/passwd",
  "not a link",
  42,
]) assert.equal(normalizeCalendarUrl(bad), null, String(bad));

assert.equal(isPublicAddress("8.8.8.8"), true);
assert.equal(isPublicAddress("::ffff:808:808"), true);
assert.equal(isPublicAddress("2607:f8b0:4009:80b::200e"), true);
for (const address of ["10.1.2.3", "172.20.0.1", "192.168.1.1", "127.0.0.1", "169.254.169.254", "100.64.0.1", "0.0.0.0", "::1", "fd12::1", "fe80::1", "::ffff:10.0.0.1", "::ffff:a00:1", "::ffff:7f00:1", "::10.0.0.1", "64:ff9b:1::a00:1", "2002:a00:1::1", "2001:0:4136:e378::1", "fec0::1", "not-an-ip"]) {
  assert.equal(isPublicAddress(address), false, address);
}

assert.equal(roundCoordinate(44.97776), 44.98);
assert.equal(roundCoordinate(-93.26501), -93.27);
assert.equal(validLocation(44.98, -93.27), true);
assert.equal(validLocation(91, 0), false);
assert.equal(validLocation("44", -93), false);


// A crafted feed: events that repeat many times a day are skipped before
// they're expanded (node-ical builds every instance before any cap).
{
  const hours = Array.from({ length: 24 }, (_, i) => i).join(",");
  const minutes = Array.from({ length: 60 }, (_, i) => i).join(",");
  const event = (uid: string, rule: string, summary = "Flood") =>
    `BEGIN:VEVENT\r\nUID:${uid}@example.test\r\nSUMMARY:${summary}\r\nDTSTART:20261214T000000Z\r\nDTEND:20261214T000100Z\r\nRRULE:${rule}\r\nEND:VEVENT\r\n`;
  const feed = "BEGIN:VCALENDAR\r\nVERSION:2.0\r\n"
    + event("minutes", `FREQ=DAILY;BYHOUR=${hours};BYMINUTE=${minutes}`)
    + event("seconds", `FREQ=DAILY;BYHOUR=${hours};BYMINUTE=${minutes};BYSECOND=${minutes}`)
    + event("hourly", "FREQ=HOURLY")
    + event("minutely", "FREQ=MINUTELY")
    + event("weekly", "FREQ=WEEKLY;COUNT=3", "Swim lessons")
    + event("twice", "FREQ=DAILY;COUNT=2;BYHOUR=7", "Walk the dog")
    + "END:VCALENDAR\r\n";
  const started = Date.now();
  const events = parseCalendarEvents("Test", "https://calendar.example.test/x.ics", feed, new Date("2026-12-06T00:00:00Z"), new Date("2026-12-28T00:00:00Z"));
  assert(Date.now() - started < 1_000, "refused without expanding");
  assert.deepEqual(events.map(item => item.title), ["Swim lessons", "Swim lessons", "Swim lessons", "Walk the dog", "Walk the dog"], "ordinary repeats still come through");
  assert(tooFrequent({ rrule: { options: { freq: "HOURLY" } } } as never), "node-ical's word form");
  assert(tooFrequent({ rrule: { options: { freq: 5 } } } as never), "rrule.js's number form");
  assert(tooFrequent({ rrule: { options: { freq: 3, byhour: [7, 8] } } } as never), "lowercase keys");
  assert(!tooFrequent({ rrule: { options: { freq: "DAILY", byHour: [7] } } } as never), "one time a day is fine");
  assert(!tooFrequent({} as never));

  // An all-day repeat with a huge EXDATE list (node-ical checks each instance against all of them).
  const exdates = Array.from({ length: 5_000 }, (_, i) => `EXDATE;VALUE=DATE:${new Date(Date.UTC(2000, 0, 1) + i * 86_400_000).toISOString().slice(0, 10).replace(/-/g, "")}`).join("\r\n");
  const slow = "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VEVENT\r\nUID:exdates@example.test\r\nSUMMARY:Flood\r\nDTSTART;VALUE=DATE:19990101\r\nDTEND;VALUE=DATE:19990102\r\nRRULE:FREQ=DAILY\r\n"
    + exdates + "\r\nEND:VEVENT\r\n" + event("weekly", "FREQ=WEEKLY;COUNT=1", "Swim lessons") + "END:VCALENDAR\r\n";
  assert.deepEqual(parseCalendarEvents("Test", "https://calendar.example.test/x.ics", slow, new Date("2026-12-06T00:00:00Z"), new Date("2026-12-28T00:00:00Z")).map(item => item.title),
    ["Swim lessons"], "an event with thousands of excluded dates is skipped");
}

console.log("kiosk feeds tests passed");
