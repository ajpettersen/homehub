// The cabin's SimpliSafe security system, READ-ONLY.
//
// UNOFFICIAL: SimpliSafe has no public API. This talks to SimpliSafe the way
// its iPhone app does, as the community library simplisafe-python (used by
// Home Assistant) does: Auth0 sign-in at auth.simplisafe.com with the app's
// public client id and PKCE, then api.simplisafe.com. SimpliSafe changes this
// now and then; when it does, connecting or reading fails with a plain message.
//
// How a parent connects: HomeHub makes a sign-in link; the parent signs in on
// SimpliSafe's own page (HomeHub never sees the password); SimpliSafe then
// tries to open its iPhone app with a one-time code, which the parent copies
// back into HomeHub. Only the refresh token is kept, encrypted.
//
// This file deliberately has NO arming, disarming, PIN, lock, camera or
// settings calls. SimpliSafe's token can't be limited to reading, so the
// limit is here: never add a write call, and never reach this from /api/kiosk
// or voice. Arming from the signed-in app needs the owner's explicit approval,
// a confirmation step and a security review first.

import { createHash, randomBytes, randomUUID } from "node:crypto";

// SIMPLISAFE_AUTH_URL / SIMPLISAFE_API_URL let local tests point at a pretend SimpliSafe; they are ignored in production.
function authBase(env: NodeJS.ProcessEnv = process.env): string {
  const override = env.NODE_ENV !== "production" ? env.SIMPLISAFE_AUTH_URL?.trim() : "";
  return (override || "https://auth.simplisafe.com").replace(/\/+$/, "");
}
function apiBase(env: NodeJS.ProcessEnv = process.env): string {
  const override = env.NODE_ENV !== "production" ? env.SIMPLISAFE_API_URL?.trim() : "";
  return (override || "https://api.simplisafe.com").replace(/\/+$/, "");
}

/** SimpliSafe's iPhone app (from simplisafe-python). Public values, not secrets. */
export const SIMPLISAFE_CLIENT_ID = "42aBZ5lYrVW12jfOuu3CQROitwxg9sN5";
export const SIMPLISAFE_REDIRECT_URI = "com.simplisafe.mobile://auth.simplisafe.com/ios/com.simplisafe.mobile/callback";
const SIMPLISAFE_AUTH0_CLIENT = "eyJ2ZXJzaW9uIjoiMi4zLjIiLCJuYW1lIjoiQXV0aDAuc3dpZnQiLCJlbnYiOnsic3dpZnQiOiI1LngiLCJpT1MiOiIxNi4zIn19";
const SIMPLISAFE_SCOPE = "offline_access email openid https://api.simplisafe.com/scopes/user:platform";
const USER_AGENT = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/15.0 Safari/605.1.15";
/** The user-id claim in SimpliSafe's access token, used when /api/authCheck answers 403 (a known SimpliSafe quirk since 2025). */
const UID_CLAIM = "http://simplisafe.com/uid";

const REQUEST_TIMEOUT_MS = 15_000;
const EXPIRY_MARGIN_MS = 60_000;
const DEFAULT_TOKEN_SECONDS = 3_600;

// ── errors ───────────────────────────────────────────────────────────────────

export type SimplisafeProblem =
  | "bad_code" // the pasted code was wrong, already used or too old
  | "no_system" // the account has no active SimpliSafe system
  | "not_connected"
  | "reconnect" // SimpliSafe stopped accepting our login; a parent reconnects
  | "rate_limited"
  | "unavailable";

export class SimplisafeError extends Error {
  constructor(public readonly problem: SimplisafeProblem, message: string) {
    super(message);
    this.name = "SimplisafeError";
  }
}

export function simplisafeProblemMessage(problem: SimplisafeProblem): string {
  switch (problem) {
    case "bad_code": return "SimpliSafe didn't accept that code. Codes work once and only for a few minutes; start again for a fresh one.";
    case "no_system": return "That SimpliSafe account has no active system.";
    case "not_connected": return "SimpliSafe isn't connected yet. A parent can connect it in Settings → Connections → Cabin security.";
    case "reconnect": return "SimpliSafe needs to be connected again. A parent can do that in Settings → Connections → Cabin security.";
    case "rate_limited": return "SimpliSafe asked us to slow down. The status will update in a few minutes.";
    case "unavailable": return "SimpliSafe isn't answering right now. Check the SimpliSafe app.";
  }
}

