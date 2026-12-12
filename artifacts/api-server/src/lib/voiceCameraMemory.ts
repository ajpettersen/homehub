// Which camera the wall screen showed last, so "show it again" can mean it.
// In memory only, a few minutes, one per household: a restart forgets it.

/** A view runs 75 s; this leaves about two minutes after it ends to ask again. */
export const CAMERA_AGAIN_MS = 200_000;

const last = new Map<number, { key: string; at: number }>();

export function noteCameraShown(householdId: number, key: string, now = Date.now()): void {
  last.set(householdId, { key, at: now });
}

/** The key of the camera shown in the last few minutes, if any. Whether it's still allowed is checked by whoever uses it. */
export function lastCameraShown(householdId: number, now = Date.now()): string | null {
  const entry = last.get(householdId);
  if (!entry) return null;
  if (now - entry.at > CAMERA_AGAIN_MS) { last.delete(householdId); return null; }
  return entry.key;
}

export function forgetCamerasShown(): void {
  last.clear();
}
