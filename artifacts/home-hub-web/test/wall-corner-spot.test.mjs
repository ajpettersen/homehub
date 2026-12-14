// Where the wall app's Update button may sit (src/lib/wallCornerSpot.ts).
import assert from "node:assert/strict";
const { CORNER_DEFAULT, cornerMessage, pickCorner } = await import("../src/lib/wallCornerSpot.ts");

const W = 1472, H = 920;
const box = (left, top, right, bottom) => ({ left, top, right, bottom });

// Nothing in the way (other tabs: the clock header is on the left): the default top-right spot.
assert.deepEqual(pickCorner(W, H, [box(28, 12, 400, 90)]), CORNER_DEFAULT);

// Home with the news ticker across the top (16,4 → 1456,52) and "Coming up" with "+4 work" on the right:
// below the ticker and left of "+4 work", never on either.
const ticker = box(16, 4, 1456, 52);
const work = box(1316, 77, 1443, 125);
const home = pickCorner(W, H, [ticker, work]);
assert.ok(home.top >= 52 + 8, `below the ticker: ${JSON.stringify(home)}`);
assert.ok(W - home.right <= 1316 - 8 || home.top >= 125 + 8, `clear of +4 work: ${JSON.stringify(home)}`);

// A weather alert instead (taller), with "+1 more · +4 work".
const alert = box(16, 4, 1456, 80);
const more = box(1246, 105, 1443, 153);
const withAlert = pickCorner(W, H, [alert, more]);
assert.ok(withAlert.top >= 88, JSON.stringify(withAlert));
assert.ok(W - withAlert.right <= 1238 || withAlert.top >= 161, JSON.stringify(withAlert));

// The bus countdown's Close button at the top-right: beside it, still at the top.
const close = box(1323, 20, 1452, 76);
const takeover = pickCorner(W, H, [close]);
assert.equal(takeover.top, CORNER_DEFAULT.top);
assert.ok(W - takeover.right <= 1323 - 8, JSON.stringify(takeover));

// The bus countdown is one big "tap anywhere" button under its Close: that's the background, not in the way.
const anywhere = box(0, 0, W, H);
assert.deepEqual(pickCorner(W, H, [anywhere, close]), takeover, "a full-screen tap target doesn't push it down");

// The "Kiosk mode" label centered at the top on other tabs isn't in the way of the right side.
assert.deepEqual(pickCorner(W, H, [box(620, 6, 850, 30)]), CORNER_DEFAULT);

// Never into the 64 px corner held for the status screen, never past the limits.
for (const spot of [home, withAlert, takeover]) {
  assert.ok(spot.right >= 72);
  assert.ok(spot.top <= 400 && spot.right <= 480);
}

// Everything full: the default, rather than somewhere odd.
const tiles = [];
for (let y = 0; y < H; y += 40) for (let x = 0; x < W; x += 40) tiles.push(box(x, y, x + 36, y + 36));
assert.deepEqual(pickCorner(W, H, tiles), CORNER_DEFAULT);

// Portrait 800×1280 with the ticker.
const portrait = pickCorner(800, 1280, [box(16, 4, 784, 52)]);
assert.ok(portrait.top >= 60 && portrait.right >= 72, JSON.stringify(portrait));

assert.equal(cornerMessage({ top: 60.4, right: 168 }), "corner:60,168");
console.log("wall corner spot tests passed");
