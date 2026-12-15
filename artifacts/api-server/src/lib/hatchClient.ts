// Read-only client for Hatch's unofficial cloud API, ported from the
// maintained community library https://github.com/dahlb/hatch_rest_api
// (see src/hatch_rest_api/hatch.py and scheduled_routine.py). Hatch has no
// public API, so this can break without notice; every failure is contained so
// it never takes the rest of HomeHub with it.
//
// The login comes from the household (entered in the app, see hatchCredentials.ts).

import { createHash } from "node:crypto";

// HATCH_API_URL lets local tests point at a pretend Hatch server; it is ignored in production.
const API_URL_OVERRIDE = process.env.NODE_ENV !== "production" && process.env.HATCH_API_URL ? process.env.HATCH_API_URL : null;
const API_URL = API_URL_OVERRIDE ?? "https://data.hatchbaby.com/";
// The original Restore's alarm API: dahlb/hatch_rest_api tries data.hatchbaby.com first, then
// prod-sleep.hatchbaby.com (what Hatch's own app uses). A local fake serves both paths itself.
const RESTORE_ALARM_HOSTS = API_URL_OVERRIDE ? [API_URL_OVERRIDE] : [API_URL, "https://prod-sleep.hatchbaby.com/"];
const REQUEST_TIMEOUT_MS = 10_000;
const TOKEN_TTL_MS = 6 * 60 * 60_000;
const ALARMS_FRESH_MS = 5 * 60_000;
const ALARMS_STALE_OK_MS = 60 * 60_000;
// After a failed login, wait before trying again so a wrong password or a
// rate limit doesn't turn into a stream of login attempts.
const LOGIN_FAILURE_BACKOFF_MS = 15 * 60_000;
// After a refresh fails for another reason (Hatch signed us in but wouldn't list the
// lights), wait this long before asking again, so the Alarms page, the wall screen's
// school morning and voice don't each send Hatch a new round of requests.
const REFRESH_FAILURE_BACKOFF_MS = 60_000;

// Products asked for by default: the list dahlb/hatch_rest_api asks for ("restore" is the
// original Restore). The account's own list (from its member record) is added to this, so a
// model this code doesn't know by name is still returned; if Hatch refuses that longer list,
// it's asked again without the extras (see fetchDevices).
export const IOT_PRODUCTS = ["restMini", "restPlus", "riot", "riotPlus", "restBaby", "restore", "restoreIot", "restoreV4", "restoreV5"];

const WEEKDAY_BITS: Array<[string, number]> = [
  ["Mon", 2], ["Tue", 4], ["Wed", 8], ["Thu", 16], ["Fri", 32], ["Sat", 64], ["Sun", 1],
];
const ALL_DAYS_MASK = 127;
const WEEKDAYS_ONLY_MASK = 2 | 4 | 8 | 16 | 32;
const WEEKENDS_MASK = 1 | 64;

export interface HatchAlarm {
  id: string;
  /** "wake": a wake-up alarm (Restore alarms, Rest "wake" routines). "bedtime": a Rest "sleep" routine. */
  kind: "wake" | "bedtime";
  name: string;
  enabled: boolean;
  /** 24-hour "HH:MM" local time on the device. */
  wakeTime: string | null;
  /** "Weekdays", "Every day", "Mon, Wed" … or "Once". */
  days: string;
  /** Hatch's own day bits (Sunday = 1, Monday = 2 … Saturday = 64); 0 means once. */
  daysMask: number;
}

export interface HatchDevice {
  /** Opaque id for the browser; the device's MAC address stays on the server. */
  id: string;
  name: string;
  product: string;
  /** Hatch's own name for the model, e.g. "Restore 3", when it gives one. */
  modelName: string | null;
  /** False only when Hatch's schedules for this device couldn't be read at all. */
  alarmsSupported: boolean;
  alarms: HatchAlarm[];
}

export interface HatchSnapshot {
  devices: HatchDevice[];
  fetchedAt: string;
  /** True when Hatch couldn't be reached and this is an older copy. */
  stale: boolean;
}

/** Where to note what Hatch returns for devices we can't read alarms from (e.g. a request logger). */
export interface HatchDiagnostics {
  info: (details: object, message: string) => void;
  /** Used for a failed refresh when given; otherwise that line goes to `info`. */
  warn?: (details: object, message: string) => void;
  /**
   * The hourly per-device line ("Hatch device with no wake-up schedule"), when given; otherwise
   * `info`. Lets a caller that drops `info` (the wall screen, voice) still report it.
   */
  notice?: (details: object, message: string) => void;
}

