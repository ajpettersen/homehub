// The household's Roborock vacuums for Home (parents only) and for Homie.
//
// Reads go to the vacuum at most every 30 seconds per household, and only
// when someone asks (Home's card while it's open, a question to Homie, a
// command, the kitchen wall screen's pop-up): there is no background polling.
// The wall screen asks for less: status only, at most every 5 minutes while
// nothing is going and every 45 seconds while a vacuum is (readVacuumsForWall). Room names come from the stored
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
  keepRoborockSessionOpen,
  refreshRoborockHome,
  roborockRpc,
  type RoborockLogin,
  type RoborockProblem,
  type StoredVacuum,
} from "./roborockClient";
import { roborockLoginStore, type RoborockLoginStore } from "./roborockConnection";
import { vacuumGoing, wallScreenName, wallVacuumWords, type WallVacuum, type WallVacuumAction, type WallVacuumsAnswer } from "./kioskVacuum";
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
/** The wall screen's pop-up while nothing is going: a reading this old is fine (a scheduled clean shows within about 5 minutes). */
export const WALL_IDLE_READ_MS = 5 * 60_000;
/** While a vacuum is going (cleaning, paused, on its way back, needing help): a reading at most this old. */
export const WALL_ACTIVE_READ_MS = 45_000;
/** Reading that often for at most this long in one go (a vacuum left paused or stuck all day), then every 5 minutes again. */
export const WALL_ACTIVE_FOR_MS = 3 * 60 * 60_000;
/** A reading older than this (Roborock not answering) isn't shown on the wall screen: it could say "cleaning" long after. */
export const WALL_STALE_MS = 10 * 60_000;
/** After a command, the next look reads the vacuum again once it has had this long to change. */
const RECHECK_AFTER_COMMAND_MS = 8_000;
/** And for this long after a command the wall screen reads at the 45-second pace (a start can take a while to show). */
export const WALL_AFTER_COMMAND_MS = 2 * 60_000;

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
  /** The wall screen's status-only read skipped rooms or the clean summary that were due: Home's card reads again. */
  statusOnly?: boolean;
  /** A command was sent: read again from this time on, whatever the cadence (so the wall screen sees it soon too). */
  recheckAt?: number | null;
}

export interface VacuumDeps {
  store: RoborockLoginStore;
  rpc: typeof roborockRpc;
  refreshHome: typeof refreshRoborockHome;
  now: () => number;
  onProblem?: (event: string, problem: string) => void;
  /** Activity items (tests pass a fake). */
  record?: typeof recordActivity;
  /** The wall screen is asking: keep Roborock's connection open between its reads (tests pass a fake). */
  keepSessionOpen?: (householdId: number, forMs: number, now: number) => void;
}

/** Each wall screen ask keeps Roborock's connection open this long (keepRoborockSessionOpen). */
export const WALL_KEEPS_SESSION_MS = 3 * 60_000;

const caches = new Map<number, HouseholdCache>();
const reading = new Map<number, Promise<HouseholdCache>>();
/** The last answer each household got, for voice when a fresh reading is slow (readVacuumsWithin). */
const lastAnswers = new Map<number, VacuumsAnswer>();
/** Homie waits at most this long for a fresh reading, then answers from the last one. */
export const VOICE_READ_DEADLINE_MS = 4_000;
const askedRooms = new Map<string, { at: number; rooms: string[] }>();
/** Since when the wall screen has seen a vacuum going without a break (the 45-second reads stop after 3 hours). */
const wallGoingSince = new Map<number, number>();
/** When a command was last sent from anywhere (voice, the app, the wall screen's buttons). */
const lastCommandAt = new Map<number, number>();

