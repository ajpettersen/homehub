import { and, eq, sql } from "drizzle-orm";
import { db, familyMembersTable, memberAvatarsTable } from "@workspace/db";
import { stripPhotoMetadata } from "./photoMetadata";

// Photo avatars for family members (People → Your family → photos, migration
// 0124). Faces are found and cropped in a parent's browser; only a small
// square crop per person comes here, never the whole photo. These are the
// kids' faces: nothing here or in the routes ever logs an image or its size
// next to a name, and no AI or outside service ever sees one.

export const AVATAR_LIMITS = {
  /** Bytes after decoding. A 256 px WebP is about 15–30 KB; 512 px JPEG well under this. */
  maxBytes: 200 * 1024,
  /** Pixels a side. The browser sends 256. */
  minSide: 64,
  maxSide: 512,
  /** Saves (new photo or removed) per household per hour, in memory. */
  changesPerHour: 60,
} as const;

export const AVATAR_TYPES = ["image/webp", "image/jpeg"] as const;
export type AvatarType = typeof AVATAR_TYPES[number];

export class AvatarsNeedMigration extends Error {
  constructor() { super("member_avatars is missing"); this.name = "AvatarsNeedMigration"; }
}

/** A missing table (migration 0124 not applied yet). */
export function isMissingTable(err: unknown): boolean {
  return (err as { code?: unknown })?.code === "42P01"
    || (err as { cause?: { code?: unknown } })?.cause?.code === "42P01";
}

/** Width and height read from the image's own header, or null if it isn't a well-formed JPEG or WebP. */
export function imageSize(mimeType: string, bytes: Buffer): { width: number; height: number } | null {
  try {
    if (mimeType === "image/jpeg") return jpegSize(bytes);
    if (mimeType === "image/webp") return webpSize(bytes);
  } catch {
    return null;
  }
  return null;
}

function jpegSize(bytes: Buffer): { width: number; height: number } | null {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
  let at = 2;
  while (at + 4 <= bytes.length) {
    if (bytes[at] !== 0xff) return null;
    while (bytes[at + 1] === 0xff) at += 1;
    const marker = bytes[at + 1];
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) { at += 2; continue; }
    if (marker === 0xd9 || marker === 0xda) return null; // the image data came before any frame header
    const length = bytes.readUInt16BE(at + 2);
    if (length < 2 || at + 2 + length > bytes.length) return null;
    // Start of frame (baseline, progressive…), not DHT (C4), JPG (C8) or DAC (CC).
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      if (length < 7) return null;
      return { height: bytes.readUInt16BE(at + 5), width: bytes.readUInt16BE(at + 7) };
    }
    at += 2 + length;
  }
  return null;
}

function webpSize(bytes: Buffer): { width: number; height: number } | null {
  if (bytes.length < 30 || bytes.toString("latin1", 0, 4) !== "RIFF" || bytes.toString("latin1", 8, 12) !== "WEBP") return null;
  const chunk = bytes.toString("latin1", 12, 16);
  if (chunk === "VP8 ") {
    // Key frame start code, then 14-bit width and height.
    if (bytes[23] !== 0x9d || bytes[24] !== 0x01 || bytes[25] !== 0x2a) return null;
    return { width: bytes.readUInt16LE(26) & 0x3fff, height: bytes.readUInt16LE(28) & 0x3fff };
  }
  if (chunk === "VP8L") {
    if (bytes[20] !== 0x2f) return null;
    const bits = bytes.readUInt32LE(21);
    return { width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1 };
  }
  if (chunk === "VP8X") {
    // Extended: a still picture only (no animation), with its image data present.
    if (bytes[20] & 0x02) return null;
    const types = new Set<string>();
    for (let at = 12; at + 8 <= bytes.length;) {
      types.add(bytes.toString("latin1", at, at + 4));
      const size = bytes.readUInt32LE(at + 4);
      at += 8 + size + (size % 2);
    }
    if (types.has("ANIM") || types.has("ANMF") || (!types.has("VP8 ") && !types.has("VP8L"))) return null;
    return { width: bytes.readUIntLE(24, 3) + 1, height: bytes.readUIntLE(27, 3) + 1 };
  }
  return null;
}

const DATA_URL = /^data:(image\/(?:webp|jpeg));base64,([A-Za-z0-9+/]+={0,2})$/;

export type AvatarUpload =
  | { ok: true; mimeType: AvatarType; bytes: Buffer }
  | { ok: false; status: 400 | 413; error: string };

/**
 * Checks an uploaded avatar (a base64 data URL): a WebP or JPEG whose bytes
 * say so, small, square and between 64 and 512 px a side. Returns it without
 * any metadata (EXIF, XMP, location): the browser already re-encoded it, and
 * this makes sure of it whatever sent it.
 */
