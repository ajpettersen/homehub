// Noticing doorbell rings for parents' phone alerts (lib/parentAlerts.ts).
//
// Ring's own push (lib/ringPushListener.ts) brings rings the moment Ring sends
// them, into the shared memory of recent rings and motion
// (lib/ringDoorEvents.ts). This watch is the fallback for when push doesn't
// cover a doorbell: push is off or down, or it hasn't delivered one of that
// doorbell's rings yet on this registration, or it missed one. Only then, and
// only while some parent has the doorbell alert on and isn't in quiet hours,
// it reads that doorbell's history once a minute (at most 2 doorbells), the
// device list at most every 15 minutes (none at all when Home, Settings or
// the battery watch read one in that time: lib/ringDeviceList.ts), and never
// more than READS_PER_HOUR Ring reads an hour for the whole server, shared
// with the battery watch (lib/ringBatteryWatch.ts). A doorbell push does
// cover is still checked every PUSH_CHECK_EVERY_MS: a ring in its history
// that push never delivered puts it back on the minute's reads for a while.
// It uses only the two existing GETs (`clients_api/ring_devices`,
// `clients_api/doorbots/{id}/history`) through ringClient's session, so the
// token rules are the same: a login that needs reconnecting is never sent, a
// refused refresh stops it. Failures back off (2 minutes doubling to 15).
// Ring's ids stay here, in memory; what leaves is the doorbell's name and the
// ring's time. Memory only: a restart starts over.

import { RingError, fetchRingCameraRefs, fetchRingDings, type RingCameraRef, type RingTokenStore } from "./ringClient";
import { DOORBELL_MAX_AGE_MS } from "./parentAlertRules";
import { BACKGROUND_READS_PER_HOUR, lastRingDeviceList, resetRingDeviceLists, takeBackgroundRingRead } from "./ringDeviceList";
import { deviceKey } from "./ringDeviceKey";
import { doorEvents, noteDoorEvent, resetDoorEvents } from "./ringDoorEvents";
import { noteRingPushMissed, ringPushCoversDings } from "./ringPushListener";

export { deviceKey };

export const RING_WATCH_EVERY_MS = 60_000;
export const RING_DEVICES_EVERY_MS = 15 * 60_000;
export const MAX_WATCHED_DOORBELLS = 2;
/** A doorbell push covers is still read this often, to notice a ring push never delivered. */
export const PUSH_CHECK_EVERY_MS = 10 * 60_000;
/** A ring in history push should have delivered: older than this (push may still be on its way)… */
const MISSED_AFTER_MS = 90_000;
/** …and younger than this (older ones were before the last check). */
const MISSED_WITHIN_MS = PUSH_CHECK_EVERY_MS + 5 * 60_000;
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
  /** When each doorbell push covers was last checked against its history. */
  checkedAt: Map<string, number>;
}

const watches = new Map<number, Watch>();

/** For tests. */
export function resetRingWatch(): void {
  watches.clear();
  resetRingDeviceLists();
  resetDoorEvents();
}

export interface RingWatchDeps {
  store: RingTokenStore;
  listDoorbells?: (householdId: number, store: RingTokenStore) => Promise<RingCameraRef[]>;
  readDings?: (householdId: number, store: RingTokenStore, deviceId: string) => Promise<string[]>;
  /** Whether Ring's push brings this doorbell's rings (lib/ringPushListener.ts); tests pass their own. */
  pushCovers?: (householdId: number, key: string, now: number) => boolean;
  /** Push missed one of this doorbell's rings. */
  pushMissed?: (householdId: number, key: string, now: number) => void;
}

/** The household's rings from the last DOORBELL_MAX_AGE_MS, from push and this watch alike. */
function freshRings(householdId: number, now: number): Ring[] {
  return doorEvents(householdId, DOORBELL_MAX_AGE_MS, now)
    .filter(event => event.kind === "ring")
    .map(event => ({ deviceKey: event.deviceKey, name: event.name, at: event.at }));
}

/**
 * The household's rings from the last DOORBELL_MAX_AGE_MS. Call at most once a
 * minute per household (it enforces that itself); only for households where a
 * parent wants doorbell pushes right now.
 */
export async function recentRings(householdId: number, deps: RingWatchDeps, now = Date.now()): Promise<Ring[]> {
  const listDoorbells = deps.listDoorbells ?? ((id, store) => fetchRingCameraRefs(id, store));
  const readDings = deps.readDings ?? ((id, store, deviceId) => fetchRingDings(id, store, deviceId));
  const pushCovers = deps.pushCovers ?? ringPushCoversDings;
  const pushMissed = deps.pushMissed ?? noteRingPushMissed;
  let watch = watches.get(householdId);
  if (!watch) {
    watch = { doorbells: [], devicesAt: 0, nextAt: 0, waitMs: 0, checkedAt: new Map() };
    watches.set(householdId, watch);
  }
  if (watch.nextAt > now) return freshRings(householdId, now);
  watch.nextAt = now + RING_WATCH_EVERY_MS - 2_000;
  try {
    if (now - watch.devicesAt >= RING_DEVICES_EVERY_MS) {
      // A list someone else read in the last 15 minutes will do.
      const seen = lastRingDeviceList(householdId, RING_DEVICES_EVERY_MS, now);
      if (seen) {
        watch.doorbells = seen.devices.flatMap(device => (device.kind === "doorbell" ? [{ id: device.id, name: device.name, kind: device.kind }] : [])).slice(0, MAX_WATCHED_DOORBELLS);
        watch.devicesAt = seen.at;
      } else {
        if (!takeBackgroundRingRead(now)) return freshRings(householdId, now);
        const refs = await listDoorbells(householdId, deps.store);
        watch.doorbells = refs.filter(ref => ref.kind === "doorbell").slice(0, MAX_WATCHED_DOORBELLS);
        watch.devicesAt = now;
      }
    }
    for (const doorbell of watch.doorbells) {
      const key = deviceKey(doorbell.id);
      const covered = pushCovers(householdId, key, now);
      // Push brings this one's rings: only the occasional check that it didn't miss one.
      if (covered && now - (watch.checkedAt.get(key) ?? 0) < PUSH_CHECK_EVERY_MS) continue;
      if (!takeBackgroundRingRead(now)) break;
      const times = await readDings(householdId, deps.store, doorbell.id);
      if (covered) watch.checkedAt.set(key, now);
      const known = doorEvents(householdId, MISSED_WITHIN_MS + 60_000, now).filter(event => event.deviceKey === key && event.kind === "ring");
      let missed = false;
      for (const iso of times) {
        const at = Date.parse(iso);
        if (!Number.isFinite(at) || now - at > MISSED_WITHIN_MS || at > now + 60_000) continue;
        if (covered && now - at >= MISSED_AFTER_MS && !known.some(event => Math.abs(event.at - at) < 2 * 60_000)) missed = true;
        noteDoorEvent(householdId, { deviceKey: key, name: doorbell.name, deviceKind: "doorbell", kind: "ring", at, source: "watch" }, now);
      }
      if (missed) pushMissed(householdId, key, now);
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
  return freshRings(householdId, now);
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
 * The rings already noticed for a household (by Ring's push or this watch),
 * without reading Ring. Copies.
 */
export function peekRecentRings(householdId: number, now = Date.now()): Ring[] {
  return freshRings(householdId, now);
}
