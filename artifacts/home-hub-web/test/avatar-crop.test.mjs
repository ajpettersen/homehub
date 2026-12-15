// Photo avatars' crop rules (src/lib/avatarCrop.ts): a crop is a square that
// stays inside the photo, fits the face with room for hair, nudges and zooms
// without leaving the photo, and the same face found in two tiles is one face.
import assert from "node:assert/strict";
// Node 24 runs the TypeScript file as is (it only has erasable types).
const {
  AVATAR_SIDE, CROP_PER_FACE, MAX_FACES, MIN_CROP, PHOTO_MAX_SIDE,
  assignFace, clampCrop, cropAtPoint, cropForFace, mergeFaces, nudgeCrop, overlap, shrunkSize, tilesFor, zoomCrop,
} = await import("../src/lib/avatarCrop.ts");

const W = 2000, H = 1500;
const inside = (crop, w = W, h = H) => {
  assert.ok(crop.x >= 0 && crop.y >= 0, `crop starts inside: ${JSON.stringify(crop)}`);
  assert.ok(crop.x + crop.size <= w && crop.y + crop.size <= h, `crop ends inside: ${JSON.stringify(crop)}`);
  assert.ok(Number.isInteger(crop.x) && Number.isInteger(crop.y) && Number.isInteger(crop.size), "whole pixels");
};

// --- The avatar and the photo ---------------------------------------------------------
assert.ok(AVATAR_SIDE >= 64 && AVATAR_SIDE <= 512, "the server takes 64–512 px");
assert.deepEqual(shrunkSize(4032, 3024), { width: PHOTO_MAX_SIDE, height: 1536 });
assert.deepEqual(shrunkSize(3024, 4032), { width: 1536, height: PHOTO_MAX_SIDE });
assert.deepEqual(shrunkSize(800, 600), { width: 800, height: 600 }, "never enlarged");
assert.deepEqual(shrunkSize(0, 600), { width: 0, height: 0 });
assert.deepEqual(shrunkSize(NaN, 600), { width: 0, height: 0 });

// --- A face's crop: square, around the face with room to spare, inside the photo -------------
{
  const face = { x: 900, y: 600, width: 100, height: 120 };
  const crop = cropForFace(face, W, H);
  inside(crop);
  assert.equal(crop.size, Math.round(120 * CROP_PER_FACE));
  assert.ok(crop.x < face.x && crop.x + crop.size > face.x + face.width, "the whole face across");
  assert.ok(crop.y < face.y && crop.y + crop.size > face.y + face.height, "the whole face down");
  assert.ok(face.y - crop.y > crop.y + crop.size - (face.y + face.height), "more room above (hair) than below");
}
// A face at the photo's edge: the crop slides in rather than leaving the photo.
for (const face of [
  { x: 0, y: 0, width: 80, height: 80 }, { x: W - 60, y: H - 70, width: 60, height: 70 },
  { x: -20, y: 400, width: 90, height: 90 }, { x: 1000, y: H - 10, width: 90, height: 90 },
]) inside(cropForFace(face, W, H));
// A face bigger than the photo allows (a close-up selfie): the crop is the photo's shorter side.
{
  const crop = cropForFace({ x: 100, y: 50, width: 500, height: 600 }, 800, 700);
  inside(crop, 800, 700);
  assert.equal(crop.size, 700);
}
// Tiny faces still make a usable crop.
assert.equal(cropForFace({ x: 500, y: 500, width: 10, height: 10 }, W, H).size, MIN_CROP);
// A photo smaller than the minimum crop still gets a crop inside it.
inside(cropForFace({ x: 5, y: 5, width: 10, height: 10 }, 30, 40), 30, 40);

// --- A face the detector missed: where the parent tapped -------------------------------------
{
  const crop = cropAtPoint(1000, 700, W, H);
  inside(crop);
  assert.ok(Math.abs(crop.x + crop.size / 2 - 1000) <= 1 && Math.abs(crop.y + crop.size / 2 - 700) <= 1, "centred on the tap");
  inside(cropAtPoint(0, 0, W, H));
  inside(cropAtPoint(W, H, W, H));
}