/** Which request a failure came from, for the log. */
export type HatchStep = "sign-in" | "member" | "devices" | "routines" | "alarms";

/** Why there's nothing to show, for the Alarms page: only "sign_in" means the saved login is wrong. */
export type HatchReadProblem = "sign_in" | "read" | "busy" | "unreachable";

/**
 * A sink that logs only failed refreshes, for callers without a request logger (the wall
 * screen's school morning, voice): their failures reach the server log, without the
 * per-refresh diagnostic lines.
 */
export function hatchFailuresOnly(sink: { warn: (details: object, message: string) => void; info: (details: object, message: string) => void }): HatchDiagnostics {
  return { info: () => {}, warn: (details, message) => sink.warn(details, message), notice: (details, message) => sink.info(details, message) };
}

// "Hatch device with no wake-up schedule" is noted at most once an hour per device (in memory),
// on whichever path refreshes first, and the extra look-ups below only run when it's noted.
const DEVICE_NOTICE_EVERY_MS = 60 * 60_000;
const deviceNoticedAt = new Map<string, number>();

function deviceNoticeDue(accountKey: string, mac: string, now = Date.now()): boolean {
  const key = `${accountKey}:${createHash("sha256").update(mac).digest("hex").slice(0, 16)}`;
  const last = deviceNoticedAt.get(key) ?? 0;
  if (now - last < DEVICE_NOTICE_EVERY_MS) return false;
  deviceNoticedAt.set(key, now);
  if (deviceNoticedAt.size > 500) for (const [k, at] of deviceNoticedAt) if (now - at >= DEVICE_NOTICE_EVERY_MS) deviceNoticedAt.delete(k);
  return true;
}

/** A reply's top-level field names, for diagnostics: names only, never values. */
function topKeys(body: unknown): string[] {
  return body && typeof body === "object" && !Array.isArray(body)
    ? Object.keys(body).filter(key => /^[A-Za-z0-9_]{1,30}$/.test(key)).slice(0, 20)
    : [];
}

/** How many of each routine `type` there are: type names and counts only. */
function typeCounts(items: Array<{ type?: unknown }>): Record<string, number> {
  const types: Record<string, number> = {};
  for (const item of items) {
    const type = typeof item.type === "string" && /^[A-Za-z0-9_-]{1,20}$/.test(item.type) ? item.type : "other";
    types[type] = (types[type] ?? 0) + 1;
  }
  return types;
}

export interface HatchAccount {
  /** Stable id for caching, e.g. "household:3". */
  key: string;
  email: string;
  password: string;
}

function maskOf(daysOfWeek: number | null | undefined): number {
  return typeof daysOfWeek === "number" && Number.isInteger(daysOfWeek) ? daysOfWeek & ALL_DAYS_MASK : 0;
}

export function daysOfWeekLabel(daysOfWeek: number | null | undefined): string {
  const mask = typeof daysOfWeek === "number" && Number.isInteger(daysOfWeek) ? daysOfWeek & ALL_DAYS_MASK : 0;
  if (mask === 0) return "Once";
  if (mask === WEEKDAYS_ONLY_MASK) return "Weekdays";
  if (mask === WEEKENDS_MASK) return "Weekends";
  if (mask === ALL_DAYS_MASK) return "Every day";
  return WEEKDAY_BITS.filter(([, bit]) => mask & bit).map(([name]) => name).join(", ");
}

/** The wake time is the end of the alarm's sunrise window; Hatch stores it as local wall-clock text. */
export function wakeTimeOf(alarm: { startTime?: string | null; endTime?: string | null }): string | null {
  // Restore uses "2026-05-08T07:30:00"; Rest uses "2026-01-07 06:45:00".
  const match = /[T ](\d{2}):(\d{2})/.exec(alarm.endTime ?? alarm.startTime ?? "");
  return match ? `${match[1]}:${match[2]}` : null;
}

interface RawDevice { macAddress?: string; name?: string; product?: string; productDevice?: { marketingName?: string | null } }
/** An original Restore's alarm, from service/app/alarm/v1/fetch/<mac>. `active: false` means deleted. */
interface RawRestoreAlarm {
  id?: number | string; active?: boolean; enabled?: boolean; daysOfWeek?: number | null; time?: string | null; isExpiredOneOff?: boolean;
}

/**
 * Where a device's alarms come from, by Hatch's product code (dahlb/hatch_rest_api):
 * the original Restore has its own alarm API; Restore (later first gen), 2 and 3 keep them as
 * "alarm" routines in routine/v3; everything else (the Rest models) keeps wake and sleep routines
 * in the untyped routine/v3 read.
 */
