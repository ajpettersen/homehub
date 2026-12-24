import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DOORBELL_POPUP_MS, doorbellForScreen } from "../src/lib/kioskDoorbell";
import { deviceKey, peekRecentRings, recentRings, resetRingWatch } from "../src/lib/parentAlertsRing";

// The wall screen's doorbell pop-up: memory of the parents' watch only.
const now = Date.UTC(2026, 11, 15, 18);
const front = { key: "frontKey123", name: "Front Door", spokenName: "front door", kind: "doorbell", ringDeviceId: "111" };
const side = { key: "sideKey4567", name: "Side Door", spokenName: null, kind: "doorbell", ringDeviceId: "222" };
const ringAt = (id: string, agoMs: number) => ({ deviceKey: deviceKey(id), name: `Ring's own name ${id}`, at: now - agoMs });

assert.equal(doorbellForScreen([], [front], now), null);
const allowed = doorbellForScreen([ringAt("111", 30_000)], [front, side], now)!;
assert.equal(allowed.cameraKey, "frontKey123", "an allowed doorbell can be opened");
assert.equal(allowed.name, "front door", "the family's name for it");
assert.equal(allowed.at, new Date(now - 30_000).toISOString());
assert.match(allowed.id, /^[A-Za-z0-9_-]{16}$/);
assert.ok(!JSON.stringify(allowed).includes("111") && !JSON.stringify(allowed).includes(deviceKey("111")), "no Ring id or watch key");

// A doorbell not allowed on the wall screen (the cabin's) never pops up, even when it rang last.
assert.equal(doorbellForScreen([ringAt("333", 10_000)], [front], now), null, "a doorbell not on the wall screen: nothing at all");
assert.equal(doorbellForScreen([ringAt("111", 60_000), ringAt("333", 10_000)], [front], now)!.cameraKey, "frontKey123", "the allowed one, not a newer other one");

// A camera (not a doorbell) with the same id never matches; old rings are gone; newest wins.
assert.equal(doorbellForScreen([ringAt("111", 10_000)], [{ ...front, kind: "camera" }], now), null);
assert.equal(doorbellForScreen([ringAt("111", DOORBELL_POPUP_MS + 1)], [front], now), null);
assert.equal(doorbellForScreen([ringAt("111", 90_000), ringAt("222", 5_000)], [front, side], now)!.cameraKey, "sideKey4567");
// Same ring, same id (so it chimes once); another ring, another id.
assert.equal(doorbellForScreen([ringAt("111", 30_000)], [front], now)!.id, allowed.id);
assert.notEqual(doorbellForScreen([ringAt("111", 31_000)], [front], now)!.id, allowed.id);

// peekRecentRings reads the watch's memory and never Ring.
resetRingWatch();
assert.deepEqual(peekRecentRings(7, now), [], "no watch running: nothing");
let reads = 0;
await recentRings(7, {
  store: {} as never,
  listDoorbells: async () => { reads += 1; return [{ id: "111", name: "Front Door", kind: "doorbell" }] as never; },
  readDings: async () => { reads += 1; return [new Date(now - 20_000).toISOString()]; },
}, now);
const before = reads;
const peeked = peekRecentRings(7, now + 1_000);
assert.equal(reads, before, "peeking makes no Ring call");
assert.equal(peeked.length, 1);
peeked[0].at = 0;
assert.equal(peekRecentRings(7, now + 1_000)[0].at, now - 20_000, "a copy");
assert.deepEqual(peekRecentRings(8, now), [], "only its own household");

// The route never calls Ring or the watch's reading function: it answers from the memory of recent
// rings and motion (lib/kioskDoorWait.ts, which test:ring-push and test:ring-live-view pin down).
const route = readFileSync(new URL("../src/routes/kioskRing.ts", import.meta.url), "utf8");
const doorbellRoute = route.slice(route.indexOf('"/kiosk/ring/doorbell"'), route.indexOf('router.post("/kiosk/ring/view"'));
assert.ok(doorbellRoute.includes("answerDoor("));
assert.ok(!/recentRings\(|peekRecentRings|fetchRing|ringTokenStore|ringPush/.test(doorbellRoute), "no Ring reads from the doorbell route");
// The tag a screen sends back is a short word, never passed on as anything else.
assert.ok(/typeof req\.query\.v === "string" && \/\^\[\\w-\]\{1,16\}\$\/\.test\(req\.query\.v\) \? req\.query\.v : null/.test(doorbellRoute));

console.log("kiosk-doorbell tests passed");