const defaultDeps: VacuumDeps = {
  store: roborockLoginStore,
  rpc: roborockRpc,
  refreshHome: refreshRoborockHome,
  now: () => Date.now(),
  keepSessionOpen: keepRoborockSessionOpen,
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
  wallGoingSince.delete(householdId);
  lastCommandAt.delete(householdId);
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

/**
 * For the kitchen wall screen's pop-up (routes/kioskVacuum.ts): the vacuums
 * that are going, in the few fields it shows; empty when Roborock isn't
 * connected, needs a parent, isn't answering, or nothing is going. From the
 * shared cache, read again (status only) when it's older than 5 minutes, or
 * 45 seconds while a vacuum is going (for at most 3 hours in one go), and a
 * few seconds after any command. Never throws for Roborock's problems.
 */
export async function readVacuumsForWall(householdId: number, deps?: VacuumDeps): Promise<WallVacuumsAnswer> {
  const d = depsOr(deps);
  const stored = await d.store.load(householdId);
  const login = stored?.login;
  if (!stored || stored.needsReconnect || !login) {
    wallGoingSince.delete(householdId);
    return { vacuums: [] };
  }
  // The screen asks every minute (30 s while going): while it does, Roborock's connection stays open between the
  // 5-minute reads instead of reconnecting for each. Three minutes covers a missed ask; at night or with the page
  // hidden the screen stops asking and the connection closes as before.
  d.keepSessionOpen?.(householdId, WALL_KEEPS_SESSION_MS, d.now());
  const cache = await freshCache(householdId, login, stored.version, d, "wall");
  const now = d.now();
  if (cache.status !== "ok") {
    wallGoingSince.delete(householdId);
    return { vacuums: [] };
  }
  const usable = login.vacuums.slice(0, MAX_VACUUMS).filter(isV1);
  const vacuums: WallVacuum[] = [];
  for (const vacuum of usable) {
    const device = cache.devices.get(vacuum.duid);
    if (!device?.answered || !device.readAt || now - device.readAt > WALL_STALE_MS) continue;
    const asked = askedRooms.get(`${householdId}:${vacuum.duid}`);
    const words = wallVacuumWords(device.status, asked && now - asked.at < ASKED_ROOMS_MS ? asked.rooms : []);
    if (!words) continue;
    // One vacuum is "the vacuum"; with more, Roborock's name for each, cleaned (a name that won't clean is "the vacuum" too).
    vacuums.push({ key: vacuumKey(householdId, vacuum.duid), name: usable.length > 1 ? wallScreenName(vacuum.name) : null, ...words });
  }
  if (vacuums.length === 0) wallGoingSince.delete(householdId);
  else if (!wallGoingSince.has(householdId)) wallGoingSince.set(householdId, now);
  return { vacuums };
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

/**
 * How old a reading the wall screen takes: 45 s while a vacuum is going (for
 * at most 3 hours in one go) and for 2 minutes after any command (a clean
 * started by voice or the app shows soon), else 5 minutes. Also 5 minutes
 * while Roborock isn't answering (a stale reading): the client's own back-off
 * still applies underneath, and a reading that old isn't shown anyway.
 */
function wallReadMs(householdId: number, cache: HouseholdCache, now: number): number {
  if (cache.stale) return WALL_IDLE_READ_MS;
  if (now - (lastCommandAt.get(householdId) ?? -Infinity) < WALL_AFTER_COMMAND_MS) return WALL_ACTIVE_READ_MS;
  const going = [...cache.devices.values()].some(device => device.answered && vacuumGoing(device.status));
  const since = wallGoingSince.get(householdId);
  return going && (since === undefined || now - since < WALL_ACTIVE_FOR_MS) ? WALL_ACTIVE_READ_MS : WALL_IDLE_READ_MS;
}

/**
 * The shared reading, read again when it's too old: 30 s for Home's card and
 * Homie ("full", which also reads rooms and the clean summary when they're
 * due), the wall screen's cadence for "wall" (status only). A read already
 * under way is shared, whichever kind.
 */
async function freshCache(householdId: number, login: RoborockLogin, version: Date, d: VacuumDeps, mode: "full" | "wall" = "full"): Promise<HouseholdCache> {
  const cached = caches.get(householdId);
  const now = d.now();
  if (cached && cached.version === version.getTime()) {
    const recheck = cached.recheckAt != null && now >= cached.recheckAt;
    if (mode === "full" && now - cached.at < VACUUM_READ_MS && !cached.statusOnly) return cached;
    if (mode === "wall" && !recheck && now - cached.at < wallReadMs(householdId, cached, now)) return cached;
  }
  const running = reading.get(householdId);
  if (running) return running;
  const read = readAll(householdId, login, version, cached?.version === version.getTime() ? cached : undefined, d, mode === "wall")
    .finally(() => reading.delete(householdId));
  reading.set(householdId, read);
  return read;
}

async function readAll(householdId: number, login: RoborockLogin, version: Date, previous: HouseholdCache | undefined, d: VacuumDeps, statusOnly = false): Promise<HouseholdCache> {
  const now = d.now();
  const devices = new Map(previous?.devices ?? []);
  let status: VacuumsStatus = "ok";
  let stale = false;
  let skipped = false;
  let current = login;
  for (const vacuum of login.vacuums.slice(0, MAX_VACUUMS)) {
    if (!isV1(vacuum)) continue;
    const before = devices.get(vacuum.duid);
    const device: DeviceState = { status: before?.status ?? null, answered: before?.answered ?? false, readAt: before?.readAt ?? null, segments: before?.segments ?? null, lastCleaned: before?.lastCleaned ?? null };
    try {
      device.status = parseVacuumStatus(await d.rpc(householdId, login, vacuum.duid, "get_status"));
      device.answered = true;
      device.readAt = now;
      const roomsDue = !device.segments || now - device.segments.at > SLOW_READ_MS;
      const summaryDue = !device.lastCleaned || now - device.lastCleaned.at > SLOW_READ_MS;
      // The wall screen's read is the status only: it shows neither the room list nor "last cleaned".
      if (statusOnly) skipped ||= roomsDue || summaryDue;
      else {
        if (roomsDue) {
          device.segments = { at: now, list: parseRoomMapping(await d.rpc(householdId, login, vacuum.duid, "get_room_mapping").catch(slowReadFailed)) };
        }
        if (summaryDue) {
          device.lastCleaned = { at: now, value: parseLastCleaned(await d.rpc(householdId, login, vacuum.duid, "get_clean_summary").catch(slowReadFailed), now) };
        }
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
  if (unknown && now - current.roomsReadAt > ROOM_NAMES_MS && statusOnly) skipped = true;
  else if (unknown && now - current.roomsReadAt > ROOM_NAMES_MS) {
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
  const result: HouseholdCache = { at: now, version: version.getTime(), status, stale, devices, statusOnly: skipped, recheckAt: null };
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

/** "resume" is the wall screen's: a paused clean carries on, and it never starts a new one. */
export type VacuumAction = "start" | "pause" | "home" | "rooms" | "resume";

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
  | "rate_limited"
  /** The wall screen's resume, when the vacuum isn't paused in the middle of a clean (nothing is sent). */
  | "not_paused"
  /** The wall screen asked for something its vacuum can't do now (nothing is sent). */
  | "not_now"
  /** The wall screen's allowance (shared with voice) is used up (nothing is sent). */
  | "wall_limited";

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
export function runVacuumCommand(
  householdId: number,
  target: VacuumTarget,
  action: VacuumAction,
  rooms: string[],
  actor: ActivityActor,
  deps?: VacuumDeps,
): Promise<VacuumCommandResult> {
  // One command at a time per household, whoever sends it (voice, the app, the wall screen's buttons): Resume
  // reads the vacuum and then sends, and a Send home landing in between would otherwise turn a whole-house
  // Resume (app_start) into a fresh clean (security review). Taps on the vacuum or Roborock's app can't be covered.
  const previous = commandQueue.get(householdId) ?? Promise.resolve();
  const run = previous.catch(() => {}).then(() => runVacuumCommandNow(householdId, target, action, rooms, actor, deps));
  const tail = run.catch(() => {});
  commandQueue.set(householdId, tail);
  void tail.then(() => { if (commandQueue.get(householdId) === tail) commandQueue.delete(householdId); });
  return run;
}

/** HomeHub's commands, one after another per household (runVacuumCommand). */
const commandQueue = new Map<number, Promise<unknown>>();

async function runVacuumCommandNow(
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
    } else if (action === "resume") {
      // The wall screen's Resume: always read afresh, so an old reading can never turn into a new clean.
      // Only a clean paused part-way carries on, the way the app's play button does it; anything else sends nothing.
      const status = parseVacuumStatus(await d.rpc(householdId, login, vacuum.duid, "get_status"));
      const kind = status?.state === 10 ? status.inCleaning : null;
      if (kind !== 1 && kind !== 2 && kind !== 3) return { ok: false, problem: "not_paused" };
      method = kind === 3 ? "resume_segment_clean" : kind === 2 ? "resume_zoned_clean" : "app_start";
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
    if (entry) {
      entry.at = Math.min(entry.at, d.now() - VACUUM_READ_MS + RECHECK_AFTER_COMMAND_MS);
      entry.recheckAt = d.now() + RECHECK_AFTER_COMMAND_MS;
    }
    lastCommandAt.set(householdId, d.now());
    const onlyOne = login.vacuums.filter(isV1).length <= 1;
    await (d.record ?? recordActivity)({
      householdId,
      kind: action === "pause" ? "vacuum.paused" : action === "home" ? "vacuum.sent_home" : action === "resume" ? "vacuum.resumed" : "vacuum.started",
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

/**
 * The kitchen wall screen's buttons (routes/kioskVacuum.ts): Pause, Resume and
 * Send home, by the vacuum's key, only when the wall screen's reading says
 * that's what it can do now (the pop-up's buttons), as the "Wall screen" in
 * Activity. Resume reads the vacuum again first and only carries on a paused
 * clean. The wall screen's allowance (`take`, takeWallVacuumCommand: shared
 * with voice) is spent only once the tap is one the vacuum can do now, so a
 * stale card or a made-up key can't use up voice's (security review).
 */
export async function runWallVacuumCommand(householdId: number, key: string, action: WallVacuumAction, actor: ActivityActor, take: () => boolean, deps?: VacuumDeps): Promise<VacuumCommandResult> {
  const shown = await readVacuumsForWall(householdId, deps);
  const vacuum = shown.vacuums.find(item => item.key === key);
  if (!vacuum || !vacuum.can.includes(action)) return { ok: false, problem: "not_now" };
  if (!take()) return { ok: false, problem: "wall_limited" };
  return runVacuumCommand(householdId, { key }, action, [], actor, deps);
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

/** From the wall screen (Homie and the pop-up's buttons, one allowance): 4 a minute and 20 a day per household. */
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
  wallGoingSince.clear();
  lastCommandAt.clear();
  commandQueue.clear();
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
