// The wall screen's picture frame settings (src/lib/kioskFrame.ts).
import assert from "node:assert/strict";
import { FRAME_DEFAULT_MINUTES, FRAME_IDLE_CHOICES, frameForScreen, frameFromRow, parseIdleMinutes } from "../src/lib/kioskFrame";

// Only the listed choices; 0 is off.
for (const choice of FRAME_IDLE_CHOICES) assert.equal(parseIdleMinutes(choice), choice);
for (const bad of [-1, 3, 0.5, 61, 1000, "5", null, undefined, NaN, {}]) assert.equal(parseIdleMinutes(bad), null, String(bad));
assert.ok((FRAME_IDLE_CHOICES as readonly number[]).includes(FRAME_DEFAULT_MINUTES) && FRAME_DEFAULT_MINUTES > 0);

// No row (or before migration 0091): off, no photo.
assert.deepEqual(frameFromRow(null), { idleMinutes: 0, photoVersion: null });
const at = new Date("2026-12-13T10:00:00Z");
assert.deepEqual(frameFromRow({ idleMinutes: 5, photoUpdatedAt: at, hasPhoto: true }), { idleMinutes: 5, photoVersion: String(at.getTime()) });
// A number the screen doesn't offer reads as off rather than an odd timing.
assert.equal(frameFromRow({ idleMinutes: 7, photoUpdatedAt: at, hasPhoto: true }).idleMinutes, 0);
// A removed photo has no version even if the old time lingered.
assert.equal(frameFromRow({ idleMinutes: 5, photoUpdatedAt: at, hasPhoto: false }).photoVersion, null);

// The screen gets the frame only when it's on and has a photo.
assert.equal(frameForScreen({ idleMinutes: 0, photoVersion: "1" }), null);
assert.equal(frameForScreen({ idleMinutes: 10, photoVersion: null }), null);
assert.deepEqual(frameForScreen({ idleMinutes: 10, photoVersion: "1" }), { idleMinutes: 10, photoVersion: "1" });

console.log("kiosk-frame: ok");
