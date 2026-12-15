// Swallowing the ghost tap after pairing (src/lib/kioskGhostTap.ts).
import assert from "node:assert/strict";
import { swallowGhostTaps } from "../src/lib/kioskGhostTap.ts";

const listeners = new Map();
const doc = {
  addEventListener: (type, fn, capture) => { assert.equal(capture, true); listeners.set(type, fn); },
  removeEventListener: (type) => { listeners.delete(type); },
};
let clock = 1000;
const stop = swallowGhostTaps(doc, 700, () => clock);
let stopped = 0;
const event = { preventDefault: () => { stopped += 1; }, stopPropagation: () => {} };
listeners.get("click")(event);
assert.equal(stopped, 1, "a click right after is swallowed");
clock = 1800;
listeners.get("click")(event);
assert.equal(stopped, 1, "a click after the moment passes through");
assert.equal(listeners.size, 0, "and the listeners are gone");
swallowGhostTaps(doc, 700, () => clock)();
assert.equal(listeners.size, 0, "stopping early removes them");
stop();
console.log("kiosk ghost tap tests passed");
