// The household's Roborock vacuums for Home (parents only) and for Homie.
//
// Reads go to the vacuum at most every 30 seconds per household, and only
// when someone asks (Home's card while it's open, a question to Homie, a
// command): there is no background polling. Room names come from the stored
// login (the home's room list), matched to the vacuum's rooms
// (get_room_mapping). Never the map.
//
// Commands are start (or carry on with a paused room clean), pause, back to
// the dock, and clean rooms; see VACUUM_COMMANDS in lib/roborockProtocol.ts.
// Every one is an adults-only Activity item.
//
// Logs: outcome codes, counts and milliseconds only. Never the vacuum's id,
// key, name or room names.

import { createHmac } from "node:crypto";
import { recordActivity, type ActivityActor } from "./householdActivity";
import {
  RoborockError,
  forgetRoborockSession,
  isV1,
  refreshRoborockHome,
  roborockRpc,
  type RoborockLogin,
  type RoborockProblem,
  type StoredVacuum,
} from "./roborockClient";
import { roborockLoginStore, type RoborockLoginStore } from "./roborockConnection";
import type { VacuumMethod } from "./roborockProtocol";
import {
  describeVacuum,
  parseLastCleaned,
  parseRoomMapping,
  parseVacuumStatus,
  roomList,
  type VacuumPhase,
  type VacuumStatus,
} from "./vacuumState";

/** Status is read at most this often per household. */
export const VACUUM_READ_MS = 30_000;
/** Room lists and "last cleaned" change rarely. */
const SLOW_READ_MS = 10 * 60_000;
/** Unknown rooms on a vacuum make HomeHub read the home's room names again, at most this often. */
const ROOM_NAMES_MS = 60 * 60_000;
/** The last good reading is shown (marked old) for this long when Roborock doesn't answer. */
const KEEP_STALE_MS = 60 * 60_000;
/** "Cleaning the kitchen": the rooms HomeHub last asked for, while that clean can still be going. */
const ASKED_ROOMS_MS = 3 * 60 * 60_000;
export const MAX_VACUUMS = 4;

export interface VacuumCard {
  /** An HMAC of the vacuum's id (SESSION_SECRET): the page names a vacuum by this, never its id. */
  key: string;
  name: string;
  model: string | null;
  /** False for models HomeHub can't talk to yet (not Roborock's "1.0" protocol). */
  supported: boolean;
  phase: VacuumPhase;
  text: string;
  needsHelp: boolean;
  battery: number | null;
  lastCleanedAt: string | null;
  /** Room names this vacuum knows, for "Clean a room". */
  rooms: string[];
  readAt: string | null;
}

export type VacuumsStatus = "not_connected" | "reconnect" | "ok" | "unavailable";

export interface VacuumsAnswer {
  status: VacuumsStatus;
  vacuums: VacuumCard[];
  /** The readings are older than usual: Roborock didn't answer just now. */
  stale: boolean;
}

interface DeviceState {
  status: VacuumStatus | null;
  answered: boolean;
  readAt: number | null;
  segments: { at: number; list: Array<{ segment: number; roomId: string }> } | null;
  lastCleaned: { at: number; value: number | null } | null;
}

interface HouseholdCache {
  at: number;
  /** The stored login's version this cache was read with. */
  version: number;
  status: VacuumsStatus;
  stale: boolean;
  devices: Map<string, DeviceState>;
}

export interface VacuumDeps {
  store: RoborockLoginStore;
  rpc: typeof roborockRpc;
  refreshHome: typeof refreshRoborockHome;
  now: () => number;
  onProblem?: (event: string, problem: string) => void;
  /** Activity items (tests pass a fake). */
  record?: typeof recordActivity;
}