export function alarmSourceOf(product: string): "restore-alarms" | "typed-routines" | "routines" {
  if (product === "restore") return "restore-alarms";
  if (product === "restoreIot" || product === "restoreV4" || product === "restoreV5") return "typed-routines";
  return "routines";
}

/** An original Restore's alarms as routines buildDevice understands; deleted and spent one-offs are left out. */
export function restoreAlarmsAsRoutines(alarms: RawRestoreAlarm[]): RawAlarm[] {
  return alarms
    .filter(alarm => alarm && typeof alarm === "object" && alarm.id !== undefined && alarm.active !== false && alarm.isExpiredOneOff !== true)
    .map(alarm => ({ id: alarm.id, type: "alarm", name: "Alarm", enabled: alarm.enabled === true, startTime: typeof alarm.time === "string" ? alarm.time : null, endTime: null, daysOfWeek: alarm.daysOfWeek ?? 0 }));
}

interface RawAlarm {
  id?: number | string; name?: string; type?: string; enabled?: boolean;
  startTime?: string | null; endTime?: string | null; daysOfWeek?: number | null; displayOrder?: number | null;
}

interface AccountState {
  fingerprint: string;
  token: { value: string; at: number } | null;
  loginFailedAt: number;
  /** When Hatch last said no to the email and password (0 once it says yes). Settings → connections health reads it. */
  authRejectedAt: number;
  loginInFlight: Promise<string> | null;
  snapshot: { value: HatchSnapshot; at: number } | null;
  refreshInFlight: Promise<HatchSnapshot> | null;
  /** When the last refresh failed (0 once one works), and what kind of failure it was. */
  refreshFailedAt: number;
  refreshProblem: HatchReadProblem | null;
}

const accounts = new Map<string, AccountState>();

/** Thrown when Hatch itself rejects the email and password. */
export class HatchAuthError extends Error { override name = "HatchAuthError"; }

function stateFor(account: HatchAccount): AccountState {
  const fingerprint = createHash("sha256").update(`${account.email}\n${account.password}`).digest("hex");
  let state = accounts.get(account.key);
  // New credentials for the same household: start clean rather than reuse the old session.
  if (!state || state.fingerprint !== fingerprint) {
    state = { fingerprint, token: null, loginFailedAt: 0, authRejectedAt: 0, loginInFlight: null, snapshot: null, refreshInFlight: null, refreshFailedAt: 0, refreshProblem: null };
    accounts.set(account.key, state);
  }
  return state;
}

/**
 * Whether Hatch refused this account's saved email and password on its last
 * sign-in. Read-only, from memory: never contacts Hatch. Saving a new login
 * starts a fresh state, which clears it.
 */
export function hatchSignInRejected(key: string): boolean {
  return (accounts.get(key)?.authRejectedAt ?? 0) > 0;
}

/**
 * Why the last refresh for this account came back empty, or null if it didn't fail.
 * From memory only. "read" means Hatch accepted the email and password but HomeHub
 * couldn't read the lights, so the parent should not be told to sign in again.
 */
export function hatchReadProblem(key: string): HatchReadProblem | null {
  const state = accounts.get(key);
  if (!state) return null;
  if (state.authRejectedAt > 0) return "sign_in";
  return state.refreshFailedAt > 0 ? state.refreshProblem : null;
}

export function forgetHatchAccount(key: string): void {
  accounts.delete(key);
}

/** Hatch asked us to slow down (HTTP 429). */
export class HatchRateError extends Error { override name = "HatchRateError"; }
/** Hatch understood the request and said no: bad input, bad login, or an error payload. */
export class HatchRejectedError extends Error { override name = "HatchRejectedError"; }

/**
 * What a failed request said, for the log: HTTP status, Hatch's own errorCode, and
 * which request it was. Never bodies, messages, tokens, emails or MAC addresses.
 */
interface HatchFailureDetails { httpStatus?: number; errorCode?: string; step?: HatchStep }

function noteFailure<E extends Error>(error: E, details: HatchFailureDetails): E {
  const target = error as E & HatchFailureDetails;
  if (details.httpStatus !== undefined && target.httpStatus === undefined) target.httpStatus = details.httpStatus;
  if (details.errorCode !== undefined && target.errorCode === undefined) target.errorCode = details.errorCode;
  if (details.step !== undefined && target.step === undefined) target.step = details.step;
  return error;
}

/** Hatch's errorCode, kept only when it's a short code (it is "1001"-style), never free text. */
function safeErrorCode(value: unknown): string | undefined {
  if (typeof value !== "string" && typeof value !== "number") return undefined;
  const code = String(value);
  return /^[A-Za-z0-9_.-]{1,24}$/.test(code) ? code : undefined;
}

