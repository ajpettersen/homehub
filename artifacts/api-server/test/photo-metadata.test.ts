// Stripping photo metadata (src/lib/photoMetadata.ts): EXIF and friends go, the picture stays.
import assert from "node:assert/strict";
import { stripPhotoMetadata } from "../src/lib/photoMetadata";

const GPS = Buffer.from("Exif\0\0GPS 44.97N 93.26W secret location");
const has = (buffer: Buffer | null, needle: string) => !!buffer && buffer.includes(Buffer.from(needle));

// ── JPEG ──
function segment(marker: number, payload: Buffer): Buffer {
  const head = Buffer.alloc(4);
  head[0] = 0xff; head[1] = marker; head.writeUInt16BE(payload.length + 2, 2);
  return Buffer.concat([head, payload]);
}
const scan = Buffer.concat([segment(0xda, Buffer.from([1, 2, 3])), Buffer.from([9, 9, 0xff, 0x00, 9]), Buffer.from([0xff, 0xd9])]);
const jpeg = Buffer.concat([
  Buffer.from([0xff, 0xd8]),
  segment(0xe0, Buffer.from("JFIF\0keep")),
  segment(0xe1, GPS),
  segment(0xe1, Buffer.from("http://ns.adobe.com/xap/1.0/ xmp secret location")),
  segment(0xe2, Buffer.from("ICC_PROFILE\0keep-colour")),
  segment(0xed, Buffer.from("Photoshop 3.0 iptc secret location")),
  segment(0xfe, Buffer.from("comment secret location")),
  segment(0xdb, Buffer.from("quant-table")),
  scan,
]);
const cleanJpeg = stripPhotoMetadata("image/jpeg", jpeg);
assert.ok(cleanJpeg);
assert.ok(!has(cleanJpeg, "secret location"), "JPEG metadata gone");
assert.ok(has(cleanJpeg, "JFIF") && has(cleanJpeg, "keep-colour") && has(cleanJpeg, "quant-table"), "JPEG keeps JFIF, colour profile, tables");
assert.ok(cleanJpeg.subarray(-scan.length).equals(scan), "JPEG image data untouched");
assert.equal(cleanJpeg[0], 0xff); assert.equal(cleanJpeg[1], 0xd8);
// Nothing to strip: unchanged.
const plainJpeg = () => Buffer.concat([Buffer.from([0xff, 0xd8]), segment(0xdb, Buffer.from("q")), scan]);
assert.ok(stripPhotoMetadata("image/jpeg", plainJpeg())!.equals(plainJpeg()));
// A second image after the main one's end (motion photos, multi-picture JPEGs) goes, with its EXIF.
const second = Buffer.concat([Buffer.from([0xff, 0xd8]), segment(0xe1, Buffer.from("Exif\0\0second secret location")), scan]);
const twoImages = stripPhotoMetadata("image/jpeg", Buffer.concat([plainJpeg(), second, Buffer.from("motion-video")]));
assert.ok(twoImages && !has(twoImages, "secret location") && !has(twoImages, "motion-video"), "trailing image dropped");
assert.ok(twoImages.equals(plainJpeg()), "main image kept whole");
// Progressive: several scans with tables (and stray metadata) between them.
const scan1 = Buffer.concat([segment(0xda, Buffer.from([1])), Buffer.from([5, 0xff, 0x00, 0xff, 0xd3, 6])]);
const progressive = Buffer.concat([Buffer.from([0xff, 0xd8]), segment(0xdb, Buffer.from("q")), scan1, segment(0xc4, Buffer.from("dht-2")), segment(0xe1, GPS), scan]);
const cleanProgressive = stripPhotoMetadata("image/jpeg", progressive);
assert.ok(cleanProgressive && !has(cleanProgressive, "secret location") && has(cleanProgressive, "dht-2"), "progressive: tables kept, EXIF between scans gone");
assert.ok(cleanProgressive.subarray(-scan.length).equals(scan));
// Broken files are refused, not passed through.
assert.equal(stripPhotoMetadata("image/jpeg", Buffer.concat([Buffer.from([0xff, 0xd8]), segment(0xda, Buffer.from([1])), Buffer.from([1, 2, 3])])), null, "scan with no end");
assert.equal(stripPhotoMetadata("image/jpeg", Buffer.from([0xff, 0xd8, 0xff, 0xe1, 0xff, 0xff])), null);
assert.equal(stripPhotoMetadata("image/jpeg", Buffer.from("not a jpeg")), null);
assert.equal(stripPhotoMetadata("image/jpeg", Buffer.from([0xff, 0xd8, 0x12])), null);

// ── PNG ──
function chunk(type: string, data: Buffer): Buffer {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.length, 0); head.write(type, 4, "latin1");
  return Buffer.concat([head, data, Buffer.alloc(4)]);
}
const png = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  chunk("IHDR", Buffer.alloc(13, 1)),
  chunk("eXIf", GPS),
  chunk("tEXt", Buffer.from("Comment\0secret location")),
  chunk("iTXt", Buffer.from("XML:com.adobe.xmp\0secret location")),
  chunk("iCCP", Buffer.from("keep-colour")),
  chunk("xxXx", Buffer.from("custom secret location")),
  chunk("IDAT", Buffer.from("pixels")),
  chunk("IEND", Buffer.alloc(0)),
]);
const cleanPng = stripPhotoMetadata("image/png", png);
assert.ok(cleanPng && !has(cleanPng, "secret location"), "PNG metadata gone");
assert.ok(has(cleanPng, "IHDR") && has(cleanPng, "keep-colour") && has(cleanPng, "pixels") && has(cleanPng, "IEND"));
assert.equal(stripPhotoMetadata("image/png", png.subarray(0, 40)), null, "truncated PNG refused");

// ── WebP ──
function riff(type: string, data: Buffer): Buffer {
  const head = Buffer.alloc(8);
  head.write(type, 0, "latin1"); head.writeUInt32LE(data.length, 4);
  return Buffer.concat([head, data, data.length % 2 ? Buffer.alloc(1) : Buffer.alloc(0)]);
}
const vp8x = Buffer.alloc(10); vp8x[0] = 0x08 | 0x04 | 0x20; // EXIF, XMP and ICC flags
const webpBody = Buffer.concat([riff("VP8X", vp8x), riff("ICCP", Buffer.from("keep-colour")), riff("VP8 ", Buffer.from("pixels!")), riff("EXIF", GPS), riff("XMP ", Buffer.from("xmp secret location")), riff("xmp ", Buffer.from("odd-case secret location"))]);
const webpHead = Buffer.alloc(12); webpHead.write("RIFF", 0, "latin1"); webpHead.writeUInt32LE(4 + webpBody.length, 4); webpHead.write("WEBP", 8, "latin1");
const cleanWebp = stripPhotoMetadata("image/webp", Buffer.concat([webpHead, webpBody]));
assert.ok(cleanWebp && !has(cleanWebp, "secret location"), "WebP metadata gone");
assert.ok(has(cleanWebp, "keep-colour") && has(cleanWebp, "pixels!"));
assert.equal(cleanWebp.readUInt32LE(4), cleanWebp.length - 8, "RIFF size fixed");
assert.equal(cleanWebp[20] & 0x0c, 0, "EXIF/XMP flags cleared");
assert.equal(cleanWebp[20] & 0x20, 0x20, "ICC flag kept");

// Anything else: refused.
assert.equal(stripPhotoMetadata("image/gif", png), null);

console.log("photo-metadata: ok");