const caches = new Map<number, HouseholdCache>();
const reading = new Map<number, Promise<HouseholdCache>>();
/** The last answer each household got, for voice when a fresh reading is slow (readVacuumsWithin). */
const lastAnswers = new Map<number, VacuumsAnswer>();
/** Homie waits at most this long for a fresh reading, then answers from the last one. */
export const VOICE_READ_DEADLINE_MS = 4_000;
const askedRooms = new Map<string, { at: number; rooms: string[] }>();

const defaultDeps: VacuumDeps = {
  store: roborockLoginStore,
  rpc: roborockRpc,
  refreshHome: refreshRoborockHome,
  now: () => Date.now(),
  // A problem code only: never ids, names or rooms.
  // Loaded when first needed, so pure tests of this file don't start the logger.
  onProblem: (event, problem) => void import("./logger").then(({ logger }) => logger.warn({ event, problem }, "Roborock vacuum")),
};
function depsOr(deps?: VacuumDeps): VacuumDeps {
  return deps ?? defaultDeps;
}

/** Drops what's cached (disconnect, reconnect). */
export function forgetVacuums(householdId: number): void {
  caches.delete(householdId);
  lastAnswers.delete(householdId);
  voiceInfo.delete(householdId);
  reading.delete(householdId);
  for (const key of askedRooms.keys()) if (key.startsWith(`${householdId}:`)) askedRooms.delete(key);
  forgetRoborockSession(householdId);
}

export function vacuumKey(householdId: number, duid: string): string {
  const secret = process.env.SESSION_SECRET?.trim() || "homehub-vacuum-dev";
  return createHmac("sha256", secret).update(`vacuum-key-v1:${householdId}:${duid}`).digest("base64url").slice(0, 22);
}

function roomNamesFor(login: RoborockLogin, device: DeviceState | undefined): string[] {
  const names = new Map(login.rooms.map(room => [room.id, room.name]));
  const out: string[] = [];
  for (const { roomId } of device?.segments?.list ?? []) {
    const name = names.get(roomId);
    if (name && !out.some(existing => existing.toLowerCase() === name.toLowerCase())) out.push(name);
  }
  return out;
}

function cardOf(householdId: number, login: RoborockLogin, vacuum: StoredVacuum, device: DeviceState | undefined, now: number): VacuumCard {
  const supported = isV1(vacuum);
  const asked = askedRooms.get(`${householdId}:${vacuum.duid}`);
  const words = !supported
    ? { phase: "unknown" as const, text: "This model isn't supported yet", needsHelp: false }
    : !device || device.readAt === null
      ? { phase: "unknown" as const, text: "Couldn't reach it", needsHelp: false }
      : describeVacuum(device.status, { online: device.answered, rooms: asked && now - asked.at < ASKED_ROOMS_MS ? asked.rooms : undefined });
  const lastCleaned = device?.lastCleaned?.value ?? null;
  return {
    key: vacuumKey(householdId, vacuum.duid),
    name: vacuum.name,
    model: vacuum.model,
    supported,
    phase: words.phase,
    text: !device?.answered && device?.readAt ? "Not answering" : words.text,
    needsHelp: words.needsHelp,
    battery: device?.answered ? device.status?.battery ?? null : null,
    lastCleanedAt: lastCleaned ? new Date(lastCleaned).toISOString() : null,
    rooms: roomNamesFor(login, device),
    readAt: device?.readAt ? new Date(device.readAt).toISOString() : null,
  };
}

