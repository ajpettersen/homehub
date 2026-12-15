// Client for Hatch's unofficial cloud API, ported from the maintained
// community library https://github.com/dahlb/hatch_rest_api (see
// src/hatch_rest_api/hatch.py and scheduled_routine.py). Hatch has no public
// API, so this can break without notice; every failure is contained so it
// never takes the rest of HomeHub with it. It reads every light's schedules,
// and changes only what that library changes over HTTP: the "alarm" routines
// of Restore (1st gen IoT), Restore 2 and Restore 3 (editHatchAlarm, below).
//
// The login comes from the household (entered in the app, see hatchCredentials.ts).

import { createHash, createHmac } from "node:crypto";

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
  /** Whether HomeHub can turn it on or off and change its time and days (editHatchAlarm). */
  editable: boolean;
}

export interface HatchDevice {
  /** Opaque id for the browser (hatchDeviceKey: an HMAC of the MAC address); the MAC stays on the server. */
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
  id?: number | string; name?: string; type?: string; enabled?: boolean; active?: boolean;
  startTime?: string | null; endTime?: string | null; daysOfWeek?: number | null; displayOrder?: number | null;
  steps?: unknown;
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
  /** Each device id's MAC and product, from the last read: kept here, never sent to a browser. */
  devices: Map<string, { mac: string; product: string }>;
}

const accounts = new Map<string, AccountState>();

/** Thrown when Hatch itself rejects the email and password. */
export class HatchAuthError extends Error { override name = "HatchAuthError"; }

