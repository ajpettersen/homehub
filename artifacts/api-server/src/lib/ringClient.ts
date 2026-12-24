// Ring doorbells, cameras and chimes, read-only. UNOFFICIAL: Ring has no
// public API for home users, so this signs in the way Ring's Android app
// does, exactly as Home Assistant's integration (python-ring-doorbell) and
// dgreif/ring-client-api do. Ring can change that at any time; check those
// two projects first when something breaks.
//
// What HomeHub keeps: only the refresh token (encrypted) and a hardware id.
// The email, password and two-step code pass through the server at connect
// time and are never stored or logged.
//
// Ring's token can't be limited to reading: it is a full app login (live
// view, recordings, settings, the alarm). This file is the limit. It only
// signs in, registers its session, GETs the device list and each device's
// event history, and, for a live view someone asked for (lib/ringLiveView.ts),
// asks for a signalling ticket and the camera's latest still picture. No
// recordings, settings, sirens, lights or locks; test:ring-client fails if
// that changes.

import { createHmac } from "node:crypto";
import { forgetRingDeviceList, noteRingDeviceList } from "./ringDeviceList";

// RING_OAUTH_URL / RING_API_URL let local tests point at a pretend Ring; they are ignored in production.
function oauthBase(env: NodeJS.ProcessEnv = process.env): string {
  const override = env.NODE_ENV !== "production" ? env.RING_OAUTH_URL?.trim() : "";
  return (override || "https://oauth.ring.com").replace(/\/+$/, "");
}
function apiBase(env: NodeJS.ProcessEnv = process.env): string {
  const override = env.NODE_ENV !== "production" ? env.RING_API_URL?.trim() : "";
  return (override || "https://api.ring.com").replace(/\/+$/, "");
}
// The live-view hosts, with the same local-only overrides: RING_APP_API_URL, RING_SIGNAL_URL, RING_SNAPS_URL.
function appApiBase(env: NodeJS.ProcessEnv = process.env): string {
  const override = env.NODE_ENV !== "production" ? env.RING_APP_API_URL?.trim() : "";
  return (override || "https://prd-api-us.prd.rings.solutions").replace(/\/+$/, "");
}
function snapsBase(env: NodeJS.ProcessEnv = process.env): string {
  const override = env.NODE_ENV !== "production" ? env.RING_SNAPS_URL?.trim() : "";
  return (override || "https://app-snaps.ring.com").replace(/\/+$/, "");
}
/** Ring's live-view signalling WebSocket (wss). */
export function ringSignalBase(env: NodeJS.ProcessEnv = process.env): string {
  const override = env.NODE_ENV !== "production" ? env.RING_SIGNAL_URL?.trim() : "";
  return (override || "wss://api.prod.signalling.ring.devices.a2z.com").replace(/\/+$/, "");
}
/** For tests: where sign-in and API calls would go with this environment. */
export function ringHosts(env: NodeJS.ProcessEnv): { oauth: string; api: string; appApi: string; signal: string; snaps: string } {
  return { oauth: oauthBase(env), api: apiBase(env), appApi: appApiBase(env), signal: ringSignalBase(env), snaps: snapsBase(env) };
}

export const RING_APP_USER_AGENT = "android:com.ringapp";
/** Ring's Android app, as both community libraries use. Public values, not secrets. */
export const RING_CLIENT_ID = "ring_official_android";
const RING_SCOPE = "client";
const RING_USER_AGENT = RING_APP_USER_AGENT;
const RING_API_VERSION = "11";
/** The name Ring shows under Control Center → Authorized Client Devices. */
export const RING_DEVICE_NAME = "HomeHub";

const REQUEST_TIMEOUT_MS = 15_000;
const EXPIRY_MARGIN_MS = 60_000;
const DEFAULT_TOKEN_SECONDS = 3_600;
/** After a failed refresh nothing is sent to Ring for this long, doubling up to the cap. */
export const RING_BACKOFF_START_MS = 30_000;
export const RING_BACKOFF_MAX_MS = 15 * 60_000;
/** Doorbells and cameras whose history is read, and how much of it. */
const MAX_HISTORY_DEVICES = 8;
const HISTORY_PER_DEVICE = 20;
export const RING_MAX_EVENTS = 160;