/** The log line for a failed refresh. Exported for tests. */
export function hatchFailureDetails(error: unknown): { errorClass: string; errorCode: string | null; httpStatus: number | null; step: HatchStep | null; causeCode: string | null } {
  const details = (error && typeof error === "object" ? error : {}) as HatchFailureDetails & { cause?: { code?: unknown } };
  const errorClass = error instanceof Error ? error.name : typeof error;
  // A network failure's cause carries a code like ECONNRESET or UND_ERR_CONNECT_TIMEOUT.
  const causeCode = details.cause && typeof details.cause === "object" ? safeErrorCode(details.cause.code) ?? null : null;
  return {
    errorClass: /^[A-Za-z0-9_]{1,40}$/.test(errorClass) ? errorClass : "Error",
    errorCode: details.errorCode ?? null,
    httpStatus: typeof details.httpStatus === "number" ? details.httpStatus : null,
    step: details.step ?? null,
    causeCode,
  };
}

// Hatch doesn't rely on HTTP status codes alone (see dahlb/hatch_rest_api,
// hatch.py): replies carry `status: "success"`, and an expired session is
// `errorCode: "1001"` inside the JSON. Both styles are handled here.
async function hatchFetch(path: string, init: { method?: string; body?: unknown; token?: string; params?: URLSearchParams } = {}): Promise<unknown> {
  const url = new URL(path, API_URL);
  init.params?.forEach((value, key) => url.searchParams.append(key, value));
  const response = await fetch(url, {
    method: init.method ?? "GET",
    headers: {
      "User-Agent": "hatch_rest_api",
      ...(init.body !== undefined ? { "Content-Type": "application/json" } : {}),
      ...(init.token ? { "X-HatchBaby-Auth": init.token } : {}),
    },
    body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  const httpStatus = response.status;
  if (httpStatus === 429) throw noteFailure(new HatchRateError("Hatch is rate limiting requests"), { httpStatus });

  const json = await response.json().catch(() => null) as { status?: unknown; errorCode?: unknown; message?: unknown } | null;
  if (json && typeof json === "object" && "status" in json && json.status !== "success") {
    const errorCode = safeErrorCode(json.errorCode);
    if (String(json.errorCode) === "1001") throw noteFailure(new HatchAuthError("Hatch says the session is no longer valid"), { httpStatus, errorCode });
    throw noteFailure(new HatchRejectedError(`Hatch error ${errorCode ?? httpStatus}`), { httpStatus, errorCode });
  }
  if (httpStatus === 401 || httpStatus === 403) throw noteFailure(new HatchAuthError(`Hatch refused the request (${httpStatus})`), { httpStatus });
  if (httpStatus >= 400 && httpStatus < 500) throw noteFailure(new HatchRejectedError(`Hatch rejected the request (${httpStatus})`), { httpStatus });
  if (!response.ok) throw noteFailure(new Error(`Hatch returned ${httpStatus}`), { httpStatus });
  if (json === null) throw noteFailure(new Error("Hatch sent a reply that isn't JSON"), { httpStatus });
  return json;
}

async function requestToken(email: string, password: string): Promise<string> {
  try {
    const body = await hatchFetch("public/v1/login", { method: "POST", body: { email, password } }) as { token?: string };
    if (!body.token) throw new HatchAuthError("Hatch sign-in returned no token");
    return body.token;
  } catch (error) {
    // At sign-in, Hatch saying "no" in any form means the email or password was not accepted.
    if (error instanceof HatchRejectedError) throw noteFailure(new HatchAuthError(error.message), { ...(error as HatchFailureDetails), step: "sign-in" });
    throw error instanceof Error ? noteFailure(error, { step: "sign-in" }) : error;
  }
}

/**
 * Checks an email and password against Hatch without touching any cached
 * session. Throws HatchAuthError if Hatch says no, another Error if it can't be reached.
 */
export async function verifyHatchLogin(email: string, password: string): Promise<void> {
  await requestToken(email, password);
}

async function login(account: HatchAccount, state: AccountState): Promise<string> {
  if (state.token && Date.now() - state.token.at < TOKEN_TTL_MS) return state.token.value;
  if (state.loginInFlight) return state.loginInFlight;
  if (Date.now() - state.loginFailedAt < LOGIN_FAILURE_BACKOFF_MS) throw new Error("Hatch sign-in failed recently; waiting before trying again");
  state.loginInFlight = (async () => {
    try {
      const value = await requestToken(account.email, account.password);
      state.token = { value, at: Date.now() };
      state.authRejectedAt = 0;
      return value;
    } catch (error) {
      state.loginFailedAt = Date.now();
      if (error instanceof HatchAuthError) state.authRejectedAt = Date.now();
      throw error;
    } finally {
      state.loginInFlight = null;
    }
  })();
  return state.loginInFlight;
}

async function authorizedGet(account: HatchAccount, state: AccountState, step: HatchStep, path: string, params: URLSearchParams): Promise<unknown> {
  const tag = (error: unknown) => (error instanceof Error ? noteFailure(error, { step }) : error);
  try {
    return await hatchFetch(path, { token: await login(account, state), params });
  } catch (error) {
    // Sign-in errors already say "sign-in"; anything else is this request's.
    if (!(error instanceof HatchAuthError) || (error as HatchFailureDetails).step === "sign-in") throw tag(error);
    state.token = null;
    try {
      return await hatchFetch(path, { token: await login(account, state), params });
    } catch (retryError) {
      throw tag(retryError);
    }
  }
}

const LOCATION_KEY = /location|home|room|space|group|label/i;
const SHOWN_CODE_KEY = /^(products?|marketingName)$/;
const NEVER_SHOWN_KEY = /mac|thing|email|token|password|phone|address|serial|secret|key/i;

/**
 * A description of a reply's structure for diagnostics: field names and types,
 * plus short values only for fields that look like locations. Never includes
 * anything that looks personal or like a credential or device identifier.
 */
export function shapeOf(value: unknown, depth = 0, key = ""): unknown {
  if (Array.isArray(value)) {
    if (SHOWN_CODE_KEY.test(key) && value.every(item => typeof item === "string")) return value.slice(0, 12).map(item => String(item).slice(0, 40));
    return { array: value.length, first: value.length ? shapeOf(value[0], depth + 1, key) : null };
  }
  if (value && typeof value === "object") {
    if (depth >= 4) return "{…}";
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, shapeOf(v, depth + 1, k)]));
  }
  if ((SHOWN_CODE_KEY.test(key) || LOCATION_KEY.test(key)) && !NEVER_SHOWN_KEY.test(key) && (typeof value === "string" || typeof value === "number")) return String(value).slice(0, 60);
  return value === null ? "null" : typeof value;
}