/** The household's vacuums, read from the vacuums if the last reading is older than 30 s. Never throws for Roborock's problems. */
export async function readVacuums(householdId: number, deps?: VacuumDeps): Promise<VacuumsAnswer> {
  const d = depsOr(deps);
  const stored = await d.store.load(householdId);
  if (!stored) return { status: "not_connected", vacuums: [], stale: false };
  const login = stored.login;
  if (stored.needsReconnect || !login) return { status: "reconnect", vacuums: login ? login.vacuums.slice(0, MAX_VACUUMS).map(v => cardOf(householdId, login, v, undefined, d.now())) : [], stale: false };
  const cache = await freshCache(householdId, login, stored.version, d);
  const now = d.now();
  if (cache.status === "reconnect") {
    lastAnswers.delete(householdId);
    return { status: "reconnect", vacuums: [], stale: false };
  }
  const answer: VacuumsAnswer = {
    status: cache.status,
    vacuums: login.vacuums.slice(0, MAX_VACUUMS).map(vacuum => cardOf(householdId, login, vacuum, cache.devices.get(vacuum.duid), now)),
    stale: cache.stale,
  };
  if (answer.status === "ok") lastAnswers.set(householdId, answer);
  return answer;
}

/**
 * For Homie: a fresh reading if it comes within `ms`, else the last one,
 * marked stale (each card's `readAt` says how old), so a slow Roborock never
 * holds up an answer. The slow reading carries on and fills the cache.
 */
export async function readVacuumsWithin(householdId: number, ms = VOICE_READ_DEADLINE_MS, deps?: VacuumDeps): Promise<VacuumsAnswer> {
  const fresh = readVacuums(householdId, deps);
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<null>(resolve => {
    timer = setTimeout(() => resolve(null), ms);
  });
  try {
    const first = await Promise.race([fresh, late]);
    if (first) return first;
  } finally {
    clearTimeout(timer);
  }
  fresh.catch(() => {});
  const last = lastAnswers.get(householdId);
  return last ? { ...last, stale: true } : { status: "unavailable", vacuums: [], stale: true };
}

async function freshCache(householdId: number, login: RoborockLogin, version: Date, d: VacuumDeps): Promise<HouseholdCache> {
  const cached = caches.get(householdId);
  if (cached && cached.version === version.getTime() && d.now() - cached.at < VACUUM_READ_MS) return cached;
  const running = reading.get(householdId);
  if (running) return running;
  const read = readAll(householdId, login, version, cached?.version === version.getTime() ? cached : undefined, d)
    .finally(() => reading.delete(householdId));
  reading.set(householdId, read);
  return read;
}

async function readAll(householdId: number, login: RoborockLogin, version: Date, previous: HouseholdCache | undefined, d: VacuumDeps): Promise<HouseholdCache> {
  const now = d.now();
  const devices = new Map(previous?.devices ?? []);
  let status: VacuumsStatus = "ok";
  let stale = false;
  let current = login;
  for (const vacuum of login.vacuums.slice(0, MAX_VACUUMS)) {
    if (!isV1(vacuum)) continue;
    const before = devices.get(vacuum.duid);
    const device: DeviceState = { status: before?.status ?? null, answered: before?.answered ?? false, readAt: before?.readAt ?? null, segments: before?.segments ?? null, lastCleaned: before?.lastCleaned ?? null };
    try {
      device.status = parseVacuumStatus(await d.rpc(householdId, login, vacuum.duid, "get_status"));
      device.answered = true;
      device.readAt = now;
      if (!device.segments || now - device.segments.at > SLOW_READ_MS) {
        device.segments = { at: now, list: parseRoomMapping(await d.rpc(householdId, login, vacuum.duid, "get_room_mapping").catch(slowReadFailed)) };
      }
      if (!device.lastCleaned || now - device.lastCleaned.at > SLOW_READ_MS) {
        device.lastCleaned = { at: now, value: parseLastCleaned(await d.rpc(householdId, login, vacuum.duid, "get_clean_summary").catch(slowReadFailed), now) };
      }
    } catch (err) {
      const problem = err instanceof RoborockError ? err.problem : "unavailable";
      d.onProblem?.("read", problem);
      if (problem === "refused") {
        await d.store.markNeedsReconnect(householdId, version).catch(() => {});
        forgetRoborockSession(householdId);
        const result: HouseholdCache = { at: now, version: version.getTime(), status: "reconnect", stale: false, devices: new Map() };
        caches.set(householdId, result);
        return result;
      }
      if (problem === "no_answer") {
        device.answered = false;
        device.readAt = now;
      } else {
        // Roborock (not the vacuum) didn't answer: keep the last reading a while, marked old.
        stale = true;
        if (!before?.readAt || now - before.readAt > KEEP_STALE_MS) status = "unavailable";
        devices.set(vacuum.duid, device);
        break;
      }
    }
    devices.set(vacuum.duid, device);
  }

  // A room the vacuum knows but HomeHub has no name for: read the home's room names again (rarely).
  const known = new Set(current.rooms.map(room => room.id));
  const unknown = [...devices.values()].some(device => device.segments?.list.some(item => !known.has(item.roomId)));
  if (unknown && now - current.roomsReadAt > ROOM_NAMES_MS) {
    try {
      current = await d.refreshHome(householdId, current);
      await d.store.update(householdId, current, version);
    } catch (err) {
      const problem = err instanceof RoborockError ? err.problem : "unavailable";
      d.onProblem?.("rooms", problem);
      if (problem === "refused") {
        await d.store.markNeedsReconnect(householdId, version).catch(() => {});
        forgetRoborockSession(householdId);
        status = "reconnect";
      }
    }
  }
  const result: HouseholdCache = { at: now, version: version.getTime(), status, stale, devices };
  caches.set(householdId, result);
  return result;
}