// ── errors ───────────────────────────────────────────────────────────────────

export type RingProblem =
  | "wrong_login" // Ring rejected the email or password
  | "wrong_code" // the two-step code wasn't accepted
  | "too_many_codes" // Ring stopped sending codes for a while (10 in 10 minutes)
  | "not_connected"
  | "reconnect" // Ring stopped accepting the stored login; a parent reconnects
  | "rate_limited"
  | "unavailable";

export class RingError extends Error {
  constructor(public readonly problem: RingProblem, message: string) {
    super(message);
    this.name = "RingError";
  }
}

/**
 * Ring turned the push token down itself (a 4xx other than 429, or a 401 even
 * with a fresh access token): not an outage, so lib/ringPushListener.ts waits
 * hours before telling it again rather than refreshing the login every few minutes.
 */
export class RingPushRefused extends RingError {
  constructor(public readonly status: number) {
    super("unavailable", `Ring refused the push token (${status})`);
    this.name = "RingPushRefused";
  }
}

export function ringProblemMessage(problem: RingProblem): string {
  switch (problem) {
    case "wrong_login": return "Ring didn't accept that email and password.";
    case "wrong_code": return "Ring didn't accept that code. Try the newest one.";
    case "too_many_codes": return "Ring has sent too many codes. Wait 10 minutes, then try again.";
    case "not_connected": return "Ring isn't connected yet. A parent can connect it in Settings → Connections → Ring.";
    case "reconnect": return "Ring needs to be connected again. A parent can do that in Settings → Connections → Ring.";
    case "rate_limited": return "Ring asked us to slow down. It will update in a few minutes.";
    case "unavailable": return "Ring isn't available right now.";
  }
}

// ── the hardware id ──────────────────────────────────────────────────────────

/**
 * Ring ties a login to a "hardware id" and lists each one as a device in the
 * account, so it has to stay the same from the first sign-in request on. It
 * is derived (not random) so both sign-in steps agree without keeping
 * anything between them, and is saved with the connection.
 */
