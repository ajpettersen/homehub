// Home → For you: what counts as reading (src/lib/presence.ts) and which pushes
// reading closes (src/lib/pushClose.ts). A screen nobody is at doesn't read
// anything: a computer left on Home mustn't archive a cold cabin nobody saw.
import assert from "node:assert/strict";
const { PRESENCE_MS, someoneIsHere } = await import("../src/lib/presence.ts");
const { pushTagList } = await import("../src/lib/pushClose.ts");

const now = 1_000_000;
const here = over => someoneIsHere({ visible: true, focused: true, lastInteractionAt: now - 5_000, now, ...over });
assert.equal(here({}), true, "visible, focused, touched 5 s ago");
assert.equal(here({ visible: false }), false, "a hidden tab");
assert.equal(here({ focused: false }), false, "another window in front");
assert.equal(here({ lastInteractionAt: null }), false, "nobody has touched it since it opened");
assert.equal(here({ lastInteractionAt: now - PRESENCE_MS - 1 }), false, "untouched for over a minute");
assert.equal(here({ lastInteractionAt: now - PRESENCE_MS }), true, "a minute ago still counts");
assert.ok(PRESENCE_MS >= 45_000 && PRESENCE_MS <= 90_000, "about a minute");

// A row's push tags (space-separated: its own push and the morning's grouped one).
assert.deepEqual(pushTagList(["conn-5 conn-still", "kids-grocery", null, undefined, "", "kids-grocery"]), ["conn-5", "conn-still", "kids-grocery"]);


// --- The check: a double tap doesn't archive the row that slides under the finger ---
const { CHECK_GUARD_MS, checkTapGuard } = await import("../src/lib/homeReadRules.ts");
const accept = checkTapGuard();
assert.equal(accept(10_000), true, "first tap");
assert.equal(accept(10_000 + 120), false, "the second tap of a double tap");
assert.equal(accept(10_000 + CHECK_GUARD_MS - 1), false);
assert.equal(accept(10_000 + CHECK_GUARD_MS + 1), true, "a deliberate next tap");
assert.ok(CHECK_GUARD_MS >= 300 && CHECK_GUARD_MS <= 600, "about 400 ms");

// --- Wording: waiting on someone vs going on by itself ---
const { ongoingLabel, caughtUpLine } = await import("../src/lib/homeReadRules.ts");
for (const kind of ["request.grocery", "request.reward", "money.ask", "maintenance.kid_job", "maintenance-overdue", "home-check-due:4"]) {
  assert.equal(ongoingLabel(kind), "Still waiting", kind);
}
for (const kind of ["thermostat.low", "thermostat.high", "thermostat.offline", "tablet.hot", "connection.broken", "ring.battery-low"]) {
  assert.equal(ongoingLabel(kind), "Still happening", kind);
}
assert.equal(caughtUpLine(0), "All caught up");
assert.equal(caughtUpLine(1), "All caught up · 1 still happening");
assert.equal(caughtUpLine(3), "All caught up · 3 still happening");

console.log("home reading tests passed");
