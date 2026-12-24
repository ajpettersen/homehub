// Which Ring cameras a live view may open, and what the family calls them.
//
// The browser only ever sees a random `key` per camera; Ring's own id stays
// in the database and is looked up here, for the caller's own household.
// The wall screen may only open cameras a household admin switched on
// (`onWallScreen`), and is never given the list of the others.

import { randomBytes } from "node:crypto";
import { db, ringCamerasTable, ringMotionPopupsTable, ringWallSettingsTable } from "@workspace/db";
import { and, eq, inArray, sql } from "drizzle-orm";
import { cameraLabel, kioskCameraList, type KioskCamera } from "./ringCameraNames";
import { fetchRingCameraRefs, type RingCameraRef, type RingTokenStore } from "./ringClient";

export { cameraLabel, kioskCameraList, type KioskCamera };

export const DEFAULT_DAILY_VIEWS = 40;
export const MIN_DAILY_VIEWS = 5;
/** The most a parent can raise the wall screen's daily live views to. */
export const MAX_DAILY_VIEWS = 200;

export interface RingCamera {
  key: string;
  /** Ring's name for it. */
  name: string;
  kind: "doorbell" | "camera";
  /** What the family calls it, when that differs. */
  spokenName: string | null;
  onWallScreen: boolean;
}

/** A camera as the server uses it to start a view. Never sent to a browser. */
export interface RingCameraTarget extends RingCamera { ringDeviceId: string }

/** Before migration 0089 there are no tables: no camera can be shown anywhere. */
export function isMissingRingCameras(err: unknown): boolean {
  const code = (err as { code?: string; cause?: { code?: string } })?.cause?.code ?? (err as { code?: string })?.code;
  return code === "42P01" || code === "42703";
}

type Row = typeof ringCamerasTable.$inferSelect;
const target = (row: Row): RingCameraTarget => ({
  key: row.cameraKey,
  name: row.name,
  kind: row.kind === "doorbell" ? "doorbell" : "camera",
  spokenName: row.spokenName,
  onWallScreen: row.onWallScreen,
  ringDeviceId: row.ringDeviceId,
});

/** What a browser may know about a camera. */
export function publicCamera(camera: RingCameraTarget): RingCamera {
  const { ringDeviceId: _ringDeviceId, ...rest } = camera;
  return rest;
}


/**
 * Brings the table in line with Ring's current list (new cameras get a key
 * and start OFF the wall screen; renamed ones get the new name) and returns
 * the cameras Ring lists now. A camera Ring no longer lists (removed, or a
 * different Ring account was connected) is taken off the wall screen and
 * isn't returned.
 */
export async function syncRingCameras(householdId: number, refs: RingCameraRef[]): Promise<RingCameraTarget[]> {
  const rows = await db.select().from(ringCamerasTable).where(eq(ringCamerasTable.householdId, householdId));
  const byId = new Map(rows.map(row => [row.ringDeviceId, row]));
  const out: RingCameraTarget[] = [];
  const listed = new Set(refs.map(ref => ref.id));
  for (const row of rows) {
    if (row.onWallScreen && !listed.has(row.ringDeviceId)) {
      await db.update(ringCamerasTable).set({ onWallScreen: false, updatedAt: new Date() })
        .where(and(eq(ringCamerasTable.householdId, householdId), eq(ringCamerasTable.ringDeviceId, row.ringDeviceId)));
      await clearMotionPopups(householdId, [row.cameraKey]);
    }
  }
  for (const ref of refs) {
    const existing = byId.get(ref.id);
    if (!existing) {
      const [made] = await db.insert(ringCamerasTable)
        .values({ householdId, ringDeviceId: ref.id, cameraKey: randomBytes(12).toString("base64url"), name: ref.name, kind: ref.kind })
        .onConflictDoUpdate({ target: [ringCamerasTable.householdId, ringCamerasTable.ringDeviceId], set: { name: ref.name, kind: ref.kind } })
        .returning();
      if (made) out.push(target(made));
    } else if (existing.name !== ref.name || existing.kind !== ref.kind) {
      await db.update(ringCamerasTable).set({ name: ref.name, kind: ref.kind, updatedAt: new Date() })
        .where(and(eq(ringCamerasTable.householdId, householdId), eq(ringCamerasTable.ringDeviceId, ref.id)));
      out.push(target({ ...existing, name: ref.name, kind: ref.kind }));
    } else {
      out.push(target(existing));
    }
  }
  return out;
}

/** One of the household's cameras by its key, or null. `wallOnly`: only if it's allowed on the wall screen. */
export async function findRingCamera(householdId: number, key: unknown, wallOnly: boolean): Promise<RingCameraTarget | null> {
  if (typeof key !== "string" || !/^[A-Za-z0-9_-]{8,40}$/.test(key)) return null;
  const [row] = await db.select().from(ringCamerasTable)
    .where(and(eq(ringCamerasTable.householdId, householdId), eq(ringCamerasTable.cameraKey, key))).limit(1);
  if (!row || (wallOnly && !row.onWallScreen)) return null;
  return target(row);
}

/** The cameras voice may open at the wall screen: only the ones switched on. Empty before the migration. */
export async function wallScreenCameras(householdId: number): Promise<RingCameraTarget[]> {
  try {
    const rows = await db.select().from(ringCamerasTable)
      .where(and(eq(ringCamerasTable.householdId, householdId), eq(ringCamerasTable.onWallScreen, true)));
    return rows.map(target);
  } catch (err) {
    if (isMissingRingCameras(err)) return [];
    throw err;
  }
}

