// The geometry of photo avatars (People → Your family → photos): where a
// face's round crop sits in the family photo, how nudging and zooming move it,
// and how faces found in overlapping tiles become one list. Pure functions,
// no browser: test/avatar-crop.test.mjs runs them in Node.
//
// Every box is in the (shrunk) photo's pixels. A crop is always a square that
// stays inside the photo, so the saved avatar never has empty edges.

export interface Box { x: number; y: number; width: number; height: number }
export interface Crop { x: number; y: number; size: number }
export interface FaceBox extends Box { score: number }

/** The saved avatar's side, in pixels. The server takes 64–512. */
export const AVATAR_SIDE = 256;
/** The family photo is shrunk to this many pixels on its longer side before anything else. */
export const PHOTO_MAX_SIDE = 2048;
/** A crop is this many times the face's size: room for hair and chin. */
export const CROP_PER_FACE = 1.9;
/** The smallest crop, in photo pixels (smaller would be a blurry avatar). */
export const MIN_CROP = 48;
/** At most this many faces are offered from one photo. */
export const MAX_FACES = 12;

/** The size to shrink a photo to: at most `max` on its longer side, never enlarged. */
export function shrunkSize(width: number, height: number, max = PHOTO_MAX_SIDE): { width: number; height: number } {
  if (!(width > 0) || !(height > 0)) return { width: 0, height: 0 };
  const scale = Math.min(1, max / Math.max(width, height));
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

/** The largest crop the photo can hold (its shorter side). */
function maxCrop(photoWidth: number, photoHeight: number): number {
  return Math.max(1, Math.floor(Math.min(photoWidth, photoHeight)));
}

/** A crop moved and sized to fit inside the photo, keeping its centre where it can. */
export function clampCrop(crop: Crop, photoWidth: number, photoHeight: number): Crop {
  const limit = maxCrop(photoWidth, photoHeight);
  const size = Math.round(Math.min(limit, Math.max(Math.min(MIN_CROP, limit), crop.size)));
  const centreX = crop.x + crop.size / 2;
  const centreY = crop.y + crop.size / 2;
  const x = Math.round(Math.min(photoWidth - size, Math.max(0, centreX - size / 2)));
  const y = Math.round(Math.min(photoHeight - size, Math.max(0, centreY - size / 2)));
  return { x, y, size };
}

/** The round crop for a face: a square around it, a little above centre so hair fits. */
export function cropForFace(face: Box, photoWidth: number, photoHeight: number): Crop {
  const side = Math.max(face.width, face.height) * CROP_PER_FACE;
  const centreX = face.x + face.width / 2;
  // Detectors box from brows to chin; the crop's centre sits a little higher.
  const centreY = face.y + face.height * 0.42;
  return clampCrop({ x: centreX - side / 2, y: centreY - side / 2, size: side }, photoWidth, photoHeight);
}

/** A crop for a face the detector missed: centred where the parent tapped, about a fifth of the photo across. */
export function cropAtPoint(x: number, y: number, photoWidth: number, photoHeight: number): Crop {
  const size = Math.max(MIN_CROP, Math.min(photoWidth, photoHeight) * 0.22);
  return clampCrop({ x: x - size / 2, y: y - size / 2, size }, photoWidth, photoHeight);
}

/** Nudged by a share of its own size (dx, dy in −1…1 steps of the crop), then kept inside. */
export function nudgeCrop(crop: Crop, dx: number, dy: number, photoWidth: number, photoHeight: number): Crop {
  return clampCrop({ x: crop.x + dx * crop.size, y: crop.y + dy * crop.size, size: crop.size }, photoWidth, photoHeight);
}

/** Zoomed about its centre: a factor over 1 shows more (a bigger crop), under 1 closer in. */
export function zoomCrop(crop: Crop, factor: number, photoWidth: number, photoHeight: number): Crop {
  if (!(factor > 0)) return clampCrop(crop, photoWidth, photoHeight);
  const size = crop.size * factor;
  const centre = crop.size / 2;
  return clampCrop({ x: crop.x + centre - size / 2, y: crop.y + centre - size / 2, size }, photoWidth, photoHeight);
}

/** How much two boxes overlap: their shared area over their combined area (0…1). */
export function overlap(a: Box, b: Box): number {
  const left = Math.max(a.x, b.x);
  const top = Math.max(a.y, b.y);
  const right = Math.min(a.x + a.width, b.x + b.width);
  const bottom = Math.min(a.y + a.height, b.y + b.height);
  const shared = Math.max(0, right - left) * Math.max(0, bottom - top);
  const union = a.width * a.height + b.width * b.height - shared;
  return union > 0 ? shared / union : 0;
}

/** Whether the smaller box sits mostly inside the bigger one (the same face found twice at two zooms). */
function mostlyInside(a: Box, b: Box): boolean {
  const [small, big] = a.width * a.height <= b.width * b.height ? [a, b] : [b, a];
  const left = Math.max(small.x, big.x);
  const top = Math.max(small.y, big.y);
  const shared = Math.max(0, Math.min(small.x + small.width, big.x + big.width) - left)
    * Math.max(0, Math.min(small.y + small.height, big.y + big.height) - top);
  return small.width * small.height > 0 && shared / (small.width * small.height) > 0.6;
}

/**
 * Faces from the whole photo and its tiles as one list: the same face found
 * more than once is kept once (its most confident box), faces too small to make
 * an avatar are dropped, and the rest are read left to right, at most MAX_FACES.
 */
export function mergeFaces(faces: FaceBox[], minScore = 0.5, minSide = 20): FaceBox[] {
  const kept: FaceBox[] = [];
  for (const face of [...faces].filter(face => face.score >= minScore && Math.min(face.width, face.height) >= minSide)
    .sort((a, b) => b.score - a.score)) {
    if (kept.some(other => overlap(face, other) > 0.3 || mostlyInside(face, other))) continue;
    kept.push(face);
  }
  return kept
    .sort((a, b) => b.width * b.height - a.width * a.height)
    .slice(0, MAX_FACES)
    .sort((a, b) => (a.x + a.width / 2) - (b.x + b.width / 2));
}

/**
 * Where to look for faces besides the whole photo: overlapping tiles, so a
 * small face in a group photo is big enough for the detector to see. A 2×2
 * grid, plus 3×3 on a big photo; each tile overlaps its neighbours by a quarter.
 */
export function tilesFor(photoWidth: number, photoHeight: number): Box[] {
  const tiles: Box[] = [];
  const grids = Math.max(photoWidth, photoHeight) >= 1200 ? [2, 3] : [2];
  for (const n of grids) {
    const width = photoWidth / (n - (n - 1) * 0.25);
    const height = photoHeight / (n - (n - 1) * 0.25);
    for (let row = 0; row < n; row += 1) {
      for (let col = 0; col < n; col += 1) {
        tiles.push({
          x: Math.round(col * width * 0.75),
          y: Math.round(row * height * 0.75),
          width: Math.round(Math.min(width, photoWidth - col * width * 0.75)),
          height: Math.round(Math.min(height, photoHeight - row * height * 0.75)),
        });
      }
    }
  }
  return tiles;
}

/** Who goes with which face: a person can be picked for one face only, so picking them again moves them. */
export function assignFace(assignments: Array<string | null>, faceIndex: number, memberId: string | null): Array<string | null> {
  return assignments.map((current, index) => {
    if (index === faceIndex) return memberId;
    return memberId !== null && current === memberId ? null : current;
  });
}