export function parseAvatarUpload(image: unknown): AvatarUpload {
  const bad = { ok: false as const, status: 400 as const, error: "Send a square photo crop (WebP or JPEG)." };
  if (typeof image !== "string") return bad;
  // Too big to be an avatar: refuse before decoding anything.
  if (image.length > Math.ceil(AVATAR_LIMITS.maxBytes * 4 / 3) + 64) {
    return { ok: false, status: 413, error: "That photo is too large." };
  }
  const match = DATA_URL.exec(image);
  if (!match) return bad;
  const mimeType = match[1] as AvatarType;
  const raw = Buffer.from(match[2], "base64");
  if (raw.length === 0) return bad;
  if (raw.length > AVATAR_LIMITS.maxBytes) return { ok: false, status: 413, error: "That photo is too large." };
  const bytes = stripPhotoMetadata(mimeType, raw);
  if (!bytes) return bad;
  const size = imageSize(mimeType, bytes);
  if (!size) return bad;
  if (size.width !== size.height) return bad;
  if (size.width < AVATAR_LIMITS.minSide || size.width > AVATAR_LIMITS.maxSide) return bad;
  return { ok: true, mimeType, bytes };
}

const changes = new Map<number, number[]>();
/** One change (save or remove) for the household, if it hasn't made too many this hour. */
export function takeAvatarChange(householdId: number, now = Date.now()): boolean {
  const recent = (changes.get(householdId) ?? []).filter(at => now - at < 60 * 60_000);
  if (recent.length >= AVATAR_LIMITS.changesPerHour) { changes.set(householdId, recent); return false; }
  recent.push(now);
  changes.set(householdId, recent);
  return true;
}
export function resetAvatarLimits() { changes.clear(); }

/** A photo's version for its URL (?v=), so a new photo gets a new URL and the old one can be cached forever. */
export const avatarVersion = (updatedAt: Date) => String(updatedAt.getTime());

/** The household's photos: member id and version only, never the bytes. Empty before 0124 is applied. */
export async function listAvatars(householdId: number): Promise<Array<{ memberId: number; version: string }>> {
  try {
    const rows = await db.select({ memberId: memberAvatarsTable.familyMemberId, updatedAt: memberAvatarsTable.updatedAt })
      .from(memberAvatarsTable)
      .where(eq(memberAvatarsTable.householdId, householdId))
      .orderBy(memberAvatarsTable.familyMemberId);
    return rows.map(row => ({ memberId: row.memberId, version: avatarVersion(row.updatedAt) }));
  } catch (err) {
    if (isMissingTable(err)) return [];
    throw err;
  }
}

/** One member's photo, only if they're in this household. */
export async function loadAvatar(householdId: number, memberId: number): Promise<{ mimeType: string; bytes: Buffer; version: string } | null> {
  try {
    const [row] = await db.select({ mimeType: memberAvatarsTable.mimeType, bytes: memberAvatarsTable.bytes, updatedAt: memberAvatarsTable.updatedAt })
      .from(memberAvatarsTable)
      .where(and(eq(memberAvatarsTable.familyMemberId, memberId), eq(memberAvatarsTable.householdId, householdId)));
    return row ? { mimeType: row.mimeType, bytes: row.bytes, version: avatarVersion(row.updatedAt) } : null;
  } catch (err) {
    if (isMissingTable(err)) return null;
    throw err;
  }
}

/** Whether the member is in the household. */
export async function memberInHousehold(householdId: number, memberId: number): Promise<boolean> {
  const [row] = await db.select({ id: familyMembersTable.id }).from(familyMembersTable)
    .where(and(eq(familyMembersTable.id, memberId), eq(familyMembersTable.householdId, householdId)));
  return !!row;
}

/** Sets (replaces) a member's photo. The member must be in the household (the foreign key also says so). */
export async function saveAvatar(householdId: number, memberId: number, mimeType: AvatarType, bytes: Buffer): Promise<string> {
  try {
    const [row] = await db.insert(memberAvatarsTable)
      .values({ familyMemberId: memberId, householdId, mimeType, bytes })
      .onConflictDoUpdate({
        target: memberAvatarsTable.familyMemberId,
        set: { mimeType, bytes, updatedAt: sql`now()` },
        // A member never changes household, but never overwrite another household's row.
        setWhere: eq(memberAvatarsTable.householdId, householdId),
      })
      .returning({ updatedAt: memberAvatarsTable.updatedAt });
    if (!row) throw new Error("avatar row not written");
    return avatarVersion(row.updatedAt);
  } catch (err) {
    if (isMissingTable(err)) throw new AvatarsNeedMigration();
    throw err;
  }
}

/** Removes a member's photo (back to their letter). */
export async function deleteAvatar(householdId: number, memberId: number): Promise<void> {
  try {
    await db.delete(memberAvatarsTable)
      .where(and(eq(memberAvatarsTable.familyMemberId, memberId), eq(memberAvatarsTable.householdId, householdId)));
  } catch (err) {
    if (isMissingTable(err)) throw new AvatarsNeedMigration();
    throw err;
  }
}

/** A member id from the URL: a positive whole number, else null. */
export function memberIdParam(raw: unknown): number | null {
  if (typeof raw !== "string" || !/^[1-9]\d{0,9}$/.test(raw)) return null;
  const id = Number(raw);
  return id <= 2_147_483_647 ? id : null;
}

/** Headers for an avatar image: private (never a shared cache), cached for good under its ?v= URL. */
export function avatarHeaders(versioned: boolean): Record<string, string> {
  return {
    "Cache-Control": versioned ? "private, max-age=31536000, immutable" : "private, no-cache",
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": "default-src 'none'",
    "Cross-Origin-Resource-Policy": "same-origin",
  };
}
