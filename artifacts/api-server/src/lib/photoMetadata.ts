// Strips a photo's metadata (EXIF, XMP, IPTC, text chunks, trailing data) without
// re-encoding it. A phone photo's EXIF carries the GPS location it was taken
// at; the browser already re-draws photos before upload (which drops it), and
// this makes sure of it on the server too, whatever sent the photo.
// Colour profiles and the image data itself are kept.

/** The photo without metadata, or null if it isn't a well-formed JPEG, PNG or WebP. */
export function stripPhotoMetadata(mimeType: string, bytes: Buffer, options: { strict?: boolean } = {}): Buffer | null {
  try {
    if (mimeType === "image/jpeg") return stripJpeg(bytes, options.strict === true);
    if (mimeType === "image/png") return stripPng(bytes);
    if (mimeType === "image/webp") return stripWebp(bytes);
  } catch {
    return null;
  }
  return null;
}

// JPEG: APP1 (EXIF, XMP), APP13 (IPTC/Photoshop) and comments go; APP2 (the ICC colour profile) stays.
const JPEG_DROP = new Set([0xe1, 0xed, 0xfe]);
const ICC = Buffer.from("ICC_PROFILE\0", "latin1");
/**
 * Strict (for a photo that is passed on to someone else): of the application
 * segments only JFIF (APP0), the colour profile (APP2 "ICC_PROFILE") and
 * Adobe's colour transform (APP14) stay. Everything else an app may have
 * written goes, such as Content Credentials (APP11), which can hold where a
 * photo was taken.
 */
function strictDrop(marker: number, segment: Buffer): boolean {
  if (marker === 0xfe) return true;
  if (marker < 0xe0 || marker > 0xef) return false;
  if (marker === 0xe0 || marker === 0xee) return false;
  return !(marker === 0xe2 && segment.subarray(4, 4 + ICC.length).equals(ICC));
}

/**
 * Walks the segments, and through each scan's image data, to the main
 * image's end marker. Anything after it (a phone's motion-photo video, a
 * second embedded JPEG with its own EXIF) is dropped too.
 */
function stripJpeg(bytes: Buffer, strict = false): Buffer | null {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
  const parts: Buffer[] = [bytes.subarray(0, 2)];
  let at = 2;
  while (at < bytes.length) {
    if (bytes[at] !== 0xff) return null;
    // Fill bytes between segments.
    while (bytes[at + 1] === 0xff) at += 1;
    const marker = bytes[at + 1];
    if (marker === undefined) return null;
    // Markers with no length.
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) { parts.push(bytes.subarray(at, at + 2)); at += 2; continue; }
    if (marker === 0xd9) { parts.push(bytes.subarray(at, at + 2)); return Buffer.concat(parts); }
    if (at + 4 > bytes.length) return null;
    const length = bytes.readUInt16BE(at + 2);
    if (length < 2 || at + 2 + length > bytes.length) return null;
    const end = at + 2 + length;
    if (marker === 0xda) {
      // Start of scan: its image data follows, up to the next marker that isn't
      // a stuffed byte (FF 00) or a restart (FF D0–D7). A progressive JPEG has several scans.
      let data = end;
      while (data + 1 < bytes.length && !(bytes[data] === 0xff && bytes[data + 1] !== 0x00 && !(bytes[data + 1] >= 0xd0 && bytes[data + 1] <= 0xd7))) data += 1;
      if (data + 1 >= bytes.length) return null;
      parts.push(bytes.subarray(at, data));
      at = data;
      continue;
    }
    if (!(strict ? strictDrop(marker, bytes.subarray(at, end)) : JPEG_DROP.has(marker))) parts.push(bytes.subarray(at, end));
    at = end;
  }
  return null;
}

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
// Only the image and its colour: anything else (eXIf, text, XMP in iTXt, custom chunks) goes.
const PNG_KEEP = new Set(["IHDR", "PLTE", "IDAT", "IEND", "tRNS", "cHRM", "gAMA", "iCCP", "sRGB", "sBIT", "pHYs", "cICP"]);

function stripPng(bytes: Buffer): Buffer | null {
  if (bytes.length < 8 || !bytes.subarray(0, 8).equals(PNG_SIGNATURE)) return null;
  const parts: Buffer[] = [bytes.subarray(0, 8)];
  let at = 8;
  while (at + 12 <= bytes.length) {
    const length = bytes.readUInt32BE(at);
    const type = bytes.toString("latin1", at + 4, at + 8);
    const end = at + 12 + length;
    if (end > bytes.length) return null;
    if (PNG_KEEP.has(type)) parts.push(bytes.subarray(at, end));
    at = end;
    if (type === "IEND") return Buffer.concat(parts);
  }
  return null;
}

// Only the image, its alpha, animation and colour profile: EXIF, XMP and anything unknown go.
const WEBP_KEEP = new Set(["VP8 ", "VP8L", "VP8X", "ALPH", "ANIM", "ANMF", "ICCP"]);

function stripWebp(bytes: Buffer): Buffer | null {
  if (bytes.length < 12 || bytes.toString("latin1", 0, 4) !== "RIFF" || bytes.toString("latin1", 8, 12) !== "WEBP") return null;
  const riffEnd = Math.min(bytes.length, 8 + bytes.readUInt32LE(4));
  const chunks: Buffer[] = [];
  let at = 12;
  while (at + 8 <= riffEnd) {
    const type = bytes.toString("latin1", at, at + 4);
    const size = bytes.readUInt32LE(at + 4);
    const end = at + 8 + size + (size % 2);
    if (at + 8 + size > riffEnd) return null;
    if (WEBP_KEEP.has(type)) {
      const chunk = Buffer.from(bytes.subarray(at, Math.min(end, riffEnd)));
      // The extended header's flags say which metadata follows: clear EXIF (0x08) and XMP (0x04).
      if (type === "VP8X" && size >= 1) chunk[8] &= ~0x0c;
      chunks.push(chunk);
    }
    at = end;
  }
  if (chunks.length === 0) return null;
  const body = Buffer.concat(chunks);
  const header = Buffer.alloc(12);
  header.write("RIFF", 0, "latin1");
  header.writeUInt32LE(4 + body.length, 4);
  header.write("WEBP", 8, "latin1");
  return Buffer.concat([header, body]);
}
