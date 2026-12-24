// Ring's own push notifications, so a ring or motion reaches the wall screen,
// Home and parents' phones within seconds, not on the next history read.
//
// For each household with a working Ring login: register with Google's push
// service (lib/ringPushClient.ts: a fresh registration on every start,
// nothing stored), keep one connection open to receive, and tell Ring the
// token (lib/ringClient.ts tellRingPushToken: one PATCH, the one python-ring-
// doorbell and ring-client-api send). Ring then sends this login every alert
// it sends the family's phones: rings and motion at every camera on the
// account (the cabin's included) and whatever else Ring pushes (alarm modes,
// intercom, device notices). Each message is decrypted here; a ring or motion
// keeps only a keyed hash of the camera's id, Ring's name for it, the kind and
// the time (lib/ringDoorEvents.ts, memory only, about a day); everything else
// is dropped at once and never logged.
//
// One server holds it: a Postgres session advisory lock, held on its own
// connection for as long as this server listens. During a deploy's overlap
// the new server waits until the old one's connection closes, so two servers
// never register or tell Ring two tokens at once. If the lock's connection
// drops, every listener here stops before another server can take over.
//
// Unofficial, like the rest of Ring. Failures back off and are logged with a
// short reason only (never a message, token or key). Nothing here signs in:
// a refused Ring login stops the listener until a parent reconnects, exactly
// like the reads. Off outside production unless RING_PUSH=on (so a dev server
// never registers against the family's real account); RING_PUSH=off turns it
// off in production.

import { RingError, onRingSessionRegistered } from "./ringClient";
import { PushError, type McsHandlers, type PushCredentials } from "./ringPushClient";
import { parseRingPush, type RingPushEvent } from "./ringPushEvents";
import { noteDoorEvent } from "./ringDoorEvents";
import { lastRingDeviceList } from "./ringDeviceList";
import { deviceKey } from "./ringDeviceKey";

export const TICK_MS = 60_000;
export const LOCK_RETRY_MS = 15_000;
export const MAX_LISTENERS = 20;
const REGISTER_BACKOFF_START_MS = 2 * 60_000;
const REGISTER_BACKOFF_MAX_MS = 6 * 60 * 60_000;
const CONNECT_BACKOFF_START_MS = 5_000;
const CONNECT_BACKOFF_MAX_MS = 5 * 60_000;
/** A connection that stayed up this long resets its back-off. */
const STABLE_MS = 10 * 60_000;
const TELL_BACKOFF_START_MS = 60_000;
const TELL_BACKOFF_MAX_MS = 30 * 60_000;
/** Ring is told the token again this often anyway (python-ring-doorbell does every 12 hours). */
const TELL_AGAIN_MS = 12 * 60 * 60_000;
/** After a new Ring session, tell it again after this pause (and never twice inside TELL_MIN_GAP_MS). */
const TELL_AFTER_SESSION_MS = 5_000;
const TELL_MIN_GAP_MS = 60_000;
/** Push missed a ring the doorbell's history shows: the doorbell is read again for this long (doubling to a day). */
const MISSED_START_MS = 60 * 60_000;
const MISSED_MAX_MS = 24 * 60 * 60_000;

export interface PushLog {
  info(data: object, message: string): void;
  warn(data: object, message: string): void;
}

/** What the listener needs from the outside, so tests can run it against fakes. */
export interface PushDeps {
  /** Households with a working Ring login. */
  households(): Promise<number[]>;
  register(): Promise<PushCredentials>;
  connect(credentials: PushCredentials, handlers: McsHandlers, memory: { unacknowledged: string[]; seen: string[] }): { start(): void; stop(): void };
  tellRing(householdId: number, token: string): Promise<void>;
  lock: PushLock;
  now(): number;
}