function stateFor(account: HatchAccount): AccountState {
  const fingerprint = createHash("sha256").update(`${account.email}\n${account.password}`).digest("hex");
  let state = accounts.get(account.key);
  // New credentials for the same household: start clean rather than reuse the old session.
  if (!state || state.fingerprint !== fingerprint) {
    state = { fingerprint, token: null, loginFailedAt: 0, authRejectedAt: 0, loginInFlight: null, snapshot: null, refreshInFlight: null, refreshFailedAt: 0, refreshProblem: null, devices: new Map() };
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

/**
 * A light's opaque id: an HMAC (SESSION_SECRET) of its MAC address. The browser and
 * hatch_light_owners (migration 0127) only ever see this, never the MAC.
 */
export function hatchDeviceKey(mac: string): string {
  return createHmac("sha256", process.env.SESSION_SECRET || "homehub-hatch-dev").update(`hatch-device-v1:${mac}`).digest("base64url").slice(0, 22);
}

/** A wake-up as the page shows it. An "alarm" routine with no endTime wakes at the end of its sunrise. */
function wakeAlarmOf(routine: RawAlarm, product: string): HatchAlarm {
  const isAlarm = routine.type === "alarm";
  const sunrise = isAlarm && routine.endTime == null ? sunriseSeconds(routine) : null;
  const start = sunrise !== null ? parseLocalTime(routine.startTime) : null;
  return {
    id: String(routine.id),
    kind: "wake",
    name: routine.name?.trim() || "Alarm",
    enabled: routine.enabled === true,
    wakeTime: start && sunrise !== null ? hhmm(start.ms + sunrise * 1000) : wakeTimeOf(routine),
    days: daysOfWeekLabel(routine.daysOfWeek),
    daysMask: maskOf(routine.daysOfWeek),
    editable: isAlarm && canEditAlarmsOf(product) && alarmEditProblem(routine) === null,
  };
}

/** `routines` is everything Hatch holds for the device, or null if it couldn't be read. */
export function buildDevice(raw: RawDevice, routines: RawAlarm[] | null): HatchDevice | null {
  if (typeof raw.macAddress !== "string" || !raw.macAddress || typeof raw.product !== "string" || !raw.product) return null;
  const product = raw.product;
  const usable = (routines ?? []).filter(routine => routine.id !== undefined);
  const wake: HatchAlarm[] = usable
    .filter(routine => WAKE_TYPES.has(routine.type ?? ""))
    .sort((a, b) => (a.displayOrder ?? Infinity) - (b.displayOrder ?? Infinity))
    .map(routine => wakeAlarmOf(routine, product));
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
      // No documented way to change a Rest's routines (see editHatchAlarm).
      editable: false,
    }));
  return {
    id: hatchDeviceKey(raw.macAddress),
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
    if (device) {
      devices.push(device);
      state.devices.set(device.id, { mac: raw.macAddress as string, product });
    }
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

// ─────────────────────────────────────────────────────────────────────────────
// Changing an alarm (Kids → Alarms, parents only; routes/hatch.ts).
//
// Only what dahlb/hatch_rest_api itself changes over HTTP, exactly as it does
// (scheduled_routine.py, hatch.py): an "alarm" routine of a Restore (1st gen
// IoT, "restoreIot"), Restore 2 ("restoreV4") or Restore 3 ("restoreV5"),
// through POST service/app/routine/v2/editMultiple {mrds: [one alarm], type:
// "alarm"}, then POST service/app/v2/dataVersion when Hatch asks for it.
// Everything else stays read-only:
//  - the original Restore ("restore", alarm/v1): the library has the app
//    sync the device's alarm ids over AWS IoT (MQTT) before saving, which
//    HomeHub can't do; saving without it could leave the light out of step;
//  - Rest models' wake and sleep routines: no write is documented anywhere.
// Unverified against real lights (HomeHub was built against a fake Hatch).
// Never retried: a write that may have reached Hatch is never sent twice.

/** The products whose alarms HomeHub can change (SCHEDULED_ROUTINE_ALARM_PRODUCTS in the library). */
const EDITABLE_ALARM_PRODUCTS = new Set(["restoreIot", "restoreV4", "restoreV5"]);
export function canEditAlarmsOf(product: string): boolean {
  return EDITABLE_ALARM_PRODUCTS.has(product);
}

/** A device-local "YYYY-MM-DD HH:MM[:SS]" or "…THH:MM[:SS]" time; ms is that wall-clock time read as UTC. */
interface LocalTime { ms: number; sep: "T" | " "; seconds: boolean }
const LOCAL_TIME = /^(\d{4})-(\d{2})-(\d{2})([T ])(\d{2}):(\d{2})(?::(\d{2}))?$/;

function parseLocalTime(value: unknown): LocalTime | null {
  if (typeof value !== "string") return null;
  const m = LOCAL_TIME.exec(value);
  if (!m) return null;
  const [, y, mo, d, sep, h, mi, sec] = m;
  const ms = Date.UTC(Number(y), Number(mo) - 1, Number(d), Number(h), Number(mi), Number(sec ?? 0));
  const back = new Date(ms);
  if (back.getUTCDate() !== Number(d) || back.getUTCHours() !== Number(h)) return null; // "2026-02-31", "25:00"
  return { ms, sep: sep as "T" | " ", seconds: sec !== undefined };
}

const pad = (n: number) => String(n).padStart(2, "0");
function hhmm(ms: number): string {
  const date = new Date(ms);
  return `${pad(date.getUTCHours())}:${pad(date.getUTCMinutes())}`;
}

/** As the library's _format_like_original: the original's separator and precision. */
function formatLike(original: LocalTime, ms: number): string {
  const date = new Date(ms);
  const day = `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}`;
  const time = `${pad(date.getUTCHours())}:${pad(date.getUTCMinutes())}${original.seconds ? `:${pad(date.getUTCSeconds())}` : ""}`;
  return `${day}${original.sep}${time}`;
}

/** The sunrise's length in seconds from the alarm's steps (the library's _alarm_sunrise_duration_seconds), or null. */
function sunriseSeconds(alarm: { steps?: unknown }): number | null {
  const steps = Array.isArray(alarm.steps) ? alarm.steps.filter((step): step is Record<string, unknown> => !!step && typeof step === "object") : [];
  const duration = (step: Record<string, unknown>): number | null => {
    if (step.enabled === false) return null;
    const color = step.color as Record<string, unknown> | null | undefined;
    if (!color || typeof color !== "object" || color.ignore === true) return null;
    const value = color.duration;
    return typeof value === "number" && Number.isInteger(value) && value > 0 ? value : null;
  };
  const sunrise = steps.find(step => String(step.name ?? "").toLowerCase() === "sunrise" && duration(step) !== null);
  if (sunrise) return duration(sunrise);
  const any = steps.find(step => duration(step) !== null);
  return any ? duration(any) : null;
}

/**
 * Why HomeHub won't change this alarm, or null if it can: it must have an id and
 * times in a shape the library's arithmetic covers (a start, and an end or a sunrise
 * length). Anything odder is left to the Hatch app rather than guessed at.
 */
function alarmEditProblem(alarm: RawAlarm): string | null {
  if (alarm.id === undefined || alarm.id === null) return "no id";
  if (!parseLocalTime(alarm.startTime)) return "start time";
  if (alarm.endTime != null && !parseLocalTime(alarm.endTime)) return "end time";
  if (alarm.endTime == null && sunriseSeconds(alarm) === null) return "sunrise";
  return null;
}

/** The fields every edit sends back, as the library does (missing ones as null). */
function baseOf(alarm: RawAlarm): Record<string, unknown> {
  return {
    id: alarm.id,
    name: alarm.name ?? null,
    active: alarm.active ?? null,
    enabled: alarm.enabled ?? null,
    displayOrder: alarm.displayOrder ?? null,
    startTime: alarm.startTime ?? null,
    endTime: alarm.endTime ?? null,
  };
}

const isOneTime = (alarm: RawAlarm) => alarm.daysOfWeek === null || alarm.daysOfWeek === undefined || alarm.daysOfWeek === 0;

/** The first time-of-day `minutes` strictly after `now` (both device-local, as UTC ms). */
function nextAt(minutesOfDay: number, now: number): number {
  const day = new Date(now);
  const at = Date.UTC(day.getUTCFullYear(), day.getUTCMonth(), day.getUTCDate()) + minutesOfDay * 60_000;
  return at <= now ? at + 86_400_000 : at;
}
const minutesOf = (ms: number) => Math.floor((ms % 86_400_000) / 60_000);
const secondsInDay = (ms: number) => Math.floor((ms % 86_400_000) / 1000);
function nextAtSeconds(seconds: number, now: number): number {
  const day = new Date(now);
  const at = Date.UTC(day.getUTCFullYear(), day.getUTCMonth(), day.getUTCDate()) + seconds * 1000;
  return at <= now ? at + 86_400_000 : at;
}

/** Thrown when an edit can't be built from the alarm as Hatch holds it. */
export class HatchAlarmShapeError extends Error { override name = "HatchAlarmShapeError"; }

/** alarm_update_payload: on or off; a one-time alarm switched on moves to its next time. `now` is device-local. */
export function alarmEnabledPayload(alarm: RawAlarm, enabled: boolean, now: number): Record<string, unknown> {
  const payload = { ...baseOf(alarm), enabled };
  if (!enabled || !isOneTime(alarm)) return payload;
  const start = parseLocalTime(alarm.startTime);
  const end = parseLocalTime(alarm.endTime);
  if (end) {
    const nextEnd = nextAtSeconds(secondsInDay(end.ms), now);
    if (!start) return { ...payload, endTime: formatLike(end, nextEnd) };
    return { ...payload, startTime: formatLike(start, nextEnd - (end.ms - start.ms)), endTime: formatLike(end, nextEnd) };
  }
  if (!start) return payload;
  if (alarm.endTime == null) {
    const sunrise = sunriseSeconds(alarm);
    if (sunrise !== null) {
      const nextEnd = nextAtSeconds(secondsInDay(start.ms + sunrise * 1000), now);
      return { ...payload, startTime: formatLike(start, nextEnd - sunrise * 1000) };
    }
  }
  return { ...payload, startTime: formatLike(start, nextAtSeconds(secondsInDay(start.ms), now)) };
}

/** alarm_wake_time_update_payload: a new wake time ("HH:MM"), keeping the sunrise's length. `now` is device-local. */
export function alarmWakeTimePayload(alarm: RawAlarm, wakeTime: string, now: number): Record<string, unknown> {
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(wakeTime);
  if (!match) throw new HatchAlarmShapeError("wake time");
  const wake = Number(match[1]) * 60 + Number(match[2]);
  const start = parseLocalTime(alarm.startTime);
  if (!start) throw new HatchAlarmShapeError("start time");
  const end = parseLocalTime(alarm.endTime);
  if (!end && alarm.endTime != null) throw new HatchAlarmShapeError("end time");
  let lead: number;
  if (end) lead = end.ms - start.ms;
  else {
    const sunrise = sunriseSeconds(alarm);
    if (sunrise === null) throw new HatchAlarmShapeError("sunrise");
    lead = sunrise * 1000;
  }
  const dayOf = (ms: number) => ms - (ms % 86_400_000);
  const newEnd = isOneTime(alarm) ? nextAt(wake, now)
    : end ? dayOf(end.ms) + wake * 60_000
    : dayOf(start.ms + lead) + wake * 60_000;
  return {
    ...baseOf(alarm),
    startTime: formatLike(start, newEnd - lead),
    endTime: end ? formatLike(end, newEnd) : null,
  };
}

/** alarm_weekdays_update_payload: new repeat days (Hatch's bits; at least one day). */
export function alarmDaysPayload(alarm: RawAlarm, daysMask: number): Record<string, unknown> {
  if (!Number.isInteger(daysMask) || daysMask < 1 || daysMask > ALL_DAYS_MASK) throw new HatchAlarmShapeError("days");
  return { ...baseOf(alarm), daysOfWeek: daysMask };
}

/** What the page showed for the alarm; the edit is refused if Hatch now holds something else. */
export interface HatchAlarmSeen { enabled: boolean; wakeTime: string | null; daysMask: number }
/** What to change: only the fields given. */
export interface HatchAlarmChange { enabled?: boolean; wakeTime?: string; daysMask?: number }

export type HatchEditProblem =
  /** Another change for this household is still being sent. */
  | "in_progress"
  /** No such light or alarm (any more). */
  | "not_found"
  /** HomeHub can't change this one (model or shape). */
  | "not_editable"
  /** It isn't what the page showed: someone changed it meanwhile. */
  | "changed"
  /** A one-time alarm needs the household's time zone. */
  | "needs_time_zone"
  /** Hatch said no to the change: nothing was changed. */
  | "refused"
  /** Hatch answered, but not in a shape HomeHub knows: it may or may not have changed. */
  | "odd_reply"
  /** The change was sent but HomeHub couldn't check it took. */
  | "unconfirmed"
  /** Hatch asked us to slow down. */
  | "busy"
  /** The saved Hatch login was refused, or a sign-in failed recently. */
  | "sign_in"
  /** Hatch's session ran out as the change was sent: it refused it, so nothing changed. */
  | "expired"
  /** Hatch couldn't be reached before anything was sent. */
  | "unreachable"
  /** Hatch didn't answer a change that was sent: it may or may not have changed. */
  | "no_answer";

export class HatchEditError extends Error {
  override name = "HatchEditError";
  constructor(readonly problem: HatchEditProblem, readonly applied: number = 0, readonly details: ReturnType<typeof hatchFailureDetails> | null = null) {
    super(`Hatch alarm change: ${problem}`);
  }
}

/** A device-local "now" (wall-clock as UTC ms) in a named time zone, or null for a zone we don't know. */
export function localNowIn(timeZone: string, at = Date.now()): number | null {
  try {
    const parts = Object.fromEntries(new Intl.DateTimeFormat("en-US", {
      timeZone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit",
    }).formatToParts(new Date(at)).map(part => [part.type, part.value]));
    return Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day), Number(parts.hour), Number(parts.minute), Number(parts.second));
  } catch {
    return null;
  }
}