const WAKE_TYPES = new Set(["alarm", "wake"]);

/** `routines` is everything Hatch holds for the device, or null if it couldn't be read. */
export function buildDevice(raw: RawDevice, routines: RawAlarm[] | null): HatchDevice | null {
  if (!raw.macAddress || !raw.product) return null;
  const usable = (routines ?? []).filter(routine => routine.id !== undefined);
  const wake: HatchAlarm[] = usable
    .filter(routine => WAKE_TYPES.has(routine.type ?? ""))
    .sort((a, b) => (a.displayOrder ?? Infinity) - (b.displayOrder ?? Infinity))
    .map(routine => ({
      id: String(routine.id),
      kind: "wake" as const,
      name: routine.name?.trim() || "Alarm",
      enabled: routine.enabled === true,
      wakeTime: wakeTimeOf(routine),
      days: daysOfWeekLabel(routine.daysOfWeek),
      daysMask: maskOf(routine.daysOfWeek),
    }));
  // Rest models list the same bedtime more than once (one per sound); show each time and days once.
  const seenBedtimes = new Set<string>();
  const bedtimes: HatchAlarm[] = usable
    .filter(routine => routine.type === "sleep" && wakeTimeOf(routine) !== null)
    .sort((a, b) => (a.displayOrder ?? Infinity) - (b.displayOrder ?? Infinity))
    .filter(routine => {
      const key = `${wakeTimeOf(routine)}|${routine.daysOfWeek ?? 0}|${routine.enabled === true}`;
      if (seenBedtimes.has(key)) return false;
      seenBedtimes.add(key);
      return true;
    })
    .map(routine => ({
      id: String(routine.id),
      kind: "bedtime" as const,
      name: routine.name?.trim() || "Bedtime",
      enabled: routine.enabled === true,
      wakeTime: wakeTimeOf(routine),
      days: daysOfWeekLabel(routine.daysOfWeek),
      daysMask: maskOf(routine.daysOfWeek),
    }));
  return {
    id: Buffer.from(raw.macAddress).toString("base64url"),
    name: raw.name?.trim() || "Hatch",
    product: raw.product,
    // Hatch's marketingName has been seen to disagree with the product code (an original Restore
    // labelled "Restore 3"), so a product code we know names the model; the page shows its own
    // name for it. Hatch's name is used only for a product this code doesn't know.
    modelName: IOT_PRODUCTS.includes(raw.product) ? null : raw.productDevice?.marketingName?.trim() || null,
    alarmsSupported: routines !== null,
    alarms: [...wake, ...bedtimes],
  };
}

