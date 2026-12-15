// Photo avatars' upload rules (src/lib/memberAvatars.ts): only a small square
// WebP or JPEG crop, its metadata (EXIF, location) stripped, and a limit on
// how often a household changes them. No database.
// Run: pnpm --filter @workspace/api-server run test:member-avatars
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  AVATAR_LIMITS, avatarHeaders, imageSize, memberIdParam, parseAvatarUpload, resetAvatarLimits, takeAvatarChange,
} from "../src/lib/memberAvatars";

const GPS = Buffer.from("Exif\0\0GPS 44.97N 93.26W secret location");
const has = (buffer: Buffer, needle: string) => buffer.includes(Buffer.from(needle));
const dataUrl = (mime: string, bytes: Buffer) => `data:${mime};base64,${bytes.toString("base64")}`;

// ── A JPEG with a frame header of the given size ──
function segment(marker: number, payload: Buffer): Buffer {
  const head = Buffer.alloc(4);
  head[0] = 0xff; head[1] = marker; head.writeUInt16BE(payload.length + 2, 2);
  return Buffer.concat([head, payload]);
}
function sof(width: number, height: number, marker = 0xc0): Buffer {
  const payload = Buffer.alloc(15);
  payload[0] = 8; payload.writeUInt16BE(height, 1); payload.writeUInt16BE(width, 3); payload[5] = 3;
  return segment(marker, payload);
}
const scan = Buffer.concat([segment(0xda, Buffer.from([1, 2, 3])), Buffer.from([9, 9, 0xff, 0x00, 9]), Buffer.from([0xff, 0xd9])]);
function jpeg(width: number, height: number, { exif = false, marker = 0xc0, padding = 0 } = {}): Buffer {
  return Buffer.concat([
    Buffer.from([0xff, 0xd8]),
    segment(0xe0, Buffer.from("JFIF\0")),
    ...(exif ? [segment(0xe1, GPS), segment(0xfe, Buffer.from("comment secret location"))] : []),
    segment(0xdb, Buffer.from("quant-table")),
    segment(0xc4, Buffer.from("dht")),
    sof(width, height, marker),
    ...(padding > 0 ? [segment(0xe3, Buffer.alloc(Math.min(padding, 65000)))] : []),
    scan,
  ]);
}

// ── WebP: lossy (VP8), lossless (VP8L), extended (VP8X) ──
function chunk(type: string, data: Buffer): Buffer {
  const head = Buffer.alloc(8);
  head.write(type, 0, "latin1"); head.writeUInt32LE(data.length, 4);
  return Buffer.concat([head, data, data.length % 2 ? Buffer.alloc(1) : Buffer.alloc(0)]);
}
function riff(...chunks: Buffer[]): Buffer {
  const body = Buffer.concat(chunks);
  const header = Buffer.alloc(12);
  header.write("RIFF", 0, "latin1"); header.writeUInt32LE(4 + body.length, 4); header.write("WEBP", 8, "latin1");
  return Buffer.concat([header, body]);
}
function vp8(width: number, height: number): Buffer {
  const data = Buffer.alloc(20);
  data[3] = 0x9d; data[4] = 0x01; data[5] = 0x2a; data.writeUInt16LE(width, 6); data.writeUInt16LE(height, 8);
  return chunk("VP8 ", data);
}
function vp8l(width: number, height: number): Buffer {
  const data = Buffer.alloc(10);
  data[0] = 0x2f; data.writeUInt32LE(((width - 1) & 0x3fff) | (((height - 1) & 0x3fff) << 14), 1);
  return chunk("VP8L", data);
}
function vp8x(width: number, height: number, flags = 0): Buffer {
  const data = Buffer.alloc(10);
  data[0] = flags; data.writeUIntLE(width - 1, 4, 3); data.writeUIntLE(height - 1, 7, 3);
  return chunk("VP8X", data);
}

// --- Reading sizes ----------------------------------------------------------------
assert.deepEqual(imageSize("image/jpeg", jpeg(256, 256)), { width: 256, height: 256 });
assert.deepEqual(imageSize("image/jpeg", jpeg(300, 200, { marker: 0xc2 })), { width: 300, height: 200 }, "progressive frame header");
assert.deepEqual(imageSize("image/webp", riff(vp8(256, 256))), { width: 256, height: 256 });
assert.deepEqual(imageSize("image/webp", riff(vp8l(256, 128))), { width: 256, height: 128 });
assert.deepEqual(imageSize("image/webp", riff(vp8x(200, 200), vp8(200, 200))), { width: 200, height: 200 });
assert.equal(imageSize("image/webp", riff(vp8x(200, 200))), null, "extended header with no picture");
assert.equal(imageSize("image/webp", riff(vp8x(200, 200, 0x02), chunk("ANIM", Buffer.alloc(6)), vp8(200, 200))), null, "animated");
assert.equal(imageSize("image/jpeg", Buffer.from("not a jpeg")), null);
assert.equal(imageSize("image/png", Buffer.alloc(40)), null, "PNG isn't an avatar type");

// --- What's accepted ----------------------------------------------------------------
for (const [mime, bytes] of [
  ["image/jpeg", jpeg(256, 256)], ["image/webp", riff(vp8(256, 256))], ["image/webp", riff(vp8l(64, 64))],
  ["image/jpeg", jpeg(512, 512)], ["image/webp", riff(vp8x(256, 256), vp8(256, 256))],
] as const) {
  const result = parseAvatarUpload(dataUrl(mime, bytes));
  assert.ok(result.ok, `${mime} ${imageSize(mime, bytes)?.width}`);
  assert.equal(result.mimeType, mime);
}