/** Plain words a person would say: letters, numbers, spaces, ' and -. */
export function cleanSpokenName(value: unknown): string | null | undefined {
  if (value === null) return null;
  if (typeof value !== "string") return undefined;
  const text = value.replace(/\s+/g, " ").trim();
  if (!text) return null;
  return /^[\p{L}\p{N} '’-]{1,30}$/u.test(text) ? text : undefined;
}

export async function updateRingCamera(householdId: number, key: string, change: { onWallScreen?: boolean; spokenName?: string | null }): Promise<RingCameraTarget | null> {
  const [row] = await db.update(ringCamerasTable)
    .set({ ...change, updatedAt: new Date() })
    .where(and(eq(ringCamerasTable.householdId, householdId), eq(ringCamerasTable.cameraKey, key)))
    .returning();
  return row ? target(row) : null;
}

// ── motion pop-ups on the wall screen (migration 0150) ───────────────────────

/**
 * Which cameras pop up on the wall screen when they see motion, by key, and
 * whether the switch exists yet (`ready`: false before migration 0150, when
 * nothing pops up for motion). Only ever used together with `onWallScreen`.
 */
export async function motionPopupState(householdId: number): Promise<{ ready: boolean; keys: Set<string> }> {
  try {
    const rows = await db.select({ cameraKey: ringMotionPopupsTable.cameraKey }).from(ringMotionPopupsTable)
      .where(eq(ringMotionPopupsTable.householdId, householdId));
    return { ready: true, keys: new Set(rows.map(row => row.cameraKey)) };
  } catch (err) {
    if (isMissingRingCameras(err)) return { ready: false, keys: new Set() };
    throw err;
  }
}

/**
 * Turns a camera's motion pop-ups on or off. On only for a camera allowed on
 * the wall screen, checked in the same statement, so a camera switched off
 * meanwhile can't be left popping up. Throws before migration 0150
 * (isMissingRingCameras).
 */
export async function setMotionPopup(householdId: number, key: string, on: boolean): Promise<void> {
  if (on) {
    await db.execute(sql`
      INSERT INTO ring_motion_popups (household_id, camera_key)
      SELECT household_id, camera_key FROM ring_cameras
      WHERE household_id = ${householdId} AND camera_key = ${key} AND on_wall_screen
      ON CONFLICT DO NOTHING`);
  } else {
    await db.delete(ringMotionPopupsTable).where(and(eq(ringMotionPopupsTable.householdId, householdId), eq(ringMotionPopupsTable.cameraKey, key)));
  }
}

/** A camera taken off the wall screen loses its motion pop-ups too, so turning it back on starts quiet. */
export async function clearMotionPopups(householdId: number, keys: string[]): Promise<void> {
  if (keys.length === 0) return;
  try {
    await db.delete(ringMotionPopupsTable).where(and(eq(ringMotionPopupsTable.householdId, householdId), inArray(ringMotionPopupsTable.cameraKey, keys)));
  } catch (err) {
    if (!isMissingRingCameras(err)) throw err;
  }
}

/** Disconnecting Ring forgets its cameras, so another account's can never inherit a switch. */
export async function deleteRingCameras(householdId: number): Promise<void> {
  try {
    await db.delete(ringCamerasTable).where(eq(ringCamerasTable.householdId, householdId));
  } catch (err) {
    if (!isMissingRingCameras(err)) throw err;
  }
}

export function clampDailyViews(value: unknown): number | null {
  const n = typeof value === "number" ? value : Number.NaN;
  if (!Number.isInteger(n) || n < MIN_DAILY_VIEWS || n > MAX_DAILY_VIEWS) return null;
  return n;
}

export async function getDailyViews(householdId: number): Promise<number> {
  try {
    const [row] = await db.select({ dailyViews: ringWallSettingsTable.dailyViews })
      .from(ringWallSettingsTable).where(eq(ringWallSettingsTable.householdId, householdId)).limit(1);
    return clampDailyViews(row?.dailyViews) ?? DEFAULT_DAILY_VIEWS;
  } catch (err) {
    if (isMissingRingCameras(err)) return DEFAULT_DAILY_VIEWS;
    throw err;
  }
}

export async function setDailyViews(householdId: number, dailyViews: number): Promise<void> {
  await db.insert(ringWallSettingsTable)
    .values({ householdId, dailyViews })
    .onConflictDoUpdate({ target: ringWallSettingsTable.householdId, set: { dailyViews, updatedAt: new Date() } });
}

const LIST_TTL_MS = 2 * 60_000;
const lists = new Map<number, { at: number; keys: string[] }>();

export function forgetRingCameraList(householdId: number): void {
  lists.delete(householdId);
}

/**
 * The household's cameras for the signed-in app. Asks Ring for its list at
 * most every two minutes; when Ring can't be reached, the cameras already
 * known are returned with `stale`.
 */
export async function listRingCameras(householdId: number, store: RingTokenStore, now = Date.now()): Promise<{ cameras: RingCameraTarget[]; stale: boolean }> {
  const cached = lists.get(householdId);
  const known = async () => (await db.select().from(ringCamerasTable).where(eq(ringCamerasTable.householdId, householdId))).map(target);
  if (cached && cached.at > now - LIST_TTL_MS) {
    const all = await known();
    return { cameras: all.filter(camera => cached.keys.includes(camera.key)), stale: false };
  }
  let refs: RingCameraRef[];
  try {
    refs = await fetchRingCameraRefs(householdId, store);
  } catch {
    return { cameras: await known(), stale: true };
  }
  const cameras = await syncRingCameras(householdId, refs);
  lists.set(householdId, { at: now, keys: cameras.map(camera => camera.key) });
  return { cameras, stale: false };
}