// ── signing in (on SimpliSafe's page; the parent pastes the code back) ───────

export function createSimplisafeVerifier(): string {
  return randomBytes(40).toString("base64url").replace(/[^a-zA-Z0-9]/g, "");
}

export function simplisafeChallenge(verifier: string): string {
  return createHash("sha256").update(verifier).digest("base64url");
}

/** The link the parent opens to sign in on SimpliSafe's own page. */
export function buildSimplisafeAuthorizeUrl(verifier: string, env: NodeJS.ProcessEnv = process.env): string {
  const url = new URL(`${authBase(env)}/authorize`);
  url.search = new URLSearchParams({
    audience: "https://api.simplisafe.com/",
    auth0Client: SIMPLISAFE_AUTH0_CLIENT,
    client_id: SIMPLISAFE_CLIENT_ID,
    code_challenge: simplisafeChallenge(verifier),
    code_challenge_method: "S256",
    device: "iPhone",
    device_id: randomUUID().toUpperCase(),
    redirect_uri: SIMPLISAFE_REDIRECT_URI,
    response_type: "code",
    scope: SIMPLISAFE_SCOPE,
  }).toString();
  return url.toString();
}

/**
 * What the parent pasted → the code. Accepts the whole
 * `com.simplisafe.mobile://…?code=…` address, a "Failed to launch '…'" line
 * copied from the browser's console, or the bare code.
 */
export function extractSimplisafeCode(pasted: string): string | null {
  const text = pasted.trim().slice(0, 4_000);
  const fromUrl = /[?&]code=([A-Za-z0-9_\-.~]+)/.exec(text);
  const code = fromUrl ? fromUrl[1] : /^[A-Za-z0-9_\-.~]+$/.test(text) ? text : null;
  return code && code.length >= 8 && code.length <= 512 ? code : null;
}

export interface SimplisafeTokens {
  accessToken: string;
  refreshToken: string | null;
  expiresAt: number;
}

export function parseSimplisafeTokens(body: unknown, now = Date.now()): SimplisafeTokens {
  const data = body as { access_token?: unknown; refresh_token?: unknown; expires_in?: unknown } | null;
  if (!data || typeof data.access_token !== "string" || !data.access_token) {
    throw new SimplisafeError("unavailable", "token response had no access token");
  }
  const seconds = Number(data.expires_in);
  return {
    accessToken: data.access_token,
    refreshToken: typeof data.refresh_token === "string" && data.refresh_token ? data.refresh_token : null,
    expiresAt: now + (Number.isFinite(seconds) && seconds > 0 ? seconds : DEFAULT_TOKEN_SECONDS) * 1000,
  };
}