/** An original Restore's alarms, from data.hatchbaby.com, else prod-sleep.hatchbaby.com (as Hatch's app). */
async function restoreAlarms(account: HatchAccount, state: AccountState, mac: string): Promise<RawRestoreAlarm[]> {
  let lastError: unknown = null;
  for (const host of RESTORE_ALARM_HOSTS) {
    try {
      const body = await authorizedGet(account, state, "alarms", new URL(`service/app/alarm/v1/fetch/${encodeURIComponent(mac)}`, host).toString(), new URLSearchParams()) as { payload?: unknown };
      if (Array.isArray(body.payload)) return body.payload.filter((item): item is RawRestoreAlarm => !!item && typeof item === "object");
      lastError = noteFailure(new Error("Hatch's alarm list wasn't a list"), { step: "alarms" });
    } catch (error) {
      if (error instanceof HatchRateError || error instanceof HatchAuthError) throw error;
      lastError = error;
    }
  }
  throw lastError;
}

type LookResult = { ok: true; keys: string[]; payloadKeys: string[] | "array"; count: number; types?: Record<string, number>; active?: number; enabled?: number }
  | ({ ok: false } & ReturnType<typeof hatchFailureDetails>);

/**
 * Diagnostics for a Restore with no schedule found: what routine/v3 types=alarm (unless already
 * asked), routine/v2 types=routine and alarm/v1 return for it. Counts and field names only.
 * Read-only, once an hour per device at most (deviceNoticeDue), and never fails the refresh.
 */
async function lookElsewhere(account: HatchAccount, state: AccountState, mac: string, askTyped: boolean): Promise<Record<string, LookResult>> {
  const look = async (path: string, params: URLSearchParams, extra?: (items: Array<Record<string, unknown>>) => Partial<LookResult>): Promise<LookResult> => {
    try {
      const body = await authorizedGet(account, state, "routines", path, params);
      const payload = (body as { payload?: unknown } | null)?.payload;
      const items = Array.isArray(payload) ? payload.filter((item): item is Record<string, unknown> => !!item && typeof item === "object") : [];
      return { ok: true, keys: topKeys(body), payloadKeys: Array.isArray(payload) ? "array" : topKeys(payload), count: items.length, ...(extra ? extra(items) : {}) } as LookResult;
    } catch (error) {
      return { ok: false, ...hatchFailureDetails(error) };
    }
  };
  const results: Record<string, LookResult> = {};
  if (askTyped) results.routineV3Alarm = await look("service/app/routine/v3/fetch", new URLSearchParams({ macAddress: mac, types: "alarm" }), items => ({ types: typeCounts(items) }));
  results.routineV2Routine = await look("service/app/routine/v2/fetch", new URLSearchParams({ macAddress: mac, types: "routine" }), items => ({ types: typeCounts(items) }));
  results.alarmV1 = await look(`service/app/alarm/v1/fetch/${encodeURIComponent(mac)}`, new URLSearchParams(), items => ({
    active: items.filter(item => item.active !== false).length,
    enabled: items.filter(item => item.active !== false && item.enabled === true).length,
  }));
  return results;
}

async function deviceList(account: HatchAccount, state: AccountState, products: string[]): Promise<RawDevice[]> {
  const params = new URLSearchParams();
  products.forEach(product => params.append("iotProducts", product));
  const body = await authorizedGet(account, state, "devices", "service/app/iotDevice/v2/fetch", params) as { payload?: unknown };
  // Anything that isn't a device-shaped object is skipped, never fatal.
  return Array.isArray(body.payload) ? body.payload.filter((item): item is RawDevice => !!item && typeof item === "object" && !Array.isArray(item)) : [];
}

/**
 * The account's devices. Hatch refuses the whole request when one product in it is one it
 * doesn't take, so: every product (ours plus the account's own), then ours only, then each of
 * ours on its own, so one product Hatch won't list can never empty the list. A rate limit or a
 * refused session stops at once; an outage (5xx, timeout) isn't retried.
 */
