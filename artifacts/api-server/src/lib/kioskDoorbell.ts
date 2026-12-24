// The wall screen's door pop-ups: "Someone's at the door" (AJ's yes,
// 2026-12-15) and, since 2026-12-23, motion at a camera ("the ring motion
// needs to be to the wall screen immediately").
//
// No Ring call of its own: it reads only the memory of recent rings and
// motion (lib/ringDoorEvents.ts: Ring's push, else the parents' doorbell
// watch) plus HomeHub's own table of cameras allowed on the wall screen. With
// Ring's push running, a ring or motion is here within seconds of Ring
// sending it, and a screen waiting on GET /api/kiosk/ring/doorbell hears at
// once.
//
// What the screen gets: an opaque id per pop-up (so it chimes once), its time,
// ring or motion, and the camera's random key and the family's name for it.
// Only for cameras a parent allowed on the wall screen: rings only from an
// allowed doorbell; motion only from an allowed camera whose "pop up on
// motion" a parent also turned on (Settings → Ring), at most one per camera
// every MOTION_COOLDOWN_MS. Never Ring's ids or names, never other cameras,
// never a history.

import { createHash } from "node:crypto";
import { cameraLabel } from "./ringCameraNames";
import { deviceKey, type Ring } from "./parentAlertsRing";
import { MOTION_BURST_MS, type DoorEvent } from "./ringDoorEvents";

/** A ring stays on the wall screen this long ("a couple of minutes"). */
export const DOORBELL_POPUP_MS = 2 * 60_000;
/** Motion stays up a minute. */
export const MOTION_POPUP_MS = 60_000;
/** At most one motion pop-up per camera this often (each burst's first motion; lib/ringDoorEvents.ts). */
export const MOTION_COOLDOWN_MS = MOTION_BURST_MS;
/** Motion pop-ups at once (the screen shows two pop-ups at most anyway). */
export const MAX_SCREEN_MOTION = 2;

export interface KioskDoorbell {
  /** Opaque and stable for this ring, so the screen pops it up once. */
  id: string;
  at: string;
  /** Only for a doorbell allowed on the wall screen. */
  cameraKey: string | null;
  name: string | null;
}

export interface WallCamera { key: string; name: string; spokenName: string | null; kind: string; ringDeviceId: string }

/**
 * The newest ring from the last DOORBELL_POPUP_MS at a doorbell a parent allowed on the wall screen, or null.
 * A doorbell that isn't allowed never pops up at all (the cabin's, say: the kitchen shouldn't learn someone is
 * there). Pure.
 */
export function doorbellForScreen(rings: Ring[], wallCameras: WallCamera[], now = Date.now()): KioskDoorbell | null {
  const allowed = new Map(wallCameras.filter(found => found.kind === "doorbell").map(found => [deviceKey(found.ringDeviceId), found]));
  const latest = rings
    .filter(ring => ring.at <= now + 60_000 && now - ring.at <= DOORBELL_POPUP_MS && allowed.has(ring.deviceKey))
    .sort((a, b) => b.at - a.at)[0];
  if (!latest) return null;
  const camera = allowed.get(latest.deviceKey)!;
  return {
    id: createHash("sha256").update(`${latest.deviceKey}:${latest.at}`).digest("base64url").slice(0, 16),
    at: new Date(latest.at).toISOString(),
    cameraKey: camera.key,
    name: cameraLabel(camera),
  };
}

export interface KioskDoorEvent {
  /** Opaque and stable for this pop-up. */
  id: string;
  kind: "ring" | "motion";
  at: string;
  cameraKey: string;
  name: string;
}

/** A motion pop-up's id (a ring keeps doorbellForScreen's, so a screen that updates mid-ring doesn't chime again). */
function motionId(key: string, at: number): string {
  return createHash("sha256").update(`${key}:motion:${at}`).digest("base64url").slice(0, 16);
}

/** One short tag for everything shown, so a waiting screen is answered only when what it shows would change. */
export function doorTag(events: KioskDoorEvent[]): string {
  return events.length === 0 ? "none" : createHash("sha256").update(events.map(event => event.id).join(",")).digest("base64url").slice(0, 12);
}

/**
 * Everything the wall screen may pop up now, plus when that next changes
 * (the earliest a shown one ends). `doorbell` is the older single-ring answer
 * (pages from before motion read only that). Pure.
 */
export function doorEventsForScreen(events: DoorEvent[], wallCameras: WallCamera[], motionKeys: ReadonlySet<string>, now = Date.now()): { doorbell: KioskDoorbell | null; events: KioskDoorEvent[]; nextChangeAt: number | null } {
  const rings: Ring[] = events.filter(event => event.kind === "ring").map(event => ({ deviceKey: event.deviceKey, name: event.name, at: event.at }));
  const doorbell = doorbellForScreen(rings, wallCameras, now);
  const byKey = new Map(wallCameras.map(camera => [deviceKey(camera.ringDeviceId), camera]));
  const shown: Array<KioskDoorEvent & { endsAt: number }> = [];
  let ringKey: string | null = null;
  if (doorbell) {
    const at = Date.parse(doorbell.at);
    const camera = wallCameras.find(found => found.key === doorbell.cameraKey)!;
    ringKey = deviceKey(camera.ringDeviceId);
    shown.push({ id: doorbell.id, kind: "ring", at: doorbell.at, cameraKey: camera.key, name: cameraLabel(camera), endsAt: at + DOORBELL_POPUP_MS });
  }
  const motion: Array<KioskDoorEvent & { endsAt: number }> = [];
  for (const event of events) {
    // Only the first motion of a burst (at most one per camera every MOTION_COOLDOWN_MS), from the last minute.
    if (event.kind !== "motion" || !event.burst || event.at > now + 60_000 || now - event.at > MOTION_POPUP_MS) continue;
    // The ring's pop-up already says someone is there.
    if (event.deviceKey === ringKey) continue;
    const camera = byKey.get(event.deviceKey);
    if (!camera || !motionKeys.has(camera.key)) continue;
    motion.push({ id: motionId(event.deviceKey, event.at), kind: "motion", at: new Date(event.at).toISOString(), cameraKey: camera.key, name: cameraLabel(camera), endsAt: event.at + MOTION_POPUP_MS });
  }
  motion.sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
  shown.push(...motion.slice(0, MAX_SCREEN_MOTION));
  const nextChangeAt = shown.length > 0 ? Math.min(...shown.map(item => item.endsAt)) : null;
  return { doorbell, events: shown.map(({ endsAt: _endsAt, ...item }) => item), nextChangeAt };
}
