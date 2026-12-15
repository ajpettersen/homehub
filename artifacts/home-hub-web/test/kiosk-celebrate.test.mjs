// The wall screen's star burst and "Everyone's ready!" (lib/kioskCelebrate.ts).
import assert from "node:assert/strict";
import {
  BURST_MS, READY_MS, burstPaths, burstStarCount, celebrateStars, confettiCount, noteTap, onStarBurst,
  overlayUp, seeded, shouldCelebrateReady, starsChipName,
} from "../src/lib/kioskCelebrate.ts";

const full = { reduced: false, warm: false };
// About 1.5 s; the celebration 4–5 s.
assert.ok(BURST_MS >= 1_200 && BURST_MS <= 1_800);
assert.ok(READY_MS >= 4_000 && READY_MS <= 5_000);

// A few more stars for more, never a crowd; none with reduced motion; few when warm.
assert.equal(burstStarCount(0, full), 0);
assert.equal(burstStarCount(5, full), 6);
assert.equal(burstStarCount(10, full), 7);
assert.equal(burstStarCount(1000, full), 12);
assert.equal(burstStarCount(10, { reduced: true, warm: false }), 0);
assert.ok(burstStarCount(1000, { reduced: false, warm: true }) <= 4);
assert.equal(confettiCount({ reduced: true, warm: true }), 0);
assert.ok(confettiCount({ reduced: false, warm: true }) < confettiCount(full));

// Paths: seeded (same seed, same shape), ending on the chip when there is one, rising when there isn't.
const from = { x: 300, y: 500 };
const to = { x: 900, y: 80 };
assert.deepEqual(burstPaths(6, from, to, 42), burstPaths(6, from, to, 42));
for (const path of burstPaths(6, from, to, 42)) {
  assert.deepEqual(path.end, { x: 600, y: -420 });
  assert.ok(path.delay >= 0 && path.delay <= 160);
}
for (const path of burstPaths(6, from, null, 7)) assert.ok(path.end.y <= -140);
const random = seeded(1);
for (let i = 0; i < 100; i++) { const n = random(); assert.ok(n >= 0 && n < 1); }

// Once a school morning, only when everyone's done.
const day = "2026-12-15";
assert.equal(shouldCelebrateReady({ schoolMorning: true, allDone: true, shownOn: null, today: day }), true);
assert.equal(shouldCelebrateReady({ schoolMorning: true, allDone: true, shownOn: day, today: day }), false);
assert.equal(shouldCelebrateReady({ schoolMorning: true, allDone: true, shownOn: "2026-12-14", today: day }), true);
assert.equal(shouldCelebrateReady({ schoolMorning: false, allDone: true, shownOn: null, today: day }), false);
assert.equal(shouldCelebrateReady({ schoolMorning: true, allDone: false, shownOn: null, today: day }), false);

// Overlays (ringing timer, PIN pad, camera, bus takeover) hold everything back.
assert.equal(overlayUp({ querySelector: () => null }), false);
assert.equal(overlayUp({ querySelector: selector => (selector === "[data-kiosk-overlay]" ? {} : null) }), true);
assert.equal(overlayUp(null), false);

// The bus: from the last tap, nothing for zero stars.
const heard = [];
const off = onStarBurst(request => heard.push(request));
noteTap({ x: 10, y: 20 });
celebrateStars({ kidName: "Holden Pettersen", stars: 0 });
celebrateStars({ kidName: "Holden Pettersen", stars: 10 });
celebrateStars({ kidId: "4", stars: 3, from: { x: 1, y: 2 } });
off();
celebrateStars({ kidId: "4", stars: 3 });
assert.deepEqual(heard, [
  { kidName: "Holden Pettersen", stars: 10, from: { x: 10, y: 20 } },
  { kidId: "4", stars: 3, from: { x: 1, y: 2 } },
]);
assert.equal(starsChipName("  Holden Pettersen "), "holden");
console.log("kiosk celebrate: ok");
