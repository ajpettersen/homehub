import assert from "node:assert/strict";
import { isPublicAddress, normalizeCalendarUrl } from "../src/lib/kioskFeeds";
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

console.log("kiosk feeds tests passed");