async function timedFetch(url: string, init: RequestInit): Promise<Response> {
  try {
    return await fetch(url, { ...init, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
  } catch {
    throw new SimplisafeError("unavailable", "couldn't reach SimpliSafe");
  }
}

async function tokenRequest(body: Record<string, string>, refreshing: boolean): Promise<SimplisafeTokens> {
  const response = await timedFetch(`${authBase()}/oauth/token`, {
    method: "POST",
    headers: { "Content-Type": "application/json; charset=utf-8", "User-Agent": USER_AGENT },
    body: JSON.stringify({ ...body, client_id: SIMPLISAFE_CLIENT_ID }),
  });
  const parsed = await response.json().catch(() => null);
  if (response.ok) return parseSimplisafeTokens(parsed);
  if (response.status === 429) throw new SimplisafeError("rate_limited", "token request rate-limited");
  if (response.status === 400 || response.status === 401 || response.status === 403) {
    throw new SimplisafeError(refreshing ? "reconnect" : "bad_code", `token endpoint refused (${response.status})`);
  }
  throw new SimplisafeError("unavailable", `token endpoint said ${response.status}`);
}

export function exchangeSimplisafeCode(code: string, verifier: string): Promise<SimplisafeTokens> {
  return tokenRequest({ grant_type: "authorization_code", code, code_verifier: verifier, redirect_uri: SIMPLISAFE_REDIRECT_URI }, false);
}

/**
 * Best effort: tells SimpliSafe to cancel a refresh token HomeHub no longer
 * uses (disconnect, a different account, or a connect that didn't finish),
 * so an old copy (a database backup) can't be used. Never throws.
 */
export async function revokeSimplisafeToken(refreshToken: string): Promise<boolean> {
  if (!refreshToken) return false;
  try {
    const response = await timedFetch(`${authBase()}/oauth/revoke`, {
      method: "POST",
      headers: { "Content-Type": "application/json; charset=utf-8", "User-Agent": USER_AGENT },
      body: JSON.stringify({ client_id: SIMPLISAFE_CLIENT_ID, token: refreshToken }),
    });
    await response.body?.cancel().catch(() => undefined);
    return response.ok;
  } catch {
    return false;
  }
}

export function refreshSimplisafeToken(refreshToken: string): Promise<SimplisafeTokens> {
  return tokenRequest({ grant_type: "refresh_token", refresh_token: refreshToken }, true);
}

/** The account id claim inside the access token (a JWT). Read, not verified: it only picks which account's systems to list, with that same token. */
export function userIdFromAccessToken(accessToken: string): string | null {
  const [, payload] = accessToken.split(".");
  if (!payload) return null;
  try {
    const claims = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as Record<string, unknown>;
    const uid = claims[UID_CLAIM];
    if (typeof uid === "number" && Number.isSafeInteger(uid) && uid > 0) return String(uid);
    if (typeof uid === "string" && /^\d{1,15}$/.test(uid)) return uid;
  } catch {
    // fall through
  }
  return null;
}

async function apiGet(path: string, accessToken: string): Promise<{ status: number; body: unknown }> {
  const response = await timedFetch(`${apiBase()}/v1/${path}`, {
    headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json; charset=utf-8", "User-Agent": USER_AGENT },
  });
  return { status: response.status, body: await response.json().catch(() => null) };
}

/** Which SimpliSafe account this token belongs to: /api/authCheck, or the token's own claim when authCheck answers 403. */
export async function fetchSimplisafeUserId(accessToken: string): Promise<string> {
  const { status, body } = await apiGet("api/authCheck", accessToken);
  if (status === 200) {
    const id = (body as { userId?: unknown } | null)?.userId;
    if ((typeof id === "number" && Number.isSafeInteger(id)) || (typeof id === "string" && /^\d{1,15}$/.test(id))) return String(id);
  }
  if (status === 200 || status === 403) {
    const fromToken = userIdFromAccessToken(accessToken);
    if (fromToken) return fromToken;
  }
  if (status === 429) throw new SimplisafeError("rate_limited", "authCheck rate-limited");
  throw new SimplisafeError("unavailable", `authCheck said ${status}`);
}

// ── readings ─────────────────────────────────────────────────────────────────

export type SecurityState = "off" | "home" | "away" | "arming" | "entry_delay" | "alarm" | "unknown";
export type SecurityAlertKind = "alarm" | "open" | "leak" | "temperature" | "smoke" | "co" | "low_battery" | "offline" | "tamper" | "malfunction";

export interface SecurityAlert {
  kind: SecurityAlertKind;
  /** The sensor's name, e.g. "Front Door". Not its serial. */
  name: string;
}

/**
 * One SimpliSafe system, shaped for the signed-in app. Leaves out
 * everything else SimpliSafe sends: addresses, the safe word, emergency
 * contacts, PINs, serials, cameras and account ids.
 */
export interface SecuritySystem {
  place: string;
  state: SecurityState;
  alarming: boolean;
  alerts: SecurityAlert[];
  /** Readings from SimpliSafe temperature (freeze) sensors, °F. */
  temperatures: { name: string; degrees: number }[];
}

function cleanText(value: unknown, max = 40): string {
  return typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, max) : "";
}

export function parseAlarmState(raw: unknown, alarming: boolean): SecurityState {
  if (alarming) return "alarm";
  switch (typeof raw === "string" ? raw.toUpperCase() : "") {
    case "OFF": return "off";
    case "HOME": return "home";
    case "AWAY": return "away";
    case "HOME_COUNT": case "AWAY_COUNT": case "EXIT_DELAY": return "arming";
    case "ENTRY_DELAY": return "entry_delay";
    case "ALARM": case "ALARM_COUNT": return "alarm";
    default: return "unknown";
  }
}

/** The active systems in GET users/{id}/subscriptions, as [subscription id (server only), place, state]. */
export function parseSubscriptions(body: unknown): { sid: number; place: string; state: SecurityState; alarming: boolean; version: number }[] {
  const subscriptions = (body as { subscriptions?: unknown } | null)?.subscriptions;
  if (!Array.isArray(subscriptions)) return [];
  const systems = [];
  for (const raw of subscriptions) {
    const subscription = raw as { sid?: unknown; status?: { hasBaseStation?: unknown }; location?: { locationName?: unknown; system?: Record<string, unknown> } } | null;
    const system = subscription?.location?.system;
    if (!subscription || typeof subscription.sid !== "number" || !system || subscription.status?.hasBaseStation === false) continue;
    const alarming = system.isAlarming === true;
    systems.push({
      sid: subscription.sid,
      place: cleanText(subscription.location?.locationName) || "Cabin",
      state: parseAlarmState(system.alarmState, alarming),
      alarming,
      version: typeof system.version === "number" ? system.version : 3,
    });
  }
  return systems;
}

const ENTRY = 5, SMOKE = 8, CO = 7, LEAK = 9, TEMPERATURE = 10, SMOKE_AND_CO = 14;

/** GET ss3/subscriptions/{sid}/sensors → alerts (only sensors with something wrong) and temperature readings. */
export function parseSensors(body: unknown): { alerts: SecurityAlert[]; temperatures: { name: string; degrees: number }[] } {
  const sensors = (body as { sensors?: unknown } | null)?.sensors;
  const alerts: SecurityAlert[] = [];
  const temperatures: { name: string; degrees: number }[] = [];
  if (!Array.isArray(sensors)) return { alerts, temperatures };
  for (const raw of sensors) {
    const sensor = raw as { type?: unknown; name?: unknown; status?: Record<string, unknown>; flags?: Record<string, unknown> } | null;
    if (!sensor || typeof sensor.type !== "number") continue;
    const name = cleanText(sensor.name) || "Sensor";
    const status = sensor.status ?? {};
    const flags = sensor.flags ?? {};
    const triggered = status.triggered === true;
    if (sensor.type === ENTRY && triggered) alerts.push({ kind: "open", name });
    if (sensor.type === LEAK && triggered) alerts.push({ kind: "leak", name });
    if (sensor.type === TEMPERATURE && triggered) alerts.push({ kind: "temperature", name });
    if ((sensor.type === SMOKE && triggered) || (sensor.type === SMOKE_AND_CO && status.smokeTriggered === true)) alerts.push({ kind: "smoke", name });
    if ((sensor.type === CO && triggered) || (sensor.type === SMOKE_AND_CO && status.coTriggered === true)) alerts.push({ kind: "co", name });
    if (flags.offline === true) alerts.push({ kind: "offline", name });
    else if (flags.lowBattery === true) alerts.push({ kind: "low_battery", name });
    if (status.tamper === true) alerts.push({ kind: "tamper", name });
    if (status.malfunction === true) alerts.push({ kind: "malfunction", name });
    if (sensor.type === TEMPERATURE && typeof status.temperature === "number" && Number.isFinite(status.temperature)) {
      temperatures.push({ name, degrees: Math.round(status.temperature) });
    }
  }
  // Most urgent first: water, smoke and CO before doors, batteries last.
  const order: SecurityAlertKind[] = ["alarm", "smoke", "co", "leak", "temperature", "open", "tamper", "malfunction", "offline", "low_battery"];
  alerts.sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind));
  return { alerts: alerts.slice(0, 20), temperatures: temperatures.slice(0, 10) };
}

