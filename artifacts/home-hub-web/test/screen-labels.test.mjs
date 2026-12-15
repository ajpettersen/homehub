// Screens that share a name are told apart (src/lib/screenLabels.ts).
import assert from "node:assert/strict";
const { duplicateNameIds, screenLabel, seenLabel } = await import("../src/lib/screenLabels.ts");

const now = Date.parse("2026-12-15T18:00:00Z");
const ago = minutes => new Date(now - minutes * 60_000).toISOString();
const screens = [
  { id: "a", name: "Wall screen", createdAt: ago(9000), lastSeenAt: ago(2) },
  { id: "b", name: "Screen 9", createdAt: ago(5000), lastSeenAt: ago(180) },
  { id: "c", name: "screen  9", createdAt: ago(4000), lastSeenAt: null },
  { id: "d", name: "Gym", createdAt: ago(3000), lastSeenAt: ago(30) },
];
const dups = duplicateNameIds(screens);
assert.deepEqual([...dups].sort(), ["b", "c"]);
assert.equal(screenLabel(screens[0], dups, now), "Wall screen");
assert.equal(screenLabel(screens[1], dups, now), "Screen 9 (seen 3 h ago)");
assert.equal(screenLabel(screens[2], dups, now), "screen  9 (not seen yet)");
assert.equal(seenLabel(ago(2), now), "On now");
assert.equal(seenLabel(ago(30), now), "Seen 30 min ago");
assert.equal(duplicateNameIds([]).size, 0);

console.log("screen-labels: ok");