// --- Location and other metadata never get saved --------------------------------------
const withExif = parseAvatarUpload(dataUrl("image/jpeg", jpeg(256, 256, { exif: true })));
assert.ok(withExif.ok);
assert.ok(!has(withExif.bytes, "secret location"), "JPEG EXIF and comments stripped");
assert.ok(has(withExif.bytes, "quant-table"), "the picture stays");
const webpExif = parseAvatarUpload(dataUrl("image/webp", riff(vp8x(256, 256, 0x08), vp8(256, 256), chunk("EXIF", GPS), chunk("XMP ", Buffer.from("xmp secret location")))));
assert.ok(webpExif.ok);
assert.ok(!has(webpExif.bytes, "secret location"), "WebP EXIF and XMP stripped");
assert.equal(webpExif.bytes[20] & 0x0c, 0, "the extended header no longer says EXIF/XMP follow");

// --- What's refused -------------------------------------------------------------------
const refused = (image: unknown, status: 400 | 413 = 400) => {
  const result = parseAvatarUpload(image);
  assert.equal(result.ok, false, `accepted ${String(image).slice(0, 60)}`);
  if (!result.ok) assert.equal(result.status, status);
};
refused(undefined); refused(null); refused(42); refused(""); refused({ image: "x" });
refused(dataUrl("image/jpeg", jpeg(256, 200)), 400);                      // not square
refused(dataUrl("image/jpeg", jpeg(48, 48)));                              // too small
refused(dataUrl("image/jpeg", jpeg(1024, 1024)));                          // too big a picture: a whole photo, not a crop
refused(dataUrl("image/webp", riff(vp8(2000, 2000))));
refused(dataUrl("image/png", Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(40)])));
refused(dataUrl("image/gif", Buffer.from("GIF89a")));
refused(dataUrl("image/svg+xml", Buffer.from("<svg onload=alert(1)>")));
refused(dataUrl("image/jpeg", riff(vp8(256, 256))));                       // says JPEG, is WebP
refused(dataUrl("image/webp", jpeg(256, 256)));                            // says WebP, is JPEG
refused(`data:image/jpeg;base64,${jpeg(256, 256).toString("base64")}\n`); // trailing junk
refused(`https://example.com/face.jpg`);
refused(`data:image/jpeg;base64,${"A".repeat(Math.ceil(AVATAR_LIMITS.maxBytes * 4 / 3) + 100)}`, 413);
// Just over the byte cap, but a well-formed small square: still too large.
const big = jpeg(256, 256, { padding: 65000 });
const bigger = Buffer.concat([big.subarray(0, 2), ...Array.from({ length: 4 }, () => segment(0xe3, Buffer.alloc(60000))), big.subarray(2)]);
assert.ok(bigger.length > AVATAR_LIMITS.maxBytes);
refused(dataUrl("image/jpeg", bigger), 413);
// A JPEG whose scan never ends isn't passed through.
refused(dataUrl("image/jpeg", Buffer.concat([Buffer.from([0xff, 0xd8]), sof(256, 256), segment(0xda, Buffer.from([1])), Buffer.from([1, 2, 3])])));

// --- Member ids in URLs -----------------------------------------------------------------
assert.equal(memberIdParam("12"), 12);
for (const bad of ["0", "-1", "1.5", "01", "1e3", "abc", "", "99999999999", "2147483648", undefined, 12]) assert.equal(memberIdParam(bad), null, String(bad));

// --- Caching: private always; cached for good only under its current version ------------
assert.match(avatarHeaders(true)["Cache-Control"], /^private, max-age=31536000, immutable$/);
assert.match(avatarHeaders(false)["Cache-Control"], /^private, no-cache$/);
assert.equal(avatarHeaders(true)["X-Content-Type-Options"], "nosniff");

// --- How often a household changes photos -----------------------------------------------
resetAvatarLimits();
const start = 1_000_000;
for (let i = 0; i < AVATAR_LIMITS.changesPerHour; i += 1) assert.ok(takeAvatarChange(1, start + i), `change ${i + 1}`);
assert.equal(takeAvatarChange(1, start + 100), false, "over the hour's limit");
assert.ok(takeAvatarChange(2, start + 100), "another household is separate");
assert.ok(takeAvatarChange(1, start + 60 * 60_000 + 1), "an hour later");

// --- Never logged, never sent anywhere ---------------------------------------------------
const here = path.dirname(fileURLToPath(import.meta.url));
for (const file of ["../src/lib/memberAvatars.ts", "../src/routes/memberAvatars.ts", "../src/routes/kioskAvatars.ts"]) {
  const source = readFileSync(path.join(here, file), "utf8");
  for (const match of source.matchAll(/req\.log\.\w+\(([^;]*)\)/g)) {
    assert.doesNotMatch(match[1], /bytes|image|body|upload|params|memberId|household/i, `${file} logs ${match[1]}`);
  }
  assert.doesNotMatch(source, /openai|moderat|fetch\(/i, `${file} calls an outside service`);
}
// The kiosk routes only show: every one is a GET behind the home screen's role check.
const kiosk = readFileSync(path.join(here, "../src/routes/kioskAvatars.ts"), "utf8");
const kioskRoutes = [...kiosk.matchAll(/router\.(\w+)\(\s*"([^"]+)",\s*(\w+)/g)];
assert.equal(kioskRoutes.length, 2);
for (const [, method, , gate] of kioskRoutes) {
  assert.equal(method, "get");
  assert.equal(gate, "requireKioskPairing");
}
console.log("member avatars: ok");