async function fetchDevices(account: HatchAccount, state: AccountState, ownedProducts: string[], log?: HatchDiagnostics): Promise<{ devices: RawDevice[]; tried: string }> {
  const extras = ownedProducts.filter(product => !IOT_PRODUCTS.includes(product));
  const refused = (error: unknown) => error instanceof HatchRejectedError;
  if (extras.length > 0) {
    try {
      return { devices: await deviceList(account, state, [...IOT_PRODUCTS, ...extras]), tried: "all" };
    } catch (error) {
      if (!refused(error)) throw error;
      log?.info({ ...hatchFailureDetails(error), extras }, "Hatch refused the account's own products; asking for the usual ones");
    }
  }
  try {
    return { devices: await deviceList(account, state, IOT_PRODUCTS), tried: "usual" };
  } catch (error) {
    if (!refused(error)) throw error;
    log?.info(hatchFailureDetails(error), "Hatch refused the usual product list; asking one product at a time");
  }
  const seen = new Set<string>();
  const devices: RawDevice[] = [];
  const refusedProducts: string[] = [];
  let lastError: unknown = null;
  for (const product of IOT_PRODUCTS) {
    try {
      for (const device of await deviceList(account, state, [product])) {
        const mac = typeof device.macAddress === "string" ? device.macAddress : "";
        if (mac && seen.has(mac)) continue;
        if (mac) seen.add(mac);
        devices.push(device);
      }
    } catch (error) {
      if (!refused(error)) throw error;
      refusedProducts.push(product);
      lastError = error;
    }
  }
  if (refusedProducts.length === IOT_PRODUCTS.length) throw lastError;
  if (refusedProducts.length > 0) log?.info({ refusedProducts }, "Hatch refused some products");
  return { devices, tried: "one by one" };
}

async function fetchSnapshot(account: HatchAccount, state: AccountState, log?: HatchDiagnostics): Promise<HatchSnapshot> {
  // Sign in first, so a failure here is reported as sign-in rather than as the first read.
  await login(account, state).catch(error => { throw error instanceof Error ? noteFailure(error, { step: "sign-in" }) : error; });
  // Ask for every product the account owns, not just the ones this code knows by name;
  // otherwise a newer model is silently left out of the list.
  let ownedProducts: string[] = [];
  let memberPayload: unknown = null;
  try {
    const member = await authorizedGet(account, state, "member", "service/app/v2/member", new URLSearchParams()) as { payload?: { products?: unknown } };
    memberPayload = member.payload;
    const products = member.payload?.products;
    if (Array.isArray(products)) ownedProducts = products.filter((item): item is string => typeof item === "string" && /^[A-Za-z0-9_-]{1,40}$/.test(item));
  } catch (error) {
    if (error instanceof HatchRateError) throw error;
    log?.info(hatchFailureDetails(error), "Hatch account look-up failed");
  }
  const { devices: rawDevices, tried } = await fetchDevices(account, state, ownedProducts, log);

  log?.info({
    memberShape: shapeOf(memberPayload),
    deviceShape: shapeOf(rawDevices[0]),
    deviceCount: rawDevices.length,
    ownedProducts,
    productsAsked: tried,
  }, "Hatch account shape");

  const devices: HatchDevice[] = [];
  const listOf = <T>(body: unknown): T[] => {
    const payload = (body as { payload?: unknown } | null)?.payload;
    return Array.isArray(payload) ? payload.filter((item): item is T => !!item && typeof item === "object") : [];
  };
  const payloadKeys = (body: unknown) => {
    const payload = (body as { payload?: unknown } | null)?.payload;
    return Array.isArray(payload) ? "array" : topKeys(payload);
  };
  for (const raw of rawDevices) {
    let routines: RawAlarm[] | null = null;
    const product = typeof raw.product === "string" ? raw.product : "";
    const source = alarmSourceOf(product);
    let typedAlarmCount: number | null = null;
    let typedTypes: Record<string, number> | null = null;
    let replyKeys: string[] = [];
    let replyPayload: unknown = null;
    if (typeof raw.macAddress === "string" && raw.macAddress) {
      const mac = raw.macAddress;
      try {
        if (source === "restore-alarms") {
          routines = restoreAlarmsAsRoutines(await restoreAlarms(account, state, mac));
        } else {
          // Everything Hatch holds for the device; wake-ups and bedtimes are picked out by type.
          const body = await authorizedGet(account, state, "routines", "service/app/routine/v3/fetch", new URLSearchParams({ macAddress: mac }));
          replyKeys = topKeys(body);
          replyPayload = payloadKeys(body);
          routines = listOf<RawAlarm>(body);
          // Restores keep their alarms as "alarm" routines, which the untyped read may leave out.
          if (source === "typed-routines" && !routines.some(routine => WAKE_TYPES.has(routine.type ?? ""))) {
            try {
              const typed = listOf<RawAlarm>(await authorizedGet(account, state, "routines", "service/app/routine/v3/fetch", new URLSearchParams({ macAddress: mac, types: "alarm" })));
              typedAlarmCount = typed.length;
              typedTypes = typeCounts(typed);
              const known = new Set(routines.map(routine => String(routine.id)));
              routines = [...routines, ...typed.filter(routine => !known.has(String(routine.id))).map(routine => ({ ...routine, type: routine.type ?? "alarm" }))];
            } catch (error) {
              if (error instanceof HatchRateError) throw error;
              log?.info({ ...hatchFailureDetails(error), product: product.slice(0, 40) }, "Hatch device alarm routines couldn't be read");
            }
          }
        }
      } catch (error) {
        if (error instanceof HatchRateError) throw error;
        // One device failing shouldn't hide the others; it shows as "couldn't read its schedules".
        log?.info({ ...hatchFailureDetails(error), product: product.slice(0, 40) }, "Hatch device schedules couldn't be read");
        routines = null;
      }
    }
    let device: HatchDevice | null = null;
    try {
      device = buildDevice(raw, routines);
    } catch {
      device = null; // an odd-shaped device is left out rather than emptying the list
    }
    if (device) devices.push(device);
    const mac = typeof raw.macAddress === "string" ? raw.macAddress : "";
    if (log && product && mac && routines && device && !device.alarms.some(alarm => alarm.kind === "wake") && deviceNoticeDue(account.key, mac)) {
      // A Restore (any but the original, which has its own alarm API) with no wake-up: look once in
      // the other places Hatch keeps schedules, so one deploy shows where this one's live. Counts only;
      // what these find isn't shown yet.
      const elsewhere = source !== "restore-alarms" && /^restore/i.test(product)
        ? await lookElsewhere(account, state, mac, typedAlarmCount === null)
        : null;
      const marketingName = raw.productDevice?.marketingName;
      // Counts, codes and field names only: never names, times, MAC addresses or ids.
      (log.notice ?? log.info).call(log, {
        product: product.slice(0, 40),
        marketingName: typeof marketingName === "string" ? marketingName.slice(0, 40) : null,
        alarmSource: source,
        replyKeys,
        payloadKeys: replyPayload,
        routineCount: routines.length,
        types: typeCounts(routines),
        typedAlarmCount,
        typedTypes,
        alarmCount: device.alarms.length,
        ...(elsewhere ? { elsewhere } : {}),
      }, "Hatch device with no wake-up schedule");
    }
  }
  return { devices, fetchedAt: new Date().toISOString(), stale: false };
}