/** A room list or summary the vacuum won't give (an older model) is just empty. */
function slowReadFailed(err: unknown): null {
  if (err instanceof RoborockError && (err.problem === "vacuum_refused" || err.problem === "not_supported")) return null;
  throw err;
}

// ---------------------------------------------------------------------------
// Commands

export type VacuumAction = "start" | "pause" | "home" | "rooms";

export type VacuumCommandProblem =
  | "not_connected"
  | "reconnect"
  /** No vacuum matches (or there are none). */
  | "no_vacuum"
  /** Several vacuums and none named. */
  | "which_vacuum"
  /** A room this vacuum doesn't know. */
  | "unknown_room"
  | "not_supported"
  | "no_answer"
  | "vacuum_refused"
  | "unavailable"
  | "rate_limited";

export type VacuumCommandResult =
  | { ok: true; action: VacuumAction; name: string; rooms: string[]; onlyOne: boolean }
  | { ok: false; problem: VacuumCommandProblem; names?: string[]; rooms?: string[] };

export interface VacuumTarget {
  /** From the app: the card's key. */
  key?: string | null;
  /** By voice: a vacuum's name as said, or null for "the vacuum". */
  name?: string | null;
}

function pickVacuum(householdId: number, login: RoborockLogin, target: VacuumTarget): { vacuum: StoredVacuum } | { problem: VacuumCommandProblem; names?: string[] } {
  const all = login.vacuums.slice(0, MAX_VACUUMS);
  if (target.key) {
    const found = all.find(vacuum => vacuumKey(householdId, vacuum.duid) === target.key);
    return found ? { vacuum: found } : { problem: "no_vacuum" };
  }
  const said = target.name?.trim().toLowerCase();
  if (said) {
    const found = all.find(vacuum => vacuum.name.toLowerCase() === said);
    if (found) return { vacuum: found };
  }
  const usable = all.filter(isV1);
  if (usable.length === 1) return { vacuum: usable[0] };
  if (all.length === 0) return { problem: "no_vacuum" };
  if (usable.length === 0) return { problem: "not_supported" };
  return { problem: "which_vacuum", names: usable.map(vacuum => vacuum.name) };
}

/**
 * Runs one command on one vacuum. `rooms` are room names (as the vacuum's
 * card lists them) for "rooms". Records an adults-only Activity item when it
 * worked. Never throws for Roborock's problems.
 */