// --- Nudging and zooming never leave the photo -------------------------------------------------
{
  let crop = cropForFace({ x: 900, y: 600, width: 100, height: 120 }, W, H);
  const start = crop;
  crop = nudgeCrop(crop, 0.1, 0, W, H);
  assert.equal(crop.x, start.x + Math.round(0.1 * start.size));
  assert.equal(crop.size, start.size, "nudging keeps the size");
  for (let i = 0; i < 200; i += 1) crop = nudgeCrop(crop, -0.1, -0.1, W, H);
  assert.deepEqual([crop.x, crop.y], [0, 0], "stops at the corner");
  for (let i = 0; i < 200; i += 1) crop = nudgeCrop(crop, 0.1, 0.1, W, H);
  inside(crop);
  assert.deepEqual([crop.x + crop.size, crop.y + crop.size], [W, H], "and at the other");
  const closer = zoomCrop(start, 0.8, W, H);
  assert.ok(closer.size < start.size);
  assert.ok(Math.abs((closer.x + closer.size / 2) - (start.x + start.size / 2)) <= 1, "zooms about the centre");
  let far = start;
  for (let i = 0; i < 50; i += 1) far = zoomCrop(far, 1.25, W, H);
  inside(far);
  assert.equal(far.size, H, "out as far as the photo goes");
  let near = start;
  for (let i = 0; i < 50; i += 1) near = zoomCrop(near, 0.8, W, H);
  assert.equal(near.size, MIN_CROP, "in no closer than the minimum");
  inside(zoomCrop(start, 0, W, H));
  inside(zoomCrop(start, -1, W, H));
  inside(clampCrop({ x: -500, y: 9000, size: 99999 }, W, H));
}

// --- Faces from the whole photo and from tiles ---------------------------------------------------
assert.equal(overlap({ x: 0, y: 0, width: 10, height: 10 }, { x: 0, y: 0, width: 10, height: 10 }), 1);
assert.equal(overlap({ x: 0, y: 0, width: 10, height: 10 }, { x: 20, y: 0, width: 10, height: 10 }), 0);
{
  const faces = mergeFaces([
    { x: 100, y: 100, width: 80, height: 80, score: 0.9 },
    { x: 104, y: 98, width: 78, height: 82, score: 0.95 },  // the same face, from a tile
    { x: 110, y: 110, width: 50, height: 50, score: 0.7 },  // the same face, smaller, at another zoom
    { x: 600, y: 120, width: 70, height: 70, score: 0.8 },
    { x: 300, y: 130, width: 75, height: 75, score: 0.85 },
    { x: 900, y: 100, width: 70, height: 70, score: 0.3 },  // not sure enough
    { x: 1200, y: 100, width: 8, height: 8, score: 0.99 },  // too small to be an avatar
  ]);
  assert.equal(faces.length, 3);
  assert.deepEqual(faces.map(face => face.x), [104, 300, 600], "left to right, the best box of each face");
}
{
  // A big group: the biggest MAX_FACES faces, still left to right.
  const many = Array.from({ length: 30 }, (_, i) => ({ x: i * 100, y: 0, width: 30 + i, height: 30 + i, score: 0.9 }));
  const kept = mergeFaces(many);
  assert.equal(kept.length, MAX_FACES);
  assert.ok(kept.every(face => face.width >= 30 + 30 - MAX_FACES));
  assert.deepEqual(kept.map(face => face.x), [...kept.map(face => face.x)].sort((a, b) => a - b));
}
assert.deepEqual(mergeFaces([]), []);

// Tiles cover the whole photo, overlap, and stay inside it.
for (const [w, h] of [[2048, 1536], [1536, 2048], [900, 600], [2048, 400]]) {
  const tiles = tilesFor(w, h);
  assert.ok(tiles.length === (Math.max(w, h) >= 1200 ? 13 : 4), `${w}×${h}: ${tiles.length} tiles`);
  for (const tile of tiles) {
    assert.ok(tile.x >= 0 && tile.y >= 0 && tile.x + tile.width <= w + 1 && tile.y + tile.height <= h + 1, JSON.stringify(tile));
    assert.ok(tile.width > w / 4 && tile.height > h / 4, "big enough to keep faces whole");
  }
  const corner = (x, y) => tiles.some(tile => x >= tile.x && x <= tile.x + tile.width && y >= tile.y && y <= tile.y + tile.height);
  for (const [x, y] of [[0, 0], [w - 1, 0], [0, h - 1], [w - 1, h - 1], [w / 2, h / 2]]) assert.ok(corner(x, y), `${w}×${h} covers ${x},${y}`);
}

// --- Who's who: one face per person -------------------------------------------------------------
assert.deepEqual(assignFace([null, null, null], 1, "3"), [null, "3", null]);
assert.deepEqual(assignFace(["3", null, "4"], 1, "3"), [null, "3", "4"], "picking someone again moves them");
assert.deepEqual(assignFace(["3", "5", "4"], 1, null), ["3", null, "4"], "skip clears only that face");
console.log("avatar crop: ok");
