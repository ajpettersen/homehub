// Ring camera batteries for parents (the rules are in lib/ringBatteryRules.ts).
//
// Each low spell is one Home → Activity row (kind "ring.battery-low", adults
// only): made when a camera reads 20% or less, its percent kept up to date,
// deleted once it reads 40% or more, Ring stops listing it, or Ring is
// disconnected. Home's "Needs a look" lists those rows (lib/activityFeed.ts),
// and lib/parentAlerts.ts sends each parent's phone one push per row, so one
// per spell, kept across restarts.
//
// What keeps them in line is Ring's device list, from whichever read came
// last (lib/ringDeviceList.ts): Home's "At the door" or Settings while a
// parent has them open, the doorbell watch, or this watch's own read. This
// watch reads the list only when nobody else has for an hour, only for a
// household where a parent wants battery alerts and isn't in quiet hours,
// only while Ring is connected, through the same GET the rest of HomeHub uses
// (`clients_api/ring_devices`), inside the background reads' shared hourly
// cap. Nothing here writes to Ring.
//
// Names are Ring's, or what the family calls the camera (Settings → Ring).
// Logs get kinds and counts only, never a camera's name.

import { createHmac } from "node:crypto";
import { and, eq, inArray, sql } from "drizzle-orm";
import { db, householdActivityTable, ringCamerasTable, ringConnectionsTable } from "@workspace/db";
import { RingError, fetchRingCameraRefs, type RingTokenStore } from "./ringClient";
import { lastRingDeviceList, onRingDeviceList, takeBackgroundRingRead, type RingDeviceList } from "./ringDeviceList";
import { cameraLabel } from "./ringCameraNames";
import {
  batteryDetail, batteryGroupKey, cameraName, cameraNoun, keyFromGroupKey, nextLowBatteries, parseBatteryDetail,
  type BatteryDevice, type LowBattery,
} from "./ringBatteryRules";

export const RING_BATTERY_KIND = "ring.battery-low";
/** This watch's own read: at most once an hour per household (and not at all while another read is fresher). */
export const BATTERY_READ_EVERY_MS = 60 * 60_000;
const BACKOFF_START_MS = 15 * 60_000;
/** An unchanged list is written again at most this often (a camera renamed in Settings shows by then). */
const UNCHANGED_REWRITE_MS = 30 * 60_000;

/** Keyed, so a stored key can't be turned back into Ring's (short, numeric) id. */
export function batteryKey(id: string): string {
  const secret = process.env.SESSION_SECRET?.trim() || "homehub-ring-battery-dev";
  return createHmac("sha256", secret).update(`homehub-ring-battery:${id}`).digest("base64url").slice(0, 16);
}

let reportError: (what: string, reason: string | undefined) => void = () => {};
/** lib/parentAlerts.ts connects the app's logger: a short reason only. */
export function onRingBatteryError(report: (what: string, reason: string | undefined) => void): void {
  reportError = report;
}

const reasonOf = (err: unknown) => (err as { code?: string; cause?: { code?: string } } | null)?.code
  ?? (err as { cause?: { code?: string } } | null)?.cause?.code
  ?? (err instanceof RingError ? err.problem : err instanceof Error ? err.name : undefined);

// ── keeping the rows in line with the last list ──────────────────────────────

type Executor = Pick<typeof db, "transaction" | "delete">;

/** Per household: the list last written, and what it said. Memory only. */
const written = new Map<number, { at: number; signature: string; writtenAt: number }>();
const chains = new Map<number, Promise<void>>();

function signature(list: RingDeviceList): string {
  return JSON.stringify(list.devices.filter(device => device.kind !== "chime").map(device => [device.id, device.name, device.battery, device.online]));
}

/**
 * Brings the household's low-battery rows in line with the newest device list
 * HomeHub has read. One at a time per household; an older list never
 * overwrites a newer one. Rejects only if the database does.
 */
export function syncRingBatteries(householdId: number, ex: Executor = db, now = Date.now()): Promise<void> {
  const next = (chains.get(householdId) ?? Promise.resolve()).catch(() => undefined).then(() => syncLatest(householdId, ex, now));
  chains.set(householdId, next);
  void next.finally(() => { if (chains.get(householdId) === next) chains.delete(householdId); }).catch(() => undefined);
  return next;
}

async function syncLatest(householdId: number, ex: Executor, now: number): Promise<void> {
  const list = lastRingDeviceList(householdId, Number.POSITIVE_INFINITY);
  if (!list) return;
  const last = written.get(householdId);
  if (last && list.at <= last.at) return;
  const sig = signature(list);
  if (last && last.signature === sig && now - last.writtenAt < UNCHANGED_REWRITE_MS) {
    written.set(householdId, { ...last, at: list.at });
    return;
  }
  await writeLows(householdId, list, ex);
  written.set(householdId, { at: list.at, signature: sig, writtenAt: now });
}