function problemOf(error: unknown, state: AccountState): HatchReadProblem {
  if (error instanceof HatchRateError) return "busy";
  if (state.authRejectedAt > 0) return "sign_in";
  // Hatch gave us a session, so the email and password are fine: the reading failed.
  return state.token ? "read" : "unreachable";
}

/**
 * Returns Hatch devices and alarms, or null when there's no login or Hatch can't be reached and nothing is cached.
 * `freshMs` lets a caller that only needs schedules (the wall screen's school morning) take an older copy
 * rather than ask Hatch again every 5 minutes.
 */
export async function getHatchSnapshot(account: HatchAccount | null, log?: HatchDiagnostics, options: { freshMs?: number } = {}): Promise<HatchSnapshot | null> {
  if (!account) return null;
  const state = stateFor(account);
  if (state.snapshot && Date.now() - state.snapshot.at < Math.max(ALARMS_FRESH_MS, options.freshMs ?? 0)) return state.snapshot.value;
  const staleCopy = () => (state.snapshot && Date.now() - state.snapshot.at < ALARMS_STALE_OK_MS ? { ...state.snapshot.value, stale: true } : null);
  // A refresh failed a moment ago: don't ask Hatch again yet.
  if (!state.refreshInFlight && Date.now() - state.refreshFailedAt < REFRESH_FAILURE_BACKOFF_MS) return staleCopy();
  if (!state.refreshInFlight) {
    state.refreshInFlight = fetchSnapshot(account, state, log)
      .then(value => {
        state.snapshot = { value, at: Date.now() };
        state.refreshFailedAt = 0;
        state.refreshProblem = null;
        return value;
      })
      .catch(error => {
        state.refreshFailedAt = Date.now();
        state.refreshProblem = problemOf(error, state);
        // One line per failed refresh: what kind of error, Hatch's code, the HTTP status and
        // which request. Never the email, password, token, MAC address or any reply body.
        const details = { ...hatchFailureDetails(error), problem: state.refreshProblem, hadCopy: state.snapshot !== null };
        (log?.warn ?? log?.info)?.call(log, details, "Hatch refresh failed");
        throw error;
      })
      .finally(() => { state.refreshInFlight = null; });
  }
  try {
    return await state.refreshInFlight;
  } catch {
    return staleCopy();
  }
}
