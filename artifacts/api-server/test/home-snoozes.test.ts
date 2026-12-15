// Home → "For you": which "Not today" requests are accepted (lib/homeSnoozes.ts).
import assert from "node:assert/strict";
import { MAX_SNOOZE_MS, isSnoozeKey, snoozeUntil } from "../src/lib/homeSnoozes";

// Keys: an activity item by id, or a named Home row. Nothing else.
assert.equal(isSnoozeKey("activity:42"), true);
assert.equal(isSnoozeKey("activity:9999999999"), true);
assert.equal(isSnoozeKey("maintenance-overdue"), true);
for (const bad of ["activity:0", "activity:01", "activity:", "activity:12345678901", "activity:-1", "Activity:1",
  "activity:1 ", "settings", "", null, 42, { id: 1 }, "maintenance-overdue:1"]) {
  assert.equal(isSnoozeKey(bad), false, `key ${JSON.stringify(bad)}`);
}

// Until: in the future, at most 36 hours away.
const now = new Date("2026-12-15T20:00:00.000Z");
const midnight = "2026-12-16T06:00:00.000Z"; // Minnesota's midnight
assert.equal(snoozeUntil(midnight, now)?.toISOString(), midnight);
assert.equal(snoozeUntil(new Date(now.getTime() + MAX_SNOOZE_MS).toISOString(), now)?.getTime(), now.getTime() + MAX_SNOOZE_MS);
assert.equal(snoozeUntil(new Date(now.getTime() + MAX_SNOOZE_MS + 1).toISOString(), now), null);
assert.equal(snoozeUntil(now.toISOString(), now), null);
assert.equal(snoozeUntil("2026-12-15T19:00:00.000Z", now), null);
assert.equal(snoozeUntil("tomorrow", now), null);
assert.equal(snoozeUntil(1765944000000, now), null);
assert.equal(snoozeUntil("x".repeat(41), now), null);

console.log("home snoozes: ok");