export interface PushLock {
  /** True when this server holds it (now or already). */
  acquire(): Promise<boolean>;
  /** False when the held lock's connection is gone (then it is no longer held). */
  healthy(): Promise<boolean>;
  release(): void;
  /** Called when the lock's connection drops on its own. */
  onLost(handler: () => void): void;
}

interface Listener {
  householdId: number;
  stopped: boolean;
  busy: boolean;
  /** advance() was asked for while it ran: run it again after. */
  again: boolean;
  credentials: PushCredentials | null;
  registeredAt: number;
  connection: { start(): void; stop(): void } | null;
  ready: boolean;
  readyAt: number;
  told: boolean;
  toldAt: number;
  /** A new Ring session: tell Ring again from this time (0 = not asked), asked at tellAskedAt. */
  tellAgainAt: number;
  tellAskedAt: number;
  /** Doorbells whose rings push has delivered on this registration (key → when), so their history needn't be read every minute. */
  dingsFrom: Map<string, number>;
  /** Push missed a ring from these doorbells: read their history again until then. */
  missedUntil: Map<string, { until: number; waitMs: number }>;
  heardAt: number;
  nextAt: number;
  registerWaitMs: number;
  connectWaitMs: number;
  tellWaitMs: number;
  timer: NodeJS.Timeout | null;
  memory: { unacknowledged: string[]; seen: string[] };
  counts: { rings: number; motion: number; other: number; dropped: number };
}

const listeners = new Map<number, Listener>();
let deps: PushDeps | null = null;
let log: PushLog = { info: () => undefined, warn: () => undefined };
let holding = false;
let ticking = false;
let tickTimer: NodeJS.Timeout | null = null;
let countsTimer: NodeJS.Timeout | null = null;
let stopSessionHook: (() => void) | null = null;

/** Whether push may run here at all (see the top of this file). */
export function ringPushEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  const value = env.RING_PUSH?.trim().toLowerCase();
  if (env.NODE_ENV === "production") return value !== "off";
  return value === "on";
}

function waitFor(current: number, start: number, max: number): number {
  return Math.min(max, current ? current * 2 : start);
}

function schedule(listener: Listener, ms: number): void {
  if (listener.stopped) return;
  if (listener.timer) clearTimeout(listener.timer);
  listener.timer = setTimeout(() => {
    listener.timer = null;
    void advance(listener);
  }, Math.max(0, ms));
  listener.timer.unref?.();
}

function newListener(householdId: number): Listener {
  return {
    householdId, stopped: false, busy: false, again: false, credentials: null, registeredAt: 0, connection: null, ready: false, readyAt: 0,
    told: false, toldAt: 0, tellAgainAt: 0, tellAskedAt: 0, dingsFrom: new Map(), missedUntil: new Map(), heardAt: 0, nextAt: 0,
    registerWaitMs: 0, connectWaitMs: 0, tellWaitMs: 0, timer: null, memory: { unacknowledged: [], seen: [] },
    counts: { rings: 0, motion: 0, other: 0, dropped: 0 },
  };
}

function stopListener(listener: Listener): void {
  listener.stopped = true;
  if (listener.timer) clearTimeout(listener.timer);
  listener.timer = null;
  listener.connection?.stop();
  listener.connection = null;
  listener.ready = false;
  listener.credentials = null;
  if (listeners.get(listener.householdId) === listener) listeners.delete(listener.householdId);
}

function stopAll(): void {
  for (const listener of [...listeners.values()]) stopListener(listener);
}