// ── the session: one cached access token per household ───────────────────────

export interface SimplisafeTokenStore {
  /** `version` identifies the stored login (its updated_at); writes back pass it so they never touch a newer connection. */
  load(householdId: number): Promise<{ refreshToken: string; userId: string; needsReconnect: boolean; version?: unknown } | null>;
  saveRefreshToken(householdId: number, refreshToken: string, version?: unknown): Promise<void>;
  markNeedsReconnect(householdId: number, version?: unknown): Promise<void>;
}

const accessTokens = new Map<number, { token: string; userId: string; expiresAt: number }>();
const refreshing = new Map<number, Promise<{ token: string; userId: string }>>();
const generations = new Map<number, number>();

export function forgetSimplisafeSession(householdId: number): void {
  accessTokens.delete(householdId);
  refreshing.delete(householdId);
  generations.set(householdId, (generations.get(householdId) ?? 0) + 1);
}

async function sessionFor(householdId: number, store: SimplisafeTokenStore): Promise<{ token: string; userId: string }> {
  const cached = accessTokens.get(householdId);
  if (cached && cached.expiresAt - EXPIRY_MARGIN_MS > Date.now()) return cached;
  const pending = refreshing.get(householdId);
  if (pending) return pending;
  const generation = generations.get(householdId) ?? 0;
  const work = (async () => {
    const stored = await store.load(householdId);
    if (!stored) throw new SimplisafeError("not_connected", "not connected");
    if (stored.needsReconnect) throw new SimplisafeError("reconnect", "needs reconnecting");
    try {
      const tokens = await refreshSimplisafeToken(stored.refreshToken);
      if (tokens.refreshToken && tokens.refreshToken !== stored.refreshToken) {
        await store.saveRefreshToken(householdId, tokens.refreshToken, stored.version);
      }
      const session = { token: tokens.accessToken, userId: stored.userId };
      if ((generations.get(householdId) ?? 0) === generation) accessTokens.set(householdId, { ...session, expiresAt: tokens.expiresAt });
      return session;
    } catch (error) {
      // Stop using a refused login until a parent reconnects, so we never loop against SimpliSafe.
      if (error instanceof SimplisafeError && error.problem === "reconnect") await store.markNeedsReconnect(householdId, stored.version);
      throw error;
    }
  })();
  refreshing.set(householdId, work);
  try {
    return await work;
  } finally {
    if (refreshing.get(householdId) === work) refreshing.delete(householdId);
  }
}