function alarmView(routine: RawAlarm, product: string): HatchAlarm {
  return wakeAlarmOf(routine, product);
}

function matches(alarm: HatchAlarm, seen: HatchAlarmSeen): boolean {
  return alarm.enabled === seen.enabled && alarm.wakeTime === seen.wakeTime && alarm.daysMask === seen.daysMask;
}

function payloadOf(body: unknown): Record<string, unknown> | null {
  const payload = (body as { payload?: unknown } | null)?.payload;
  return payload && typeof payload === "object" && !Array.isArray(payload) ? payload as Record<string, unknown> : null;
}

/** A write's failure as an edit problem. Anything that may have reached Hatch says so. */
function writeProblem(error: unknown): HatchEditProblem {
  if (error instanceof HatchRateError) return "busy";
  if (error instanceof HatchAuthError) return "expired";
  if (error instanceof HatchRejectedError) return "refused";
  return "no_answer";
}

/**
 * Changes one alarm, as dahlb/hatch_rest_api does, after reading it again from Hatch:
 * refused with "changed" unless it still is what the page showed. Each changed field
 * is one editMultiple (days, then time, then on/off), each with only the fields the
 * library sends. Never retried. Afterwards the alarm is read once more to check, and
 * the cached alarms are dropped so every screen reads them fresh.
 * `localNow`: the household's wall-clock time (localNowIn); needed for one-time alarms.
 */