let stopListening: (() => void) | null = null;
/**
 * From now on every list Ring answers, wherever it was read (Home, Settings,
 * a live view, the doorbell watch), keeps the rows in line. Started with the
 * server (lib/parentAlerts.ts startParentAlerts); once only.
 */
export function keepRingBatteriesInLine(): void {
  stopListening ??= onRingDeviceList(householdId => {
    void syncRingBatteries(householdId).catch(err => reportError("sync", reasonOf(err)));
  });
}

async function writeLows(householdId: number, list: RingDeviceList, ex: Executor): Promise<void> {
  await ex.transaction(async tx => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('homehub-ring-battery'), ${householdId})`);
    const rows = await tx.select({
      id: householdActivityTable.id,
      groupKey: householdActivityTable.groupKey,
      label: householdActivityTable.actorLabel,
      target: householdActivityTable.target,
      detail: householdActivityTable.detail,
    }).from(householdActivityTable)
      .where(and(eq(householdActivityTable.householdId, householdId), eq(householdActivityTable.kind, RING_BATTERY_KIND)))
      .orderBy(householdActivityTable.id);
    const [connected] = await tx.select({ householdId: ringConnectionsTable.householdId }).from(ringConnectionsTable)
      .where(eq(ringConnectionsTable.householdId, householdId)).limit(1);
    // Disconnected meanwhile (a read that finished late): nothing is low any more.
    if (!connected) {
      if (rows.length) await tx.delete(householdActivityTable).where(inArray(householdActivityTable.id, rows.map(row => row.id)));
      return;
    }
    // What the family calls each camera (Settings → Ring). In a savepoint: before migration 0089 there's no table.
    const spoken = new Map<string, string | null>();
    try {
      const cameras = await tx.transaction(inner => inner.select({ id: ringCamerasTable.ringDeviceId, spokenName: ringCamerasTable.spokenName })
        .from(ringCamerasTable).where(eq(ringCamerasTable.householdId, householdId)));
      for (const camera of cameras) spoken.set(camera.id, camera.spokenName);
    } catch {
      // Ring's own names, then.
    }
    const devices: BatteryDevice[] = list.devices.map(device => ({
      key: batteryKey(device.id),
      name: cameraName(cameraLabel({ name: device.name, spokenName: spoken.get(device.id) ?? null })),
      kind: device.kind,
      battery: device.battery,
      online: device.online,
    }));
    // The oldest row per camera is its spell; anything else is a stray.
    const byKey = new Map<string, (typeof rows)[number]>();
    const stray: number[] = [];
    for (const row of rows) {
      const key = keyFromGroupKey(row.groupKey);
      if (!key || !parseBatteryDetail(row.detail) || byKey.has(key)) stray.push(row.id);
      else byKey.set(key, row);
    }
    const before = new Map([...byKey].map(([key, row]) => [key, parseBatteryDetail(row.detail)!]));
    const lows = new Map(nextLowBatteries(before, devices).map(low => [low.key, low]));
    const ended = [...byKey].filter(([key]) => !lows.has(key)).map(([, row]) => row.id);
    if (stray.length + ended.length) await tx.delete(householdActivityTable).where(inArray(householdActivityTable.id, [...stray, ...ended]));
    const fresh: LowBattery[] = [];
    for (const low of lows.values()) {
      const row = byKey.get(low.key);
      if (!row) {
        fresh.push(low);
        continue;
      }
      const values = rowValues(low);
      // Kept quietly: a new percent doesn't make the row "new" again on Home.
      if (row.label !== values.actorLabel || row.target !== values.target || row.detail !== values.detail) {
        await tx.update(householdActivityTable).set(values).where(eq(householdActivityTable.id, row.id));
      }
    }
    if (fresh.length) {
      await tx.insert(householdActivityTable).values(fresh.map(low => ({
        householdId,
        kind: RING_BATTERY_KIND,
        actorMemberId: null,
        ...rowValues(low),
        // Nothing to open: what to do is charge it, and Home's "At the door" already shows it.
        link: null,
        audience: "adults",
        groupKey: batteryGroupKey(low.key),
      })));
    }
  });
}

function rowValues(low: LowBattery): { actorLabel: string; target: string | null; detail: string } {
  return { actorLabel: low.name.slice(0, 40), target: cameraNoun(low.name), detail: batteryDetail(low) };
}

/** Ring disconnected: no camera is low any more, and the memory goes too. Never throws. */
export async function clearRingBatteries(householdId: number, ex: Executor = db): Promise<void> {
  written.delete(householdId);
  try {
    await ex.delete(householdActivityTable).where(and(eq(householdActivityTable.householdId, householdId), eq(householdActivityTable.kind, RING_BATTERY_KIND)));
  } catch (err) {
    reportError("clear", reasonOf(err));
  }
}

// ── the background read ──────────────────────────────────────────────────────

const watches = new Map<number, { nextAt: number; waitMs: number }>();

export interface RingBatteryWatchDeps {
  store: RingTokenStore;
  /** Reads Ring's device list (which notes it for everyone). Default: the same GET as the camera list. */
  readDevices?: (householdId: number, store: RingTokenStore) => Promise<unknown>;
  /** Whether Ring is connected (null: no connection). Default: HomeHub's own table. */
  connection?: (householdId: number) => Promise<{ needsReconnect: boolean } | null>;
  ex?: Executor;
}

async function storedConnection(householdId: number): Promise<{ needsReconnect: boolean } | null> {
  const [row] = await db.select({ needsReconnect: ringConnectionsTable.needsReconnect })
    .from(ringConnectionsTable).where(eq(ringConnectionsTable.householdId, householdId)).limit(1);
  return row ?? null;
}

/** For tests. */
export function resetRingBatteryWatch(): void {
  stopListening?.();
  stopListening = null;
  watches.clear();
  written.clear();
  chains.clear();
}

/**
 * For households where a parent wants battery alerts and could get one now:
 * read Ring's device list if nobody has for an hour, then bring the rows in
 * line. Returns what went wrong, as short words for the log. Never throws.
 */
export async function watchRingBatteries(householdIds: Iterable<number>, deps: RingBatteryWatchDeps, now = Date.now()): Promise<{ reads: number; problems: string[] }> {
  const readDevices = deps.readDevices ?? ((id, store) => fetchRingCameraRefs(id, store));
  const connection = deps.connection ?? storedConnection;
  const ex = deps.ex ?? db;
  const problems: string[] = [];
  let reads = 0;
  for (const householdId of householdIds) {
    try {
      if (!lastRingDeviceList(householdId, BATTERY_READ_EVERY_MS, now)) {
        const watch = watches.get(householdId) ?? { nextAt: 0, waitMs: 0 };
        watches.set(householdId, watch);
        if (watch.nextAt > now) continue;
        const info = await connection(householdId);
        if (!info || info.needsReconnect) {
          // Looked at again in an hour. Not connected: nothing is low. Needs reconnecting: the
          // rows stay as Ring last said (the connection alert asks a parent to sign in again).
          watch.nextAt = now + BATTERY_READ_EVERY_MS;
          if (!info) await clearRingBatteries(householdId, ex);
          continue;
        }
        if (!takeBackgroundRingRead(now)) continue;
        reads += 1;
        try {
          await readDevices(householdId, deps.store);
          watch.waitMs = 0;
          watch.nextAt = 0;
        } catch (error) {
          const problem = error instanceof RingError ? error.problem : "unavailable";
          watch.waitMs = problem === "not_connected" || problem === "reconnect" || problem === "rate_limited"
            ? BATTERY_READ_EVERY_MS
            : Math.min(BATTERY_READ_EVERY_MS, watch.waitMs ? watch.waitMs * 2 : BACKOFF_START_MS);
          watch.nextAt = now + watch.waitMs;
          problems.push(problem);
          continue;
        }
      }
      await syncRingBatteries(householdId, ex, now);
    } catch (err) {
      problems.push(reasonOf(err) ?? "unknown");
    }
  }
  return { reads, problems };
}

/** The low cameras of these households, as the push needs them. */
export async function lowRingBatteries(householdIds: number[]): Promise<Array<{ id: number; householdId: number; name: string; detail: string | null; since: number }>> {
  if (householdIds.length === 0) return [];
  const rows = await db.select({
    id: householdActivityTable.id,
    householdId: householdActivityTable.householdId,
    name: householdActivityTable.actorLabel,
    detail: householdActivityTable.detail,
    updatedAt: householdActivityTable.updatedAt,
  }).from(householdActivityTable)
    .where(and(inArray(householdActivityTable.householdId, householdIds), eq(householdActivityTable.kind, RING_BATTERY_KIND)));
  // `since`: when the low spell's row was written, for the morning come-back (lib/comeBackRules.ts).
  return rows.map(({ updatedAt, ...row }) => ({ ...row, name: row.name ?? "", since: updatedAt.getTime() }));
}
