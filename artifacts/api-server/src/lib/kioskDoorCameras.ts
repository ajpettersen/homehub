// Which cameras the wall screen's door pop-ups may show (routes/kioskRing.ts,
// lib/kioskDoorWait.ts): those a household admin allowed on the wall screen,
// and which of them pop up on motion. HomeHub's own tables only, never Ring.
//
// Read at most every 10 seconds per household (screens ask every 25 s or so,
// and again at once after each answer), and forgotten the moment a parent
// changes a camera or Ring is connected or disconnected (routes/ring.ts), so
// a camera switched off stops popping up at once.

import type { DoorAllowed } from "./kioskDoorWait";
import { motionPopupState, wallScreenCameras } from "./ringCameras";

/** The allowed cameras and motion switches are read again at most this often per household. */
export const DOOR_CAMERAS_TTL_MS = 10_000;
const MAX_HOUSEHOLDS = 500;

const cache = new Map<number, { at: number; allowed: DoorAllowed }>();
/** Bumped by forgetDoorCameras, so a read that started before it can't put the old answer back. */
const generation = new Map<number, number>();

export async function allowedDoorCameras(householdId: number, now: number): Promise<DoorAllowed> {
  const cached = cache.get(householdId);
  if (cached && now - cached.at < DOOR_CAMERAS_TTL_MS && now >= cached.at) return cached.allowed;
  const started = generation.get(householdId) ?? 0;
  const [cameras, motion] = await Promise.all([wallScreenCameras(householdId), motionPopupState(householdId)]);
  const allowed: DoorAllowed = { cameras, motionKeys: motion.keys };
  if ((generation.get(householdId) ?? 0) === started) {
    cache.delete(householdId);
    cache.set(householdId, { at: now, allowed });
    if (cache.size > MAX_HOUSEHOLDS) cache.delete(cache.keys().next().value!);
  }
  return allowed;
}

/** A camera was allowed or not, its motion switch changed, or Ring connected or disconnected: read again next time. */
export function forgetDoorCameras(householdId: number): void {
  cache.delete(householdId);
  generation.set(householdId, (generation.get(householdId) ?? 0) + 1);
  if (generation.size > MAX_HOUSEHOLDS) generation.delete(generation.keys().next().value!);
}