// One change at a time per Hatch login: read, compare and write aren't atomic at Hatch, so two
// parents (or a parent and the agent key) saving together could otherwise undo each other.
const editsInFlight = new Set<string>();

export async function editHatchAlarm(
  account: HatchAccount, deviceId: string, alarmId: string, seen: HatchAlarmSeen, change: HatchAlarmChange, localNow: number | null,
): Promise<{ alarm: HatchAlarm; deviceName: string; sent: number }> {
  const lockKey = account.key;
  if (editsInFlight.has(lockKey)) throw new HatchEditError("in_progress");
  editsInFlight.add(lockKey);
  try {
    return await editHatchAlarmNow(account, deviceId, alarmId, seen, change, localNow);
  } finally {
    editsInFlight.delete(lockKey);
  }
}

async function editHatchAlarmNow(
  account: HatchAccount, deviceId: string, alarmId: string, seen: HatchAlarmSeen, change: HatchAlarmChange, localNow: number | null,
): Promise<{ alarm: HatchAlarm; deviceName: string; sent: number }> {
  const state = stateFor(account);
  if (!state.devices.has(deviceId)) await getHatchSnapshot(account);
  const device = state.devices.get(deviceId);
  if (!device) throw new HatchEditError("not_found");
  if (!canEditAlarmsOf(device.product)) throw new HatchEditError("not_editable");
  const deviceName = state.snapshot?.value.devices.find(found => found.id === deviceId)?.name ?? "Hatch";

  const readAlarm = async (): Promise<RawAlarm | null> => {
    const body = await authorizedGet(account, state, "routines", "service/app/routine/v3/fetch", new URLSearchParams({ macAddress: device.mac, types: "alarm" }));
    const list = (body as { payload?: unknown } | null)?.payload;
    if (!Array.isArray(list)) throw noteFailure(new Error("Hatch's alarm list wasn't a list"), { step: "routines" });
    const found = list.find((item): item is RawAlarm => !!item && typeof item === "object" && String((item as RawAlarm).id) === alarmId);
    return found && found.type === "alarm" ? found : null;
  };

  let current: RawAlarm | null;
  try {
    current = await readAlarm();
  } catch (error) {
    if (error instanceof HatchRateError) throw new HatchEditError("busy", 0, hatchFailureDetails(error));
    if (error instanceof HatchAuthError || state.authRejectedAt > 0) throw new HatchEditError("sign_in", 0, hatchFailureDetails(error));
    throw new HatchEditError("unreachable", 0, hatchFailureDetails(error));
  }
  if (!current) throw new HatchEditError("changed");
  if (!matches(alarmView(current, device.product), seen)) throw new HatchEditError("changed");
  if (alarmEditProblem(current) !== null) throw new HatchEditError("not_editable");

  const wanted = alarmView({
    ...current,
    ...(change.enabled !== undefined ? { enabled: change.enabled } : {}),
    ...(change.daysMask !== undefined ? { daysOfWeek: change.daysMask } : {}),
  }, device.product);
  const target: HatchAlarmSeen = {
    enabled: change.enabled ?? seen.enabled,
    wakeTime: change.wakeTime ?? wanted.wakeTime,
    daysMask: change.daysMask ?? seen.daysMask,
  };

  // Built one at a time from the alarm as it stands after the previous edit, like the library's _replace_alarms.
  const edits: Array<(alarm: RawAlarm) => Record<string, unknown>> = [];
  if (change.daysMask !== undefined && change.daysMask !== maskOf(current.daysOfWeek)) edits.push(alarm => alarmDaysPayload(alarm, change.daysMask!));
  if (change.wakeTime !== undefined && change.wakeTime !== seen.wakeTime) edits.push(alarm => {
    if (isOneTime(alarm) && localNow === null) throw new HatchEditError("needs_time_zone");
    return alarmWakeTimePayload(alarm, change.wakeTime!, localNow ?? 0);
  });
  if (change.enabled !== undefined && change.enabled !== (current.enabled === true)) edits.push(alarm => {
    if (change.enabled && isOneTime(alarm) && localNow === null) throw new HatchEditError("needs_time_zone");
    return alarmEnabledPayload(alarm, change.enabled!, localNow ?? 0);
  });
  if (edits.length === 0) return { alarm: alarmView(current, device.product), deviceName, sent: 0 };

  let sent = 0;
  let confirmed = true;
  try {
    for (const build of edits) {
      let mrd: Record<string, unknown>;
      try {
        mrd = build(current);
      } catch (error) {
        if (error instanceof HatchEditError) throw new HatchEditError(error.problem, sent);
        throw new HatchEditError("not_editable", sent);
      }
      // Writes use the token as it is: an expired session fails this one change rather than re-sending it.
      let token: string;
      try {
        token = await login(account, state);
      } catch (error) {
        throw new HatchEditError(error instanceof HatchRateError ? "busy" : state.authRejectedAt > 0 ? "sign_in" : "unreachable", sent, hatchFailureDetails(error));
      }
      let body: unknown;
      try {
        body = await hatchFetch("service/app/routine/v2/editMultiple", { method: "POST", token, body: { mrds: [mrd], type: "alarm" } });
      } catch (error) {
        if (error instanceof HatchAuthError) state.token = null;
        throw new HatchEditError(writeProblem(error), sent, hatchFailureDetails(noteFailure(error as Error, { step: "routines" })));
      }
      sent += 1;
      const payload = payloadOf(body);
      if (!payload) throw new HatchEditError("odd_reply", sent);
      const items = Array.isArray(payload.item) ? payload.item : [];
      const item = items.find((entry): entry is RawAlarm => !!entry && typeof entry === "object" && String((entry as RawAlarm).id) === alarmId);
      current = { ...current, ...mrd, ...(item ?? {}) } as RawAlarm;
      if (payload.confirmDataVersion === true && typeof payload.dataVersion === "string" && payload.dataVersion) {
        try {
          await hatchFetch("service/app/v2/dataVersion", { method: "POST", token, body: { dataVersion: payload.dataVersion, macAddress: device.mac, success: true, returnAllRoutines: true } });
        } catch {
          // The library then reads the alarms again; so does the check below. Nothing more is sent.
          confirmed = false;
          break;
        }
      }
    }
  } finally {
    // Whatever happened, every screen reads the alarms fresh next time.
    if (sent > 0) state.snapshot = null;
  }

  let after: RawAlarm | null = null;
  try {
    after = await readAlarm();
  } catch {
    throw new HatchEditError("unconfirmed", sent);
  }
  const shown = after ? alarmView(after, device.product) : null;
  if (!shown || !matches(shown, target)) throw new HatchEditError(confirmed ? "odd_reply" : "unconfirmed", sent);
  return { alarm: shown, deviceName, sent };
}

/** Drops the cached alarms (after a change), so the next read asks Hatch. */
export function forgetHatchAlarms(key: string): void {
  const state = accounts.get(key);
  if (state) state.snapshot = null;
}