/** One step forward: register, connect, tell Ring. Each waits out its own back-off. */
async function advance(listener: Listener): Promise<void> {
  if (listener.busy) {
    listener.again = true;
    return;
  }
  if (!deps || listener.stopped || !holding) return;
  const using = deps;
  const now = using.now();
  if (listener.nextAt > now) {
    schedule(listener, listener.nextAt - now);
    return;
  }
  listener.busy = true;
  try {
    if (!listener.credentials) {
      try {
        listener.credentials = await using.register();
      } catch (error) {
        listener.registerWaitMs = waitFor(listener.registerWaitMs, REGISTER_BACKOFF_START_MS, REGISTER_BACKOFF_MAX_MS);
        listener.nextAt = using.now() + listener.registerWaitMs;
        log.warn({
          event: "register_failed",
          step: error instanceof PushError ? error.step : "unknown",
          reason: error instanceof PushError ? error.reason : "unknown",
          waitMin: Math.round(listener.registerWaitMs / 60_000),
        }, "Ring push");
        schedule(listener, listener.registerWaitMs);
        return;
      }
      if (listener.stopped) return;
      listener.registeredAt = using.now();
      listener.registerWaitMs = 0;
      listener.memory = { unacknowledged: [], seen: [] };
      listener.told = false;
      listener.dingsFrom.clear();
      listener.heardAt = 0;
    }
    if (!listener.connection) {
      open(listener, using);
      return;
    }
    if (!listener.ready) return;
    const tellDue = !listener.told || (listener.tellAgainAt > 0 && listener.tellAgainAt <= now) || now - listener.toldAt >= TELL_AGAIN_MS;
    if (!tellDue) {
      if (listener.tellAgainAt > now) schedule(listener, listener.tellAgainAt - now);
      return;
    }
    const credentials = listener.credentials;
    const startedAt = using.now();
    try {
      await using.tellRing(listener.householdId, credentials.token);
    } catch (error) {
      const problem = error instanceof RingError ? error.problem : "unavailable";
      if (problem === "not_connected" || problem === "reconnect") {
        // Ring refused the login (or it's gone): nothing more is sent until a parent reconnects.
        log.warn({ event: "stopped", reason: problem }, "Ring push");
        stopListener(listener);
        return;
      }
      listener.tellWaitMs = waitFor(listener.tellWaitMs, TELL_BACKOFF_START_MS, TELL_BACKOFF_MAX_MS);
      listener.nextAt = using.now() + listener.tellWaitMs;
      log.warn({ event: "tell_failed", reason: problem, waitMin: Math.round(listener.tellWaitMs / 60_000) }, "Ring push");
      schedule(listener, listener.tellWaitMs);
      return;
    }
    if (listener.stopped || listener.credentials !== credentials) return;
    const first = !listener.told;
    listener.told = true;
    listener.toldAt = using.now();
    // A session Ring made while this was on its way may not have the token yet: that ask stays.
    if (listener.tellAskedAt <= startedAt) listener.tellAgainAt = 0;
    listener.tellWaitMs = 0;
    if (first) log.info({ event: "listening", ms: listener.toldAt - listener.registeredAt }, "Ring push");
  } finally {
    listener.busy = false;
    if (listener.again && !listener.stopped) {
      listener.again = false;
      schedule(listener, 0);
    }
  }
}

function open(listener: Listener, using: PushDeps): void {
  const credentials = listener.credentials;
  if (!credentials) return;
  let connection: { start(): void; stop(): void } | null = null;
  const current = () => !listener.stopped && connection !== null && listener.connection === connection;
  const handlers: McsHandlers = {
    onReady: () => {
      if (!current()) return;
      listener.ready = true;
      listener.readyAt = using.now();
      // On the next turn: this can arrive while advance() is still running.
      schedule(listener, 0);
    },
    onMessage: message => {
      if (current()) heard(listener, message, using.now());
    },
    onDropped: () => {
      if (current()) listener.counts.dropped += 1;
    },
    onClose: (reason, refused) => {
      if (!current()) return;
      const now = using.now();
      const upMs = listener.ready ? now - listener.readyAt : 0;
      listener.connection = null;
      listener.ready = false;
      if (refused) {
        // Google turned this registration down: a new one, after a pause.
        listener.credentials = null;
        listener.told = false;
        listener.registerWaitMs = waitFor(listener.registerWaitMs, REGISTER_BACKOFF_START_MS, REGISTER_BACKOFF_MAX_MS);
        listener.nextAt = now + listener.registerWaitMs;
      } else {
        listener.connectWaitMs = upMs >= STABLE_MS ? CONNECT_BACKOFF_START_MS : waitFor(listener.connectWaitMs, CONNECT_BACKOFF_START_MS, CONNECT_BACKOFF_MAX_MS);
        listener.nextAt = now + listener.connectWaitMs;
      }
      log.info({ event: "closed", reason, refused, upMin: Math.round(upMs / 60_000), waitSec: Math.round((listener.nextAt - now) / 1000) }, "Ring push");
      schedule(listener, listener.nextAt - now);
    },
  };
  connection = using.connect(credentials, handlers, listener.memory);
  listener.connection = connection;
  connection.start();
}