/** Lists the account's active systems with a fresh token (used once when connecting, to check there is one). */
export async function countSimplisafeSystems(accessToken: string, userId: string): Promise<number> {
  const { status, body } = await apiGet(`users/${encodeURIComponent(userId)}/subscriptions?activeOnly=true`, accessToken);
  if (status === 429) throw new SimplisafeError("rate_limited", "subscriptions rate-limited");
  if (status !== 200) throw new SimplisafeError("unavailable", `subscriptions said ${status}`);
  return parseSubscriptions(body).length;
}

/**
 * Every active system's status and sensor alerts. Two kinds of read only:
 * the account's subscriptions, and each system's sensors as SimpliSafe last
 * heard them (`forceUpdate=false`, so the base station isn't woken).
 */
export async function fetchSimplisafeSystems(householdId: number, store: SimplisafeTokenStore): Promise<SecuritySystem[]> {
  let session = await sessionFor(householdId, store);
  const get = async (path: string) => {
    let result = await apiGet(path, session.token);
    if (result.status === 401) {
      // The access token expired early or was revoked: get a fresh one and try once more.
      accessTokens.delete(householdId);
      session = await sessionFor(householdId, store);
      result = await apiGet(path, session.token);
    }
    if (result.status === 429) throw new SimplisafeError("rate_limited", "rate-limited");
    if (result.status !== 200) throw new SimplisafeError("unavailable", `SimpliSafe said ${result.status}`);
    return result.body;
  };
  const subscriptions = parseSubscriptions(await get(`users/${encodeURIComponent(session.userId)}/subscriptions?activeOnly=true`));
  const systems: SecuritySystem[] = [];
  for (const subscription of subscriptions.slice(0, 5)) {
    let sensors: ReturnType<typeof parseSensors> = { alerts: [], temperatures: [] };
    if (subscription.version === 3) {
      // A sensor read failing still leaves the armed/alarm status worth showing.
      try {
        sensors = parseSensors(await get(`ss3/subscriptions/${subscription.sid}/sensors?forceUpdate=false`));
      } catch (error) {
        if (error instanceof SimplisafeError && (error.problem === "reconnect" || error.problem === "rate_limited")) throw error;
      }
    }
    const alerts = subscription.alarming ? [{ kind: "alarm" as const, name: "Alarm" }, ...sensors.alerts] : sensors.alerts;
    systems.push({ place: subscription.place, state: subscription.state, alarming: subscription.alarming, alerts, temperatures: sensors.temperatures });
  }
  return systems;
}