export async function runVacuumCommand(
  householdId: number,
  target: VacuumTarget,
  action: VacuumAction,
  rooms: string[],
  actor: ActivityActor,
  deps?: VacuumDeps,
): Promise<VacuumCommandResult> {
  const d = depsOr(deps);
  const stored = await d.store.load(householdId);
  if (!stored) return { ok: false, problem: "not_connected" };
  if (stored.needsReconnect || !stored.login) return { ok: false, problem: "reconnect" };
  const login = stored.login;
  const picked = pickVacuum(householdId, login, target);
  if ("problem" in picked) return { ok: false, problem: picked.problem, names: picked.names };
  const vacuum = picked.vacuum;
  if (!isV1(vacuum)) return { ok: false, problem: "not_supported" };

  try {
    let method: VacuumMethod;
    let params: unknown[] = [];
    let named: string[] = [];
    const cache = caches.get(householdId);
    if (action === "rooms") {
      // The vacuum's own room list, by name. Read it if it isn't cached.
      let device = cache?.version === stored.version.getTime() ? cache.devices.get(vacuum.duid) : undefined;
      if (!device?.segments) {
        const list = parseRoomMapping(await d.rpc(householdId, login, vacuum.duid, "get_room_mapping"));
        device = { status: device?.status ?? null, answered: true, readAt: device?.readAt ?? null, segments: { at: d.now(), list }, lastCleaned: device?.lastCleaned ?? null };
      }
      const names = new Map(login.rooms.map(room => [room.id, room.name]));
      const segments: number[] = [];
      for (const wanted of rooms.slice(0, 8)) {
        const match = device.segments!.list.find(item => names.get(item.roomId)?.toLowerCase() === wanted.trim().toLowerCase());
        if (!match) return { ok: false, problem: "unknown_room", rooms: roomNamesFor(login, device) };
        if (!segments.includes(match.segment)) {
          segments.push(match.segment);
          named.push(names.get(match.roomId)!);
        }
      }
      if (segments.length === 0) return { ok: false, problem: "unknown_room", rooms: roomNamesFor(login, device) };
      method = "app_segment_clean";
      params = [{ segments }];
    } else if (action === "start") {
      // Start after a pause carries on with what was paused (rooms or zones), as the app does.
      const fresh = cache?.devices.get(vacuum.duid);
      const status = fresh?.readAt && d.now() - fresh.readAt < 2 * 60_000 && fresh.status
        ? fresh.status
        : parseVacuumStatus(await d.rpc(householdId, login, vacuum.duid, "get_status"));
      const paused = status?.state === 10;
      method = paused && status?.inCleaning === 3 ? "resume_segment_clean" : paused && status?.inCleaning === 2 ? "resume_zoned_clean" : "app_start";
      if (method === "resume_segment_clean") named = askedRooms.get(`${householdId}:${vacuum.duid}`)?.rooms ?? [];
    } else if (action === "pause") {
      method = "app_pause";
    } else {
      method = "app_charge";
    }
    await d.rpc(householdId, login, vacuum.duid, method, params);
    if (action === "rooms") askedRooms.set(`${householdId}:${vacuum.duid}`, { at: d.now(), rooms: named });
    if (action === "start" && method === "app_start") askedRooms.delete(`${householdId}:${vacuum.duid}`);
    // The next look reads it again soon, once it has had a moment to change.
    const entry = caches.get(householdId);
    if (entry) entry.at = Math.min(entry.at, d.now() - VACUUM_READ_MS + 8_000);
    const onlyOne = login.vacuums.filter(isV1).length <= 1;
    await (d.record ?? recordActivity)({
      householdId,
      kind: action === "pause" ? "vacuum.paused" : action === "home" ? "vacuum.sent_home" : "vacuum.started",
      actor,
      target: named.length ? roomList(named) : null,
      detail: onlyOne ? null : vacuum.name,
      groupKey: `${action}:${vacuumKey(householdId, vacuum.duid)}`,
    });
    return { ok: true, action, name: vacuum.name, rooms: named, onlyOne };
  } catch (err) {
    const problem: RoborockProblem = err instanceof RoborockError ? err.problem : "unavailable";
    d.onProblem?.(`command_${action}`, problem);
    if (problem === "refused") {
      await d.store.markNeedsReconnect(householdId, stored.version).catch(() => {});
      forgetVacuums(householdId);
      return { ok: false, problem: "reconnect" };
    }
    if (problem === "no_answer" || problem === "vacuum_refused" || problem === "not_supported" || problem === "rate_limited") return { ok: false, problem };
    return { ok: false, problem: "unavailable" };
  }
}