function heard(listener: Listener, message: unknown, now: number): void {
  let event: RingPushEvent | null = null;
  try {
    event = parseRingPush(message, now);
  } catch {
    event = null;
  }
  if (!event) {
    listener.counts.other += 1;
    return;
  }
  const key = deviceKey(event.ringDeviceId);
  // Ring's own list says what it is and what it's called; the message's name is the fallback.
  const known = lastRingDeviceList(listener.householdId, 24 * 60 * 60_000, now)?.devices.find(device => device.id === event!.ringDeviceId);
  const deviceKind = known ? (known.kind === "doorbell" ? "doorbell" : "camera") : event.kind === "ring" ? "doorbell" : "camera";
  noteDoorEvent(listener.householdId, {
    deviceKey: key,
    name: known?.name || event.name || (deviceKind === "doorbell" ? "Doorbell" : "Camera"),
    deviceKind,
    kind: event.kind,
    at: event.at,
    source: "push",
  }, now);
  listener.heardAt = now;
  if (event.kind === "ring") {
    listener.counts.rings += 1;
    listener.dingsFrom.set(key, now);
  } else {
    listener.counts.motion += 1;
  }
}

async function tick(): Promise<void> {
  if (!deps || ticking) return;
  const using = deps;
  ticking = true;
  try {
    if (!holding) {
      holding = await using.lock.acquire().catch(() => false);
      if (!holding) return;
      log.info({ event: "lock_held" }, "Ring push");
    } else if (!(await using.lock.healthy().catch(() => false))) {
      lost();
      return;
    }
    let wanted: number[];
    try {
      wanted = (await using.households()).slice(0, MAX_LISTENERS);
    } catch {
      // The table isn't there before migration 0088, or the database hiccuped: keep what runs.
      return;
    }
    const want = new Set(wanted);
    for (const listener of [...listeners.values()]) if (!want.has(listener.householdId)) stopListener(listener);
    for (const householdId of want) {
      let listener = listeners.get(householdId);
      if (!listener) {
        listener = newListener(householdId);
        listeners.set(householdId, listener);
      }
      void advance(listener);
    }
  } finally {
    ticking = false;
    scheduleTick(holding ? TICK_MS : LOCK_RETRY_MS);
  }
}

function scheduleTick(ms: number): void {
  if (!deps) return;
  if (tickTimer) clearTimeout(tickTimer);
  tickTimer = setTimeout(() => {
    tickTimer = null;
    void tick();
  }, ms);
  tickTimer.unref?.();
}

/** The lock's connection is gone: another server may take over, so this one stops at once. */
function lost(): void {
  if (!holding) return;
  holding = false;
  stopAll();
  deps?.lock.release();
  log.warn({ event: "lock_lost" }, "Ring push");
  scheduleTick(LOCK_RETRY_MS);
}

function logCounts(): void {
  let rings = 0, motion = 0, other = 0, dropped = 0;
  for (const listener of listeners.values()) {
    rings += listener.counts.rings; motion += listener.counts.motion; other += listener.counts.other; dropped += listener.counts.dropped;
    listener.counts = { rings: 0, motion: 0, other: 0, dropped: 0 };
  }
  if (rings + motion + other + dropped > 0) log.info({ event: "hour", rings, motion, other, dropped }, "Ring push");
}

