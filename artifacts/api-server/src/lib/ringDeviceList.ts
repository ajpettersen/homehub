// The last Ring device list HomeHub read for each household, whoever read it
// (Home's "At the door", Settings' camera list, a live view's lookup, the
// doorbell watch or the battery watch), so the background watches never ask
// Ring for a list someone else just got. lib/ringClient.ts notes every list
// it reads; nothing here calls Ring or the database.
//
// Also the one server-wide cap on background Ring reads (the doorbell watch,
// lib/parentAlertsRing.ts, and the battery watch, lib/ringBatteryWatch.ts):
// reads a parent started (Home, Settings, a live view) don't count.
//
// Server memory only, and Ring's ids never leave the server.

export interface RingDeviceSeen {
  /** Ring's id: server-side only. */
  id: string;
  name: string;
  kind: "doorbell" | "camera" | "chime";
  /** Percent, or null for wired devices and ones that don't say. */
  battery: number | null;
  /** null when Ring doesn't say. */
  online: boolean | null;
}

export interface RingDeviceList { at: number; devices: RingDeviceSeen[] }

const lists = new Map<number, RingDeviceList>();
const listeners = new Set<(householdId: number) => void>();

/** Called by lib/ringClient.ts after every device list Ring answered. */
export function noteRingDeviceList(householdId: number, devices: RingDeviceSeen[], at = Date.now()): void {
  const last = lists.get(householdId);
  // Two reads can finish out of order: keep the newer one.
  if (last && last.at > at) return;
  // Only these five fields are kept, whatever else the caller's objects carry.
  lists.set(householdId, { at, devices: devices.map(({ id, name, kind, battery, online }) => ({ id, name, kind, battery, online })) });
  for (const listener of listeners) {
    try {
      listener(householdId);
    } catch {
      // A listener's problem is its own.
    }
  }
}

/** The household's last list if it's younger than `maxAgeMs`, else null. A copy. */
export function lastRingDeviceList(householdId: number, maxAgeMs: number, now = Date.now()): RingDeviceList | null {
  const last = lists.get(householdId);
  if (!last || now - last.at >= maxAgeMs) return null;
  return { at: last.at, devices: last.devices.map(device => ({ ...device })) };
}

/** Connecting or disconnecting Ring (lib/ringClient.ts forgetRingSession): the old account's list is gone. */
export function forgetRingDeviceList(householdId: number): void {
  lists.delete(householdId);
}

/** Hears about every list noted (the battery watch keeps Home's rows in line with it). */
export function onRingDeviceList(listener: (householdId: number) => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

// ── the background watches' shared cap ───────────────────────────────────────

/** Ring reads an hour, for the whole server, by both background watches together. */
export const BACKGROUND_READS_PER_HOUR = 300;
let readTimes: number[] = [];

/** One background Ring read, if the hour's budget allows it. */
export function takeBackgroundRingRead(now = Date.now()): boolean {
  readTimes = readTimes.filter(at => now - at < 60 * 60_000);
  if (readTimes.length >= BACKGROUND_READS_PER_HOUR) return false;
  readTimes.push(now);
  return true;
}

/** For tests. */
export function resetRingDeviceLists(): void {
  lists.clear();
  readTimes = [];
}
