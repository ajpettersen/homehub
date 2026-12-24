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

console.log("home reading tests passed");