// ── what the rest of HomeHub asks ────────────────────────────────────────────

/** Whether Ring is sending this household's alerts here right now (registered, connected, and Ring took the token). */
export function ringPushLive(householdId: number): boolean {
  const listener = listeners.get(householdId);
  return !!listener && holding && !listener.stopped && listener.ready && listener.told;
}

/** Live and has delivered at least one ring or motion since it registered: Home's card can rely on it between reads. */
export function ringPushHeard(householdId: number): boolean {
  const listener = listeners.get(householdId);
  return ringPushLive(householdId) && !!listener && listener.heardAt >= listener.registeredAt && listener.heardAt > 0;
}

/**
 * Whether push brings this doorbell's rings: live, and it has already
 * delivered one of this doorbell's rings on this registration, and hasn't
 * missed one since. Until then the doorbell watch keeps reading its history.
 */
export function ringPushCoversDings(householdId: number, key: string, now = Date.now()): boolean {
  const listener = listeners.get(householdId);
  if (!listener || !ringPushLive(householdId) || !listener.dingsFrom.has(key)) return false;
  const missed = listener.missedUntil.get(key);
  return !missed || missed.until <= now;
}

/** The doorbell watch found a ring in history that push never delivered: read that doorbell again for a while. */
export function noteRingPushMissed(householdId: number, key: string, now = Date.now()): void {
  const listener = listeners.get(householdId);
  if (!listener) return;
  const last = listener.missedUntil.get(key);
  const waitMs = waitFor(last?.waitMs ?? 0, MISSED_START_MS, MISSED_MAX_MS);
  listener.missedUntil.set(key, { until: now + waitMs, waitMs });
  listener.dingsFrom.delete(key);
  log.warn({ event: "missed", waitMin: Math.round(waitMs / 60_000) }, "Ring push");
}

/** Ring connected (or another account): start over for this household, now. */
export function restartRingPush(householdId: number): void {
  const listener = listeners.get(householdId);
  if (listener) stopListener(listener);
  if (deps && holding) void tick();
}

/** Ring disconnected: stop listening for this household at once. */
export function stopRingPush(householdId: number): void {
  const listener = listeners.get(householdId);
  if (listener) stopListener(listener);
}

// ── starting (lib/ringPushStart.ts has the real dependencies) ────────────────

/** Starts listening (when enabled). Safe to call once at startup. */
export function startRingPush(logger: PushLog, using: PushDeps): void {
  if (deps) return;
  deps = using;
  log = logger;
  using.lock.onLost(() => lost());
  // A new Ring session may make Ring forget the token: tell it again shortly after.
  stopSessionHook = onRingSessionRegistered(householdId => {
    const listener = listeners.get(householdId);
    if (!listener || listener.stopped || !listener.told) return;
    const at = Math.max(using.now() + TELL_AFTER_SESSION_MS, listener.toldAt + TELL_MIN_GAP_MS);
    listener.tellAskedAt = using.now();
    if (listener.tellAgainAt > 0 && listener.tellAgainAt <= at) return;
    listener.tellAgainAt = at;
    schedule(listener, at - using.now());
  });
  countsTimer = setInterval(logCounts, 60 * 60_000);
  countsTimer.unref?.();
  void tick();
}

/** For tests: stops everything and forgets the dependencies. */
export function stopRingPushForTests(): void {
  stopAll();
  if (holding) deps?.lock.release();
  holding = false;
  if (tickTimer) clearTimeout(tickTimer);
  if (countsTimer) clearInterval(countsTimer);
  tickTimer = countsTimer = null;
  stopSessionHook?.();
  stopSessionHook = null;
  deps = null;
  ticking = false;
}

/** For tests: one pass now (instead of waiting for the timer). */
export async function ringPushTickForTests(): Promise<void> {
  await tick();
}
