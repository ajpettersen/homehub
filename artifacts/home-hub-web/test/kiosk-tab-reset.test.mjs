// The wall screen's tab buttons and idle timer (src/components/kiosk/kioskTabReset.ts):
// the tab you're on goes back to its top view, so no sub-view is a trap.
import assert from "node:assert/strict";
import { idleBackToHome, tapTab } from "../src/components/kiosk/kioskTabReset.ts";

// Home's button on Home (the thermostats view open): same tab, drawn again from the top.
assert.deepEqual(tapTab({ tab: "home", reset: 0 }, "home"), { tab: "home", reset: 1, sameTab: true });
assert.deepEqual(tapTab({ tab: "home", reset: 1 }, "home"), { tab: "home", reset: 2, sameTab: true });
// Another tab just opens; nothing is reset.
assert.deepEqual(tapTab({ tab: "home", reset: 2 }, "kids"), { tab: "kids", reset: 2, sameTab: false });
assert.deepEqual(tapTab({ tab: "kids", reset: 2 }, "kids"), { tab: "kids", reset: 3, sameTab: true });

const MIN = 60_000;
// Not idle yet.
assert.equal(idleBackToHome(10 * MIN, 9 * MIN, null, 2 * MIN), false);
// Idle: go back, once.
assert.equal(idleBackToHome(12 * MIN, 9 * MIN, null, 2 * MIN), true);
assert.equal(idleBackToHome(13 * MIN, 9 * MIN, 9 * MIN, 2 * MIN), false);
// A touch since starts a new quiet spell.
assert.equal(idleBackToHome(16 * MIN, 13 * MIN, 9 * MIN, 2 * MIN), true);

console.log("kiosk tab reset: ok");