export function ringHardwareId(householdId: number, secret: string): string {
  const hex = createHmac("sha256", secret).update(`ring-hardware-id-v1:${householdId}`).digest("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

// ── signing in ───────────────────────────────────────────────────────────────

export interface RingTokens {
  accessToken: string;
  refreshToken: string;
  expiresAt: number;
}

export type RingCodeVia = "sms" | "email" | "app" | "unknown";

export type RingSignInResult =
  | { kind: "tokens"; tokens: RingTokens }
  /** Ring sent (or expects) a two-step code. `hint` is Ring's own masked phone number, when it gives one. */
  | { kind: "code"; via: RingCodeVia; hint: string | null };

export function parseRingTokens(body: unknown, now = Date.now()): RingTokens {
  const data = body as { access_token?: unknown; refresh_token?: unknown; expires_in?: unknown } | null;
  if (!data || typeof data.access_token !== "string" || !data.access_token) {
    throw new RingError("unavailable", "token response had no access token");
  }
  // Never accept a response without a refresh token: saving an empty one
  // would lose the login for good, while the one we hold may still work.
  if (typeof data.refresh_token !== "string" || !data.refresh_token) {
    throw new RingError("unavailable", "token response had no refresh token");
  }
  const seconds = Number(data.expires_in);
  return {
    accessToken: data.access_token,
    refreshToken: data.refresh_token,
    expiresAt: now + (Number.isFinite(seconds) && seconds > 0 ? seconds : DEFAULT_TOKEN_SECONDS) * 1000,
  };
}

/** Ring's masked phone ("+1xxxxxxx89"): kept only if it really is masked digits. */
function maskedHint(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const text = value.trim();
  if (!/^[+\dxX*•\s()-]{4,24}$/.test(text)) return null;
  return (text.match(/\d/g) ?? []).length <= 5 ? text : null;
}

function codeVia(value: unknown): RingCodeVia {
  return value === "sms" || value === "email" ? value : value === "totp" ? "app" : "unknown";
}

async function tokenRequest(grant: Record<string, string>, hardwareId: string, code: string | null): Promise<{ status: number; body: Record<string, unknown> | null }> {
  let response: Response;
  try {
    response = await fetch(`${oauthBase()}/oauth/token`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
        "User-Agent": RING_USER_AGENT,
        hardware_id: hardwareId,
        ...(code === null ? {} : { "2fa-support": "true", "2fa-code": code }),
      },
      body: JSON.stringify({ client_id: RING_CLIENT_ID, scope: RING_SCOPE, ...grant }),
      redirect: "error",
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch {
    throw new RingError("unavailable", "couldn't reach Ring");
  }
  const body = await response.json().catch(() => null) as Record<string, unknown> | null;
  return { status: response.status, body: body && typeof body === "object" ? body : null };
}

/**
 * Signs in with the Ring email and password. Without a code, Ring answers
 * "send a code" (and texts or emails one); the same call with the code
 * finishes. Accounts are required to use two-step sign-in, so the first call
 * practically always resolves to `kind: "code"`.
 */
export async function ringSignIn(details: { email: string; password: string; code?: string; hardwareId: string }): Promise<RingSignInResult> {
  const { status, body } = await tokenRequest(
    { grant_type: "password", username: details.email, password: details.password },
    details.hardwareId,
    details.code ?? "",
  );
  if (status >= 200 && status < 300) return { kind: "tokens", tokens: parseRingTokens(body) };
  const error = typeof body?.error === "string" ? body.error : "";
  const description = typeof body?.error_description === "string" ? body.error_description : "";
  if (status === 412) return { kind: "code", via: codeVia(body?.tsv_state), hint: maskedHint(body?.phone) };
  if (status === 400 && error.startsWith("Verification Code")) throw new RingError("wrong_code", "code rejected");
  if (description === "too many requests from dependency service") throw new RingError("too_many_codes", "too many codes");
  // An outage or a rate limit is never "wrong password".
  if (status === 429) throw new RingError("rate_limited", "sign-in rate-limited");
  if (status >= 500) throw new RingError("unavailable", `sign-in said ${status}`);
  if (status === 400 || status === 401) throw new RingError("wrong_login", `sign-in refused (${status})`);
  // A 403 without Ring's own error in it is something in front of Ring (an edge filter), not a wrong password.
  if (status === 403) throw new RingError(error ? "wrong_login" : "unavailable", "sign-in refused (403)");
  throw new RingError("unavailable", `sign-in said ${status}`);
}

/** Trades the refresh token for a new pair. Ring retires the old refresh token, so the new one must be saved at once. */
export async function refreshRingToken(refreshToken: string, hardwareId: string, now: () => number = Date.now): Promise<RingTokens> {
  const { status, body } = await tokenRequest({ grant_type: "refresh_token", refresh_token: refreshToken }, hardwareId, null);
  if (status >= 200 && status < 300) return parseRingTokens(body, now());
  if (status === 429) throw new RingError("rate_limited", "token refresh rate-limited");
  // Only Ring saying the token itself is no good ends the connection; anything else keeps it.
  if ((status === 400 || status === 401) && body?.error === "invalid_grant") throw new RingError("reconnect", `token refresh refused (${status})`);
  throw new RingError("unavailable", `token refresh said ${status}`);
}

// ── the session: one cached access token per household ───────────────────────

export interface RingTokenStore {
  /** `version` identifies the stored login (its updated_at); writes back pass it so they never touch a newer connection. */
  load(householdId: number): Promise<{ refreshToken: string; hardwareId: string; needsReconnect: boolean; version?: unknown } | null>;
  /** Must throw if it couldn't be saved. */
  saveRefreshToken(householdId: number, refreshToken: string, version?: unknown): Promise<void>;
  markNeedsReconnect(householdId: number, version?: unknown): Promise<void>;
}

interface Session { token: string; expiresAt: number; hardwareId: string }
const sessions = new Map<number, Session>();
const refreshing = new Map<number, Promise<Session>>();
const generations = new Map<number, number>();
const backoff = new Map<number, { until: number; waitMs: number; problem: RingProblem }>();
/** A rotated refresh token the database wouldn't take, held so the next refresh can still use it. */
const unsaved = new Map<number, { refreshToken: string; version: unknown }>();

function sameVersion(a: unknown, b: unknown): boolean {
  if (a instanceof Date && b instanceof Date) return a.getTime() === b.getTime();
  // The database store's version: { at, sealed }.
  if (typeof a === "object" && a !== null && typeof b === "object" && b !== null) {
    const x = a as { at?: unknown; sealed?: unknown }, y = b as { at?: unknown; sealed?: unknown };
    return x.at instanceof Date && y.at instanceof Date && x.at.getTime() === y.at.getTime() && x.sealed === y.sealed;
  }
  return a === b;
}

/** Call after connecting or disconnecting: drops the cached access token, any back-off and the last device list. */
export function forgetRingSession(householdId: number): void {
  sessions.delete(householdId);
  forgetRingDeviceList(householdId);
  // A refresh in flight is left to finish: its result is dropped by the generation and row-version checks.
  backoff.delete(householdId);
  unsaved.delete(householdId);
  generations.set(householdId, (generations.get(householdId) ?? 0) + 1);
}

/** Hands a just-signed-in access token to the session, so the first read doesn't spend a refresh. */
export function rememberRingSession(householdId: number, tokens: RingTokens, hardwareId: string): void {
  forgetRingSession(householdId);
  sessions.set(householdId, { token: tokens.accessToken, expiresAt: tokens.expiresAt, hardwareId });
  void registerSession(householdId, tokens.accessToken, hardwareId);
}

const sessionListeners = new Set<(householdId: number) => void>();

/**
 * Hears each time HomeHub registers a Ring session (after signing in and after
 * every refresh). Ring may forget where to send this login's push
 * notifications when that happens, so the push listener
 * (lib/ringPushListener.ts) tells Ring its token again, as both libraries do.
 */
export function onRingSessionRegistered(listener: (householdId: number) => void): () => void {
  sessionListeners.add(listener);
  return () => sessionListeners.delete(listener);
}

function apiHeaders(token: string, hardwareId: string): Record<string, string> {
  return { Authorization: `Bearer ${token}`, Accept: "application/json", "User-Agent": RING_USER_AGENT, hardware_id: hardwareId };
}

/**
 * Tells Ring which "device" this login is, as its app does after signing in
 * (both libraries do the same before reading). Best effort: reads are tried
 * either way.
 */
async function registerSession(householdId: number, token: string, hardwareId: string): Promise<void> {
  try {
    const response = await fetch(`${apiBase()}/clients_api/session`, {
      method: "POST",
      headers: { ...apiHeaders(token, hardwareId), "Content-Type": "application/json" },
      body: JSON.stringify({ device: { hardware_id: hardwareId, metadata: { api_version: RING_API_VERSION, device_model: RING_DEVICE_NAME }, os: "android" } }),
      redirect: "error",
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    await response.body?.cancel().catch(() => undefined);
  } catch {
    // Not fatal.
    return;
  }
  for (const listener of sessionListeners) {
    try {
      listener(householdId);
    } catch {
      // A listener's problem is its own.
    }
  }
}

async function sessionFor(householdId: number, store: RingTokenStore, now: () => number): Promise<Session> {
  const cached = sessions.get(householdId);
  if (cached && cached.expiresAt - EXPIRY_MARGIN_MS > now()) return cached;
  // One refresh at a time per household: a second would send a refresh token Ring has already retired.
  const pending = refreshing.get(householdId);
  if (pending) return pending;
  const waiting = backoff.get(householdId);
  if (waiting && waiting.until > now()) throw new RingError(waiting.problem, "waiting before asking Ring again");
  const generation = generations.get(householdId) ?? 0;
  const work = (async () => {
    const stored = await store.load(householdId);
    if (!stored) throw new RingError("not_connected", "not connected");
    if (stored.needsReconnect || !stored.refreshToken) throw new RingError("reconnect", "needs reconnecting");
    // If the last rotation couldn't be saved, the row still holds a token Ring has retired: use the held one.
    const held = unsaved.get(householdId);
    const current = held && sameVersion(held.version, stored.version) ? held.refreshToken : stored.refreshToken;
    try {
      const tokens = await refreshRingToken(current, stored.hardwareId, now);
      // Saved before anything else: the old refresh token no longer works.
      if (tokens.refreshToken !== stored.refreshToken) {
        try {
          await store.saveRefreshToken(householdId, tokens.refreshToken, stored.version);
          unsaved.delete(householdId);
        } catch {
          // Losing this token loses the connection, so a database hiccup gets one more try,
          // and after that the token is held in memory for the next refresh to save.
          await new Promise(resolve => setTimeout(resolve, 500));
          try {
            await store.saveRefreshToken(householdId, tokens.refreshToken, stored.version);
            unsaved.delete(householdId);
          } catch {
            if ((generations.get(householdId) ?? 0) === generation) unsaved.set(householdId, { refreshToken: tokens.refreshToken, version: stored.version });
          }
        }
      }
      const session = { token: tokens.accessToken, expiresAt: tokens.expiresAt, hardwareId: stored.hardwareId };
      if ((generations.get(householdId) ?? 0) === generation) {
        sessions.set(householdId, session);
        backoff.delete(householdId);
      }
      await registerSession(householdId, session.token, session.hardwareId);
      return session;
    } catch (error) {
      const problem = error instanceof RingError ? error.problem : "unavailable";
      if (problem === "reconnect") {
        // Stop using a refused login until a parent reconnects, so we never loop against Ring.
        await store.markNeedsReconnect(householdId, stored.version);
      } else if ((generations.get(householdId) ?? 0) === generation) {
        const waitMs = Math.min(RING_BACKOFF_MAX_MS, waiting ? waiting.waitMs * 2 : RING_BACKOFF_START_MS);
        backoff.set(householdId, { until: now() + waitMs, waitMs, problem: problem === "rate_limited" ? "rate_limited" : "unavailable" });
      }
      throw error instanceof RingError ? error : new RingError("unavailable", "refresh failed");
    }
  })();
  refreshing.set(householdId, work);
  try {
    return await work;
  } finally {
    if (refreshing.get(householdId) === work) refreshing.delete(householdId);
  }
}

/** A GET against Ring's API. There is deliberately no way to send anything else. */
async function ringGet(householdId: number, store: RingTokenStore, path: string, now: () => number): Promise<unknown> {
  const send = async (session: Session) => {
    try {
      const response = await fetch(`${apiBase()}${path}`, {
        headers: apiHeaders(session.token, session.hardwareId),
        redirect: "error",
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
      return { status: response.status, body: await response.json().catch(() => null) as unknown };
    } catch {
      throw new RingError("unavailable", "couldn't reach Ring");
    }
  };
  const session = await sessionFor(householdId, store, now);
  let result = await send(session);
  if (result.status === 401) {
    // The access token expired early or was revoked: get a fresh one and try once more.
    // (Only drop the token that was refused: another read may already have replaced it.)
    if (sessions.get(householdId)?.token === session.token) sessions.delete(householdId);
    result = await send(await sessionFor(householdId, store, now));
  }
  if (result.status === 429) throw new RingError("rate_limited", "Ring rate-limited");
  if (result.status < 200 || result.status >= 300) throw new RingError("unavailable", `Ring said ${result.status}`);
  return result.body;
}

// ── devices ──────────────────────────────────────────────────────────────────

export type RingDeviceKind = "doorbell" | "camera" | "chime";

export interface RingDevice {
  name: string;
  kind: RingDeviceKind;
  /** Percent, or null for wired devices and ones that don't say. */
  battery: number | null;
  /** null when Ring doesn't say. */
  online: boolean | null;
}

/** A device plus Ring's id for it, which stays on the server. */
interface RingDeviceWithId extends RingDevice { id: string }

function cleanText(value: unknown, max = 60): string {
  return typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, max) : "";
}

function percent(value: unknown): number | null {
  const number = typeof value === "number" ? value : typeof value === "string" && value.trim() !== "" ? Number(value) : NaN;
  return Number.isFinite(number) && number >= 0 ? Math.min(100, Math.round(number)) : null;
}

/** Some cameras have two battery bays; Ring's app (and the libraries) add them, capped at 100. */
function batteryOf(device: Record<string, unknown>): number | null {
  const first = percent(device.battery_life);
  const second = percent(device.battery_life_2);
  if (first === null && second === null) return null;
  return Math.min(100, (first ?? 0) + (second ?? 0));
}

function onlineOf(device: Record<string, unknown>): boolean | null {
  const connection = (device.alerts as { connection?: unknown } | null | undefined)?.connection;
  return connection === "online" ? true : connection === "offline" ? false : null;
}

const DEVICE_GROUPS: [string, RingDeviceKind][] = [
  ["doorbots", "doorbell"],
  ["authorized_doorbots", "doorbell"],
  ["stickup_cams", "camera"],
  ["chimes", "chime"],
];
const KIND_LABEL: Record<RingDeviceKind, string> = { doorbell: "Doorbell", camera: "Camera", chime: "Chime" };

function parseDevicesWithIds(body: unknown): RingDeviceWithId[] {
  if (!body || typeof body !== "object") return [];
  const devices: RingDeviceWithId[] = [];
  for (const [group, kind] of DEVICE_GROUPS) {
    const list = (body as Record<string, unknown>)[group];
    if (!Array.isArray(list)) continue;
    for (const raw of list) {
      if (!raw || typeof raw !== "object") continue;
      const device = raw as Record<string, unknown>;
      const id = typeof device.id === "number" || typeof device.id === "string" ? String(device.id) : "";
      if (!/^\d{1,20}$/.test(id)) continue;
      devices.push({ id, name: cleanText(device.description) || KIND_LABEL[kind], kind, battery: batteryOf(device), online: onlineOf(device) });
    }
  }
  return devices;
}

/**
 * Ring's device list → what HomeHub shows. Leaves out everything else Ring
 * sends: ids, MAC addresses, the street address, coordinates, the owner's
 * name and email, Wi-Fi names, firmware and settings.
 */
export function parseRingDevices(body: unknown): RingDevice[] {
  return parseDevicesWithIds(body).map(({ id: _id, ...device }) => device);
}

// ── events ───────────────────────────────────────────────────────────────────

export type RingEventKind = "ding" | "motion";

export interface RingEvent {
  /** ISO time. */
  at: string;
  device: string;
  deviceKind: RingDeviceKind;
  kind: RingEventKind;
  /** For a ding: whether someone answered it in the Ring app. null when Ring doesn't say. */
  answered: boolean | null;
}

/** One device's history → its dings and motion. Live views ("on_demand") and anything else are left out, as are recording ids. */
export function parseRingHistory(body: unknown, device: { name: string; kind: RingDeviceKind }): RingEvent[] {
  if (!Array.isArray(body)) return [];
  const events: RingEvent[] = [];
  for (const raw of body) {
    const entry = raw as { kind?: unknown; created_at?: unknown; answered?: unknown } | null;
    if (!entry || (entry.kind !== "ding" && entry.kind !== "motion")) continue;
    const at = typeof entry.created_at === "string" ? Date.parse(entry.created_at) : NaN;
    if (!Number.isFinite(at)) continue;
    events.push({
      at: new Date(at).toISOString(),
      device: device.name,
      deviceKind: device.kind,
      kind: entry.kind,
      answered: entry.kind === "ding" && typeof entry.answered === "boolean" ? entry.answered : null,
    });
  }
  return events;
}

export interface RingReading {
  devices: RingDevice[];
  events: RingEvent[];
  /** True when some device's history couldn't be read (the rest is still shown). */
  eventsPartial: boolean;
}

/** The account's devices and their recent dings and motion, newest first. */
/**
 * Remembers a device list on the server (lib/ringDeviceList.ts), so the
 * background watches needn't ask again; not if Ring was reconnected or
 * disconnected while it was being read (another account's list).
 */
function noteList(householdId: number, generation: number, devices: RingDeviceWithId[], at: number): void {
  if ((generations.get(householdId) ?? 0) === generation) noteRingDeviceList(householdId, devices, at);
}

export async function fetchRing(householdId: number, store: RingTokenStore, now: () => number = Date.now): Promise<RingReading> {
  const generation = generations.get(householdId) ?? 0;
  const withIds = parseDevicesWithIds(await ringGet(householdId, store, "/clients_api/ring_devices", now));
  noteList(householdId, generation, withIds, now());
  const watching = withIds.filter(device => device.kind !== "chime").slice(0, MAX_HISTORY_DEVICES);
  const histories = await Promise.allSettled(watching.map(async device =>
    parseRingHistory(await ringGet(householdId, store, `/clients_api/doorbots/${device.id}/history?limit=${HISTORY_PER_DEVICE}`, now), device)));
  const events: RingEvent[] = [];
  let failed = 0;
  for (const history of histories) {
    if (history.status === "fulfilled") events.push(...history.value);
    else failed += 1;
  }
  events.sort((a, b) => b.at.localeCompare(a.at));
  return {
    devices: withIds.map(({ id: _id, ...device }) => device),
    events: events.slice(0, RING_MAX_EVENTS),
    eventsPartial: failed > 0,
  };
}

/**
 * One doorbell's latest rings (ISO times), for a parent's doorbell push
 * (lib/parentAlertsRing.ts). The same history read as above, only fewer
 * entries; `deviceId` comes from fetchRingCameraRefs and stays on the server.
 */
export async function fetchRingDings(householdId: number, store: RingTokenStore, deviceId: string, now: () => number = Date.now): Promise<string[]> {
  if (!/^\d{1,20}$/.test(deviceId)) return [];
  const events = parseRingHistory(await ringGet(householdId, store, `/clients_api/doorbots/${deviceId}/history?limit=${DINGS_PER_READ}`, now), { name: "", kind: "doorbell" });
  return events.filter(event => event.kind === "ding").map(event => event.at);
}
const DINGS_PER_READ = 5;

// ── cameras, for a live view ─────────────────────────────────────────────────

export interface RingCameraRef { id: string; name: string; kind: "doorbell" | "camera" }

/**
 * The account's doorbells and cameras WITH Ring's ids. Server-side only (the
 * ids pick which camera a live view opens); never send these to a browser.
 */
export async function fetchRingCameraRefs(householdId: number, store: RingTokenStore, now: () => number = Date.now): Promise<RingCameraRef[]> {
  const generation = generations.get(householdId) ?? 0;
  const devices = parseDevicesWithIds(await ringGet(householdId, store, "/clients_api/ring_devices", now));
  noteList(householdId, generation, devices, now());
  return devices.flatMap(device => (device.kind === "chime" ? [] : [{ id: device.id, name: device.name, kind: device.kind }]));
}

/** One request with the household's access token, retried once with a fresh token on a 401. */
async function withSession<T>(householdId: number, store: RingTokenStore, now: () => number, send: (session: Session) => Promise<{ status: number; value: T }>): Promise<{ status: number; value: T }> {
  const attempt = async (session: Session) => {
    try {
      return await send(session);
    } catch (error) {
      throw error instanceof RingError ? error : new RingError("unavailable", "couldn't reach Ring");
    }
  };
  const session = await sessionFor(householdId, store, now);
  let result = await attempt(session);
  if (result.status === 401) {
    if (sessions.get(householdId)?.token === session.token) sessions.delete(householdId);
    result = await attempt(await sessionFor(householdId, store, now));
  }
  if (result.status === 429) throw new RingError("rate_limited", "Ring rate-limited");
  if (result.status < 200 || result.status >= 300) throw new RingError("unavailable", `Ring said ${result.status}`);
  return result;
}

/**
 * A short-lived ticket for Ring's live-view signalling. It is good for ANY
 * camera on the account, so it stays on the server (lib/ringLiveView.ts
 * uses it at once and never hands it on).
 */
export async function fetchRingLiveTicket(householdId: number, store: RingTokenStore, now: () => number = Date.now): Promise<string> {
  const { value } = await withSession(householdId, store, now, async session => {
    const response = await fetch(`${appApiBase()}/api/v1/clap/ticket/request/signalsocket`, {
      method: "POST",
      headers: { ...apiHeaders(session.token, session.hardwareId), "Content-Type": "application/json" },
      redirect: "error",
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    const body = await response.json().catch(() => null) as { ticket?: unknown } | null;
    return { status: response.status, value: typeof body?.ticket === "string" ? body.ticket : "" };
  });
  if (!value || value.length > 4096) throw new RingError("unavailable", "no live-view ticket");
  return value;
}

/**
 * Tells Ring where to send this login's push notifications (rings and
 * motion): the token from lib/ringPushClient.ts. The only PATCH HomeHub
 * sends Ring, and the request python-ring-doorbell and ring-client-api send.
 * It changes nothing on a camera or in the account's settings: it names this
 * login's own "HomeHub" device (by its hardware id), so a new token replaces
 * the last one rather than adding a device.
 */
export async function tellRingPushToken(householdId: number, store: RingTokenStore, token: string, now: () => number = Date.now): Promise<void> {
  if (!/^[\w:-]{20,512}$/.test(token)) throw new RingError("unavailable", "not a push token");
  let unauthorized = 0;
  let status = 0;
  try {
    const result = await withSession(householdId, store, now, async session => {
      const response = await fetch(`${apiBase()}/clients_api/device`, {
        method: "PATCH",
        headers: { ...apiHeaders(session.token, session.hardwareId), "Content-Type": "application/json" },
        body: JSON.stringify({
          device: {
            metadata: { api_version: RING_API_VERSION, device_model: RING_DEVICE_NAME, pn_dict_version: "2.0.0", pn_service: "fcm" },
            os: "android",
            push_notification_token: token,
          },
        }),
        redirect: "error",
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
      await response.body?.cancel().catch(() => undefined);
      if (response.status === 401) unauthorized += 1;
      // Only a 401 goes back to withSession (a fresh access token, once); every other answer is judged below.
      return { status: response.status === 401 ? 401 : 200, value: response.status };
    });
    status = result.value;
  } catch (error) {
    // Refused again with the fresh token: Ring doesn't want this token, which a new login won't change.
    if (unauthorized >= 2 && error instanceof RingError && error.problem === "unavailable") throw new RingPushRefused(401);
    throw error;
  }
  if (status >= 200 && status < 300) return;
  if (status === 429) throw new RingError("rate_limited", "Ring rate-limited");
  if (status >= 400 && status < 500) throw new RingPushRefused(status);
  throw new RingError("unavailable", `Ring said ${status}`);
}

export const RING_STILL_MAX_BYTES = 2 * 1024 * 1024;

/**
 * The camera's latest still picture (JPEG), for when live video can't
 * connect. Not forced: a battery camera's can be up to ten minutes old.
 * Passed through and never stored. `cameraId` must come from Ring's own
 * device list, never from a browser.
 */
export async function fetchRingStill(householdId: number, store: RingTokenStore, cameraId: string, now: () => number = Date.now): Promise<Buffer> {
  if (!/^\d{1,20}$/.test(cameraId)) throw new RingError("unavailable", "bad camera id");
  const { value } = await withSession(householdId, store, now, async session => {
    const response = await fetch(`${snapsBase()}/snapshots/next/${cameraId}?max-wait-ms=5000`, {
      headers: { ...apiHeaders(session.token, session.hardwareId), Accept: "image/jpeg" },
      redirect: "error",
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      return { status: response.status, value: null };
    }
    const length = Number(response.headers.get("content-length"));
    if (Number.isFinite(length) && length > RING_STILL_MAX_BYTES) {
      await response.body?.cancel().catch(() => undefined);
      return { status: 502, value: null };
    }
    // Read with a cap, whatever Content-Length said.
    const chunks: Uint8Array[] = [];
    let size = 0;
    for await (const chunk of response.body ?? []) {
      size += chunk.byteLength;
      if (size > RING_STILL_MAX_BYTES) {
        await response.body?.cancel().catch(() => undefined);
        return { status: 502, value: null };
      }
      chunks.push(chunk);
    }
    return { status: response.status, value: Buffer.concat(chunks) };
  });
  // Only ever pass on something that really is a JPEG of a sane size.
  if (!value || value.length < 4 || value.length > RING_STILL_MAX_BYTES || value[0] !== 0xff || value[1] !== 0xd8) {
    throw new RingError("unavailable", "no still picture");
  }
  return value;
}
