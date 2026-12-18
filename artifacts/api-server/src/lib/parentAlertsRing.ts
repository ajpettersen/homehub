// Noticing doorbell rings for parents' phone alerts (lib/parentAlerts.ts).
//
// Ring is only read while a parent has Home or Settings open (lib/ringStatus.ts),
// so a ring would never reach a phone. This adds the lightest watch that can:
// only while some parent has the doorbell alert on and isn't in quiet hours,
// one doorbell history read per doorbell a minute (at most 2 doorbells), the
// device list at most every 15 minutes (none at all when Home, Settings or the
// battery watch read one in that time: lib/ringDeviceList.ts), and never more
// than READS_PER_HOUR Ring reads an hour for the whole server, shared with the
// battery watch (lib/ringBatteryWatch.ts). It uses only the two existing GETs
// (`clients_api/ring_devices`, `clients_api/doorbots/{id}/history`) through
// ringClient's session, so the token rules are the same: a login that needs
// reconnecting is never sent, a refused refresh stops it. Failures back off
// (2 minutes doubling to 15). Ring's ids stay here, in memory; what leaves is
// the doorbell's name and the ring's time. Memory only: a restart starts over.

import { createHmac } from "node:crypto";
import { RingError, fetchRingCameraRefs, fetchRingDings, type RingCameraRef, type RingTokenStore } from "./ringClient";
import { DOORBELL_MAX_AGE_MS } from "./parentAlertRules";
import { BACKGROUND_READS_PER_HOUR, lastRingDeviceList, resetRingDeviceLists, takeBackgroundRingRead } from "./ringDeviceList";

export const RING_WATCH_EVERY_MS = 60_000;
export const RING_DEVICES_EVERY_MS = 15 * 60_000;
export const MAX_WATCHED_DOORBELLS = 2;
/** For the whole server, shared with the battery watch (lib/ringDeviceList.ts). */
export const READS_PER_HOUR = BACKGROUND_READS_PER_HOUR;
const BACKOFF_START_MS = 2 * 60_000;
const BACKOFF_MAX_MS = 15 * 60_000;

export interface Ring { deviceKey: string; name: string; at: number }

interface Watch {
  doorbells: RingCameraRef[];
  devicesAt: number;
  nextAt: number;
  waitMs: number;
  /** Rings seen in the last few minutes (so a push that failed can be tried again next minute). */
  recent: Ring[];
}

const watches = new Map<number, Watch>();

/** For tests. */
export function resetRingWatch(): void {
  watches.clear();
  resetRingDeviceLists();
}

/** Keyed, so the stored dedupe key can't be turned back into Ring's (short, numeric) id. */
export function deviceKey(id: string): string {
  const secret = process.env.SESSION_SECRET?.trim() || "homehub-doorbell-dev";
  return createHmac("sha256", secret).update(`homehub-doorbell:${id}`).digest("base64url").slice(0, 12);
}

export interface RingWatchDeps {
  store: RingTokenStore;
  listDoorbells?: (householdId: number, store: RingTokenStore) => Promise<RingCameraRef[]>;
  readDings?: (householdId: number, store: RingTokenStore, deviceId: string) => Promise<string[]>;
}

/**
 * The household's rings from the last DOORBELL_MAX_AGE_MS. Call at most once a
 * minute per household (it enforces that itself); only for households where a
 * parent wants doorbell pushes right now.
 */
export async function recentRings(householdId: number, deps: RingWatchDeps, now = Date.now()): Promise<Ring[]> {
  const listDoorbells = deps.listDoorbells ?? ((id, store) => fetchRingCameraRefs(id, store));
  const readDings = deps.readDings ?? ((id, store, deviceId) => fetchRingDings(id, store, deviceId));
  let watch = watches.get(householdId);
  if (!watch) {
    watch = { doorbells: [], devicesAt: 0, nextAt: 0, waitMs: 0, recent: [] };
    watches.set(householdId, watch);
  }
  watch.recent = watch.recent.filter(ring => now - ring.at <= DOORBELL_MAX_AGE_MS);
  if (watch.nextAt > now) return watch.recent;
  watch.nextAt = now + RING_WATCH_EVERY_MS - 2_000;
  try {
    if (now - watch.devicesAt >= RING_DEVICES_EVERY_MS) {
      // A list someone else read in the last 15 minutes will do.
      const seen = lastRingDeviceList(householdId, RING_DEVICES_EVERY_MS, now);
      if (seen) {
        watch.doorbells = seen.devices.flatMap(device => (device.kind === "doorbell" ? [{ id: device.id, name: device.name, kind: device.kind }] : [])).slice(0, MAX_WATCHED_DOORBELLS);
        watch.devicesAt = seen.at;
      } else {
        if (!takeBackgroundRingRead(now)) return watch.recent;
        const refs = await listDoorbells(householdId, deps.store);
        watch.doorbells = refs.filter(ref => ref.kind === "doorbell").slice(0, MAX_WATCHED_DOORBELLS);
        watch.devicesAt = now;
      }
    }
    for (const doorbell of watch.doorbells) {
      if (!takeBackgroundRingRead(now)) break;
      const times = await readDings(householdId, deps.store, doorbell.id);
      const key = deviceKey(doorbell.id);
      for (const iso of times) {
        const at = Date.parse(iso);
        if (!Number.isFinite(at) || now - at > DOORBELL_MAX_AGE_MS || at > now + 60_000) continue;
        if (watch.recent.some(ring => ring.deviceKey === key && ring.at === at)) continue;
        watch.recent.push({ deviceKey: key, name: doorbell.name, at });
      }
    }
    watch.waitMs = 0;
  } catch (error) {
    const problem = error instanceof RingError ? error.problem : "unavailable";
    // Not connected or needs reconnecting: no call was made; look again with the device list.
    const waitMs = problem === "not_connected" || problem === "reconnect" || problem === "rate_limited"
      ? BACKOFF_MAX_MS
      : Math.min(BACKOFF_MAX_MS, watch.waitMs ? watch.waitMs * 2 : BACKOFF_START_MS);
    watch.waitMs = waitMs;
    watch.nextAt = now + waitMs;
    if (problem === "not_connected" || problem === "reconnect") {
      watch.doorbells = [];
      watch.devicesAt = 0;
    }
    throw new RingWatchError(problem);
  }
  return watch.recent;
}

/** Carries only Ring's problem word, for the log. */
export class RingWatchError extends Error {
  constructor(readonly problem: string) {
    super("Ring doorbell watch failed");
    this.name = "RingWatchError";
  }
}

/** Households no longer watched: drop their memory. */
export function forgetRingWatchExcept(householdIds: Set<number>): void {
  for (const id of watches.keys()) if (!householdIds.has(id)) watches.delete(id);
}

/**
 * The rings the watch already noticed for a household, without reading Ring
 * (the wall screen's doorbell pop-up, lib/kioskDoorbell.ts). Empty unless the
 * watch is running for it: a parent has doorbell pushes on and isn't in quiet
 * hours. A copy, so callers can't change the watch's memory.
 */
export function peekRecentRings(householdId: number, now = Date.now()): Ring[] {
  const watch = watches.get(householdId);
  if (!watch) return [];
  return watch.recent.filter(ring => now - ring.at <= DOORBELL_MAX_AGE_MS && ring.at <= now + 60_000).map(ring => ({ ...ring }));
}
