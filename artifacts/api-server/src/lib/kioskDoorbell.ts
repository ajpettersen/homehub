// The wall screen's "Someone's at the door" pop-up (AJ's yes, 2026-12-15).
//
// No Ring call of its own: it reads only what the parents' doorbell watch
// (lib/parentAlertsRing.ts) already noticed, in memory, plus HomeHub's own
// table of cameras allowed on the wall screen. So it works only while that
// watch runs (a parent has doorbell pushes on and isn't in quiet hours), and
// a ring shows up to about a minute late.
//
// What the screen gets is one ring at most: an opaque id (so it chimes once),
// its time, and, ONLY when that doorbell is switched on for the wall screen,
// its random camera key and the family's name for it, so a tap can open its
// live view through the usual /kiosk/ring/view route and its checks. A
// doorbell that isn't allowed gives no key and no name: never Ring's ids or
// names, never other cameras, never a history.

import { createHash } from "node:crypto";
import { cameraLabel } from "./ringCameraNames";
import { deviceKey, type Ring } from "./parentAlertsRing";

/** A ring stays on the wall screen this long ("a couple of minutes"). */
export const DOORBELL_POPUP_MS = 2 * 60_000;

export interface KioskDoorbell {
  /** Opaque and stable for this ring, so the screen pops it up once. */
  id: string;
  at: string;
  /** Only for a doorbell allowed on the wall screen. */
  cameraKey: string | null;
  name: string | null;
}

interface WallCamera { key: string; name: string; spokenName: string | null; kind: string; ringDeviceId: string }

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