// ---------------------------------------------------------------------------
// Limits on commands (in memory)

class CommandWindow {
  private times = new Map<number, number[]>();
  constructor(private readonly limits: Array<{ ms: number; max: number }>) {}
  take(householdId: number, now: number): boolean {
    const longest = Math.max(...this.limits.map(limit => limit.ms));
    const times = (this.times.get(householdId) ?? []).filter(time => time > now - longest);
    if (this.limits.some(limit => times.filter(time => time > now - limit.ms).length >= limit.max)) {
      this.times.set(householdId, times);
      return false;
    }
    times.push(now);
    this.times.set(householdId, times);
    return true;
  }
  reset(): void {
    this.times.clear();
  }
}

/** From the wall screen (Homie): 4 a minute and 20 a day per household. */
export const WALL_VACUUM_LIMITS = [{ ms: 60_000, max: 4 }, { ms: 24 * 60 * 60_000, max: 20 }];
/** From the signed-in app: generous, just a guard against a stuck button. */
export const APP_VACUUM_LIMITS = [{ ms: 60_000, max: 10 }, { ms: 24 * 60 * 60_000, max: 200 }];
const wallWindow = new CommandWindow(WALL_VACUUM_LIMITS);
const appWindow = new CommandWindow(APP_VACUUM_LIMITS);

export function takeWallVacuumCommand(householdId: number, now = Date.now()): boolean {
  return wallWindow.take(householdId, now);
}
export function takeAppVacuumCommand(householdId: number, now = Date.now()): boolean {
  return appWindow.take(householdId, now);
}

/** Tests only. */
export function resetVacuums(): void {
  caches.clear();
  lastAnswers.clear();
  voiceInfo.clear();
  reading.clear();
  askedRooms.clear();
  wallWindow.reset();
  appWindow.reset();
}

// ---------------------------------------------------------------------------
// For Homie: names and rooms only, from what HomeHub already has (never a call to Roborock).

const VOICE_INFO_MS = 60_000;
const voiceInfo = new Map<number, { at: number; vacuums: Array<{ name: string; rooms: string[] }> }>();

/** The household's vacuums by name, with the rooms each knows (all the home's rooms until it has said). */
export async function vacuumVoiceInfo(householdId: number, deps?: VacuumDeps): Promise<Array<{ name: string; rooms: string[] }>> {
  const d = depsOr(deps);
  const cached = voiceInfo.get(householdId);
  if (cached && d.now() - cached.at < VOICE_INFO_MS) return cached.vacuums;
  let vacuums: Array<{ name: string; rooms: string[] }> = [];
  try {
    const stored = await d.store.load(householdId);
    const login = stored?.login;
    if (login) {
      const cache = caches.get(householdId);
      vacuums = login.vacuums.slice(0, MAX_VACUUMS).filter(isV1).map(vacuum => {
        const known = roomNamesFor(login, cache?.devices.get(vacuum.duid));
        return { name: vacuum.name, rooms: known.length ? known : login.rooms.map(room => room.name).slice(0, 40) };
      });
    }
  } catch {
    // Before migration 0139, or the database hiccuped: no vacuum for this request.
    vacuums = [];
  }
  voiceInfo.set(householdId, { at: d.now(), vacuums });
  return vacuums;
}
