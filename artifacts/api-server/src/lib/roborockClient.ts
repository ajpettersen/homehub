// Roborock robot vacuums, through Roborock's cloud (its sign-in API, its
// home-data API and its MQTT broker), the way the Roborock app does.
//
// Roborock has no public developer API. This follows python-roborock 7.41.0
// (https://github.com/Python-roborock/python-roborock, Apache License 2.0, by
// humbertogontijo, Lash-L, allenporter and contributors; see the credit in
// lib/roborockProtocol.ts): sign-in with the account's email and a code
// Roborock emails (roborock/web_api/auth.py), the home and its vacuums
// (roborock/web_api/homes.py), and V1 RPC over MQTT
// (roborock/devices/transport/mqtt_channel.py). If Roborock changes
// something, check that library first.
//
// What this code is allowed to do is the limit, since Roborock's login can do
// everything the app can:
// - Sign in: the region lookup, sending the code, signing the request key,
//   reading the current user agreement version, and the code login. Never a
//   password, and never anything that changes the account.
// - Read the home (the vacuums' ids, names and keys, and the room names), with
//   two GETs.
// - Send a vacuum only the RPC methods in VACUUM_COMMANDS
//   (lib/roborockProtocol.ts): status, rooms and cleaning summary, and start,
//   pause, stop, go home and clean rooms. No settings, schedules, maps,
//   do-not-disturb, firmware, remote control of the wheels or camera.
// test:roborock-client checks every address and method in this file.
//
// When Roborock asks for anything HomeHub can't do plainly (a captcha, a
// robot check, a web page instead of an answer), it stops and says so. It
// never works around it, and a refused login is never retried on its own.
// After Roborock refuses codes (9002, 3011), HomeHub holds off signing in
// for hours, server-wide (roborockCodeHold below).
//
// Logs: none here. Errors carry a short problem code; callers log that, and
// never the email, a token, a key, a vacuum id, a serial or a room name.

import { randomBytes, randomInt } from "node:crypto";
import { MiniMqtt, MqttError } from "./roborockMqtt";
import {
  VACUUM_COMMANDS,
  clientIdHeader,
  decodeV1Message,
  encodeV1Message,
  hawkHeader,
  isVacuumMethod,
  mqttParams,
  rpcAnswer,
  rpcRequest,
  type RRiot,
  type VacuumMethod,
} from "./roborockProtocol";

/** Roborock's regional sign-in servers, in python-roborock's order. */
export const ROBOROCK_BASE_URLS = [
  "https://usiot.roborock.com",
  "https://euiot.roborock.com",
  "https://cniot.roborock.com",
  "https://ruiot.roborock.com",
];

export type RoborockProblem =
  /** Roborock doesn't know the email (or it isn't one). */
  | "bad_email"
  /** The emailed code is wrong or expired. */
  | "wrong_code"
  /** Roborock says too many codes were asked for (9002): HomeHub holds off asking (roborockCodeHold). */
  | "too_many_codes"
  /** Roborock won't email any more codes today (3011): HomeHub holds off for a day. */
  | "too_many_codes_today"
  /** Roborock's own HTTP 429 when asking for or using a code: HomeHub holds off asking (roborockCodeHold). */
  | "too_many_requests"
  /** The Roborock app's user agreement has to be accepted (again) first, or it's a Mi Home account. */
  | "agreement"
  /** A captcha, a robot check, or a web page instead of an answer: HomeHub stops here (and, when asking for or using a code, holds off). */
  | "robot_check"
  /** Roborock answered in a way this code doesn't know. */
  | "login_changed"
  /** Roborock no longer accepts the stored login: a parent signs in again. */
  | "refused"
  /** Roborock isn't answering (or is busy): try again later. */
  | "unavailable"
  /** HomeHub's own limit on calls to Roborock (and Roborock's HTTP 429 on any call but the two code calls, code 429). */
  | "rate_limited"
  /** The vacuum didn't answer in time (asleep, offline or out of Wi-Fi). */
  | "no_answer"
  /** The vacuum said no (for example, it can't do that in its current state). */
  | "vacuum_refused"
  /** This vacuum doesn't speak the protocol HomeHub supports. */
  | "not_supported"
  /** Never sent: not on the list of allowed commands. */
  | "not_allowed";

export class RoborockError extends Error {
  readonly problem: RoborockProblem;
  /** Roborock's own numeric code, when it gave one (safe to log). */
  readonly code: number | null;
  /** After refused codes: HomeHub's hold on signing in. */
  readonly hold: RoborockCodeHold | null;
  /** True when the hold itself answered: nothing was sent to Roborock. */
  readonly held: boolean;
  constructor(problem: RoborockProblem, code: number | null = null, hold: RoborockCodeHold | null = null, held = false) {
    super(`Roborock: ${problem}${code !== null ? ` (${code})` : ""}`);
    this.name = "RoborockError";
    this.problem = problem;
    this.code = code;
    this.hold = hold;
    this.held = held;
  }
}

const isProduction = () => process.env.NODE_ENV === "production";

/** Where sign-in starts. ROBOROCK_IOT_URL points it at a fake for tests; ignored in production. */
export function roborockBaseUrls(): string[] {
  const override = isProduction() ? undefined : process.env.ROBOROCK_IOT_URL?.trim();
  return override ? [override.replace(/\/+$/, "")] : ROBOROCK_BASE_URLS;
}

/**
 * Every address Roborock hands back (the regional server, the home-data
 * server, the MQTT broker) must be Roborock's own over TLS in production.
 * Outside production the fake's plain local addresses are fine.
 */
export function roborockUrlAllowed(kind: "api" | "mqtt", url: string, production = isProduction()): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (parsed.username || parsed.password) return false;
  if (!production) return kind === "api" ? /^https?:$/.test(parsed.protocol) : /^(ssl|tcp):$/.test(parsed.protocol);
  const host = parsed.hostname.toLowerCase();
  const roborocks = host.endsWith(".roborock.com");
  return roborocks && parsed.protocol === (kind === "api" ? "https:" : "ssl:");
}

// ---------------------------------------------------------------------------
// What's kept (sealed in roborock_connections, see lib/roborockConnection.ts)

export interface StoredVacuum {
  duid: string;
  name: string;
  localKey: string;
  /** "1.0" is the V1 protocol HomeHub speaks; "A01", "B01", "L01" aren't supported. */
  pv: string;
  /** Roborock's model id ("roborock.vacuum.a27"), when the home data says. Never a serial. */
  model: string | null;
}

export interface RoborockLogin {
  v: 1;
  /** The regional sign-in server Roborock picked for the account. */
  baseUrl: string;
  /** The app-install id header used at sign-in, kept so later calls look like the same install. */
  clientId: string;
  token: string;
  rriot: RRiot;
  homeId: number;
  vacuums: StoredVacuum[];
  /** The home's rooms: Roborock's room id → the name the family gave it. */
  rooms: Array<{ id: string; name: string }>;
  /** When rooms were last read (ms). */
  roomsReadAt: number;
}

export function isV1(vacuum: Pick<StoredVacuum, "pv">): boolean {
  return vacuum.pv === "1.0";
}

/** The login, or null if the sealed JSON isn't one (an old shape, tampering). */
export function parseStoredLogin(text: string): RoborockLogin | null {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return null;
  }
  const v = value as Partial<RoborockLogin> | null;
  if (!v || v.v !== 1 || typeof v.baseUrl !== "string" || typeof v.clientId !== "string" || typeof v.token !== "string") return null;
  const rriot = parseRriot(v.rriot);
  if (!rriot || typeof v.homeId !== "number" || !Array.isArray(v.vacuums) || !Array.isArray(v.rooms)) return null;
  return {
    v: 1, baseUrl: v.baseUrl, clientId: v.clientId, token: v.token, rriot, homeId: v.homeId,
    vacuums: v.vacuums.flatMap(item => (item && typeof item.duid === "string" && typeof item.localKey === "string"
      ? [{ duid: item.duid, name: typeof item.name === "string" ? item.name : "Vacuum", localKey: item.localKey, pv: typeof item.pv === "string" ? item.pv : "", model: typeof item.model === "string" ? item.model : null }]
      : [])),
    rooms: v.rooms.flatMap(room => (room && typeof room.id === "string" && typeof room.name === "string" ? [{ id: room.id, name: room.name }] : [])),
    roomsReadAt: typeof v.roomsReadAt === "number" ? v.roomsReadAt : 0,
  };
}

function parseRriot(value: unknown): RRiot | null {
  const r = value as Partial<RRiot> | null;
  if (!r || typeof r.u !== "string" || typeof r.s !== "string" || typeof r.h !== "string" || typeof r.k !== "string") return null;
  const region = r.r as Partial<RRiot["r"]> | undefined;
  if (!region || typeof region.a !== "string" || typeof region.m !== "string") return null;
  return { u: r.u, s: r.s, h: r.h, k: r.k, r: { a: region.a.replace(/\/+$/, ""), m: region.m, ...(typeof region.r === "string" ? { r: region.r } : {}) } };
}

// ---------------------------------------------------------------------------
// HTTP

const REQUEST_TIMEOUT_MS = 15_000;
const MAX_BODY = 2 * 1024 * 1024;
const BOT_CHECK = /captcha|recaptcha|geetest|slider|robot check|are you (?:a )?human|human verification/i;

interface Call {
  method: "GET" | "POST";
  query?: Record<string, string>;
  form?: Record<string, string>;
  headers?: Record<string, string>;
}

type Json = Record<string, unknown>;

/** One request to Roborock: its JSON answer, or a RoborockError. Redirects are never followed. */
async function roborockFetch(base: string, path: string, call: Call): Promise<{ status: number; body: Json }> {
  if (!roborockUrlAllowed("api", base)) throw new RoborockError("login_changed");
  const url = new URL(`${base.replace(/\/+$/, "")}${path}`);
  for (const [key, value] of Object.entries(call.query ?? {})) url.searchParams.set(key, value);
  const headers: Record<string, string> = { Accept: "application/json", ...(call.headers ?? {}) };
  let body: string | undefined;
  if (call.form) {
    headers["Content-Type"] = "application/x-www-form-urlencoded";
    body = new URLSearchParams(call.form).toString();
  }
  let response: Response;
  try {
    response = await fetch(url, { method: call.method, headers, body, redirect: "manual", signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
  } catch {
    throw new RoborockError("unavailable");
  }
  if (response.status >= 300 && response.status < 400) throw new RoborockError("login_changed", response.status);
  if (response.status === 429) throw new RoborockError("rate_limited", 429);
  if (response.status >= 500) throw new RoborockError("unavailable", response.status);
  const text = await readCapped(response);
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    // A web page where an answer should be is how robot checks look: stop.
    const html = /html/i.test(response.headers.get("content-type") ?? "") || /^\s*</.test(text);
    throw new RoborockError(html || BOT_CHECK.test(text) ? "robot_check" : "login_changed", response.status);
  }
  if (!json || typeof json !== "object" || Array.isArray(json)) throw new RoborockError("login_changed", response.status);
  return { status: response.status, body: json as Json };
}

async function readCapped(response: Response): Promise<string> {
  const reader = response.body?.getReader();
  if (!reader) return "";
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > MAX_BODY) {
      await reader.cancel().catch(() => {});
      throw new RoborockError("login_changed");
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf8");
}

function codeOf(body: Json): number | null {
  const code = body.code;
  if (typeof code === "number") return code;
  if (typeof code === "string" && /^\d+$/.test(code)) return Number(code);
  return null;
}

/** An answer this code doesn't know: a robot check if it says so, else "changed". */
function unexpected(body: Json): RoborockError {
  const words = typeof body.msg === "string" ? body.msg : "";
  return new RoborockError(BOT_CHECK.test(words) ? "robot_check" : "login_changed", codeOf(body));
}

// ---------------------------------------------------------------------------
// Limits on calls to Roborock (in memory, for the whole server), so HomeHub
// can never hammer Roborock or get the family's account locked:
// python-roborock's own limits on sign-in (1 a second, 3 a minute, 10 an hour,
// 20 a day) and on reading the home (5 an hour, 40 a day).

class Window {
  private times: number[] = [];
  constructor(private readonly limits: Array<{ ms: number; max: number }>) {}
  take(now = Date.now()): boolean {
    const longest = Math.max(...this.limits.map(limit => limit.ms));
    this.times = this.times.filter(time => time > now - longest);
    if (this.limits.some(limit => this.times.filter(time => time > now - limit.ms).length >= limit.max)) return false;
    this.times.push(now);
    return true;
  }
  reset(): void {
    this.times = [];
  }
}

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
export const SIGN_IN_LIMITS = [{ ms: SECOND, max: 1 }, { ms: MINUTE, max: 3 }, { ms: HOUR, max: 10 }, { ms: DAY, max: 20 }];
export const HOME_READ_LIMITS = [{ ms: HOUR, max: 5 }, { ms: DAY, max: 40 }];
const signInWindow = new Window(SIGN_IN_LIMITS);
const homeReadWindows = new Map<number, Window>();

function takeSignIn(): void {
  if (!signInWindow.take()) throw new RoborockError("rate_limited");
}

function takeHomeRead(householdId: number): void {
  let window = homeReadWindows.get(householdId);
  if (!window) {
    window = new Window(HOME_READ_LIMITS);
    homeReadWindows.set(householdId, window);
  }
  if (!window.take()) throw new RoborockError("rate_limited");
}

/** Tests only. */
export function resetRoborockLimits(): void {
  signInWindow.reset();
  homeReadWindows.clear();
  backoff.clear();
  noAnswerRestarts.clear();
  keepOpenUntil.clear();
  codeHold = null;
}

// ---------------------------------------------------------------------------
// Holding off after Roborock refuses codes (in memory, for the whole server;
// a deploy resets it). Roborock's 9002 ("too many codes") or 3011 (no more
// code emails today) may be about the family's account, or about this
// server's address, which other apps on Railway share. python-roborock's
// maintainer says too many login requests can get an address banned (its
// issue 360), and asking again can stretch a block. So after one, HomeHub
// sends Roborock no sign-in request at all, neither asking for a code nor
// using one, until the hold ends: 2 hours after a 9002, doubled by each
// refusal after a hold ends, up to a day; a day after a 3011. Roborock's own
// slow-downs when a code is asked for or used (its HTTP 429, a robot check)
// count like a 9002; never at getUrlByEmail. A code sent successfully clears
// it. Checked before anything is sent and before takeSignIn spends a slot.

export const CODE_HOLD_FIRST_MS = 2 * HOUR;
export const CODE_HOLD_MAX_MS = DAY;

/** Why HomeHub holds off: Roborock's 9002, its 3011 (no more code emails today), its HTTP 429 or a robot check. */
export type RoborockHoldProblem = "too_many_codes" | "too_many_codes_today" | "too_many_requests" | "robot_check";

export interface RoborockCodeHold {
  problem: RoborockHoldProblem;
  /** When HomeHub may sign in again (ms). */
  until: number;
  /** How long this hold is (ms). */
  ms: number;
}

let codeHold: RoborockCodeHold | null = null;

/** The hold in effect, or null. */
export function roborockCodeHold(now = Date.now()): RoborockCodeHold | null {
  return codeHold && codeHold.until > now ? { ...codeHold } : null;
}

/**
 * Starts a hold after Roborock refused codes and returns the one in effect.
 * Exported for tests; the client calls it on Roborock's own answer.
 */
export function holdRoborockCodes(problem: RoborockHoldProblem, now = Date.now()): RoborockCodeHold {
  const last = codeHold;
  if (last && last.until > now) {
    // A refusal that was already on its way when the hold began: the hold stands (no doubling),
    // unless Roborock said no more codes today.
    if (problem === "too_many_codes_today" && now + CODE_HOLD_MAX_MS > last.until) {
      codeHold = { problem, until: now + CODE_HOLD_MAX_MS, ms: CODE_HOLD_MAX_MS };
    }
    return { ...codeHold! };
  }
  const ms = problem === "too_many_codes_today" ? CODE_HOLD_MAX_MS : last ? Math.min(last.ms * 2, CODE_HOLD_MAX_MS) : CODE_HOLD_FIRST_MS;
  const next: RoborockCodeHold = { problem, until: now + ms, ms };
  codeHold = next;
  return { ...next };
}

function refuseWhileHeld(): void {
  const hold = roborockCodeHold();
  if (hold) throw new RoborockError(hold.problem, null, hold, true);
}

function codesRefused(roborockCode: 9002 | 3011): RoborockError {
  const problem = roborockCode === 3011 ? "too_many_codes_today" : "too_many_codes";
  return new RoborockError(problem, roborockCode, holdRoborockCodes(problem));
}

/**
 * Asking for or using a code (and only those two calls, never getUrlByEmail):
 * Roborock's own HTTP 429 or a robot check holds off like a 9002. HomeHub's
 * own pace (rate_limited with no code) never reaches here.
 */
function slowedDown(err: unknown): unknown {
  if (!(err instanceof RoborockError) || err.hold) return err;
  if (err.problem === "rate_limited" && err.code === 429) return new RoborockError("too_many_requests", 429, holdRoborockCodes("too_many_requests"));
  if (err.problem === "robot_check") return new RoborockError("robot_check", err.code, holdRoborockCodes("robot_check"));
  return err;
}

// ---------------------------------------------------------------------------
// Signing in

export interface PendingRoborockSignIn {
  baseUrl: string;
  country: string;
  countryCode: string;
  clientId: string;
}

const EMAIL = /^[^\s@]{1,64}@[^\s@]{1,253}\.[^\s@]{2,}$/;

/**
 * Asks Roborock to email a sign-in code. Returns what the code step needs
 * (the regional server and the country), never anything secret.
 */
export async function requestRoborockCode(email: string): Promise<PendingRoborockSignIn> {
  refuseWhileHeld();
  const address = email.trim();
  if (!EMAIL.test(address) || address.length > 254) throw new RoborockError("bad_email");
  const clientId = clientIdHeader(address, randomBytes(16).toString("base64url"));
  // One sign-in step (python-roborock counts asking for a code as one, however many servers it asks).
  takeSignIn();
  for (const base of roborockBaseUrls()) {
    const { body: info } = await roborockFetch(base, "/api/v1/getUrlByEmail", { method: "POST", query: { email: address, needtwostepauth: "false" } });
    const infoCode = codeOf(info);
    if (infoCode === 2003 || infoCode === 1001) throw new RoborockError("bad_email", infoCode);
    if (infoCode !== 200) throw unexpected(info);
    const data = (info.data ?? {}) as Json;
    const url = typeof data.url === "string" ? data.url.replace(/\/+$/, "") : "";
    const country = typeof data.country === "string" ? data.country : "";
    const countryCode = typeof data.countrycode === "string" || typeof data.countrycode === "number" ? String(data.countrycode) : "";
    // Like python-roborock: no region for this email here, try the next server.
    if (!url || !country || !countryCode) continue;
    if (!roborockUrlAllowed("api", url)) throw new RoborockError("login_changed");
    // Again here: a hold may have begun while this was on its way.
    refuseWhileHeld();
    const before = codeHold;
    let sent: Json;
    try {
      ({ body: sent } = await roborockFetch(url, "/api/v4/email/code/send", {
        method: "POST",
        form: { email: address, type: "login", platform: "" },
        headers: { header_clientid: clientId, header_clientlang: "en" },
      }));
    } catch (err) {
      throw slowedDown(err);
    }
    const sentCode = codeOf(sent);
    if (sentCode === 200) {
      // Clears only an old hold: one begun while this was on its way stays.
      if (codeHold === before) codeHold = null;
      return { baseUrl: url, country, countryCode, clientId };
    }
    if (sentCode === 2008) throw new RoborockError("bad_email", sentCode);
    if (sentCode === 9002 || sentCode === 3011) throw codesRefused(sentCode);
    // Roborock: this account lives on another region's server.
    if (sentCode === 3030) continue;
    throw slowedDown(unexpected(sent));
  }
  throw new RoborockError("bad_email");
}

const ALPHANUMERIC = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";

/**
 * Signs in with the emailed code and reads the home. Returns the login to
 * keep (sealed by the caller). The code is used once and never kept.
 */
export async function signInWithRoborockCode(pending: PendingRoborockSignIn, email: string, code: string, householdId: number): Promise<RoborockLogin> {
  refuseWhileHeld();
  const address = email.trim();
  const digits = code.replace(/\s+/g, "");
  if (!/^\d{4,8}$/.test(digits)) throw new RoborockError("wrong_code");
  if (!roborockUrlAllowed("api", pending.baseUrl)) throw new RoborockError("login_changed");
  const clientHeaders = { header_clientid: pending.clientId };

  // One sign-in step, as python-roborock counts it.
  takeSignIn();
  const ks = Array.from({ length: 16 }, () => ALPHANUMERIC[randomInt(ALPHANUMERIC.length)]).join("");
  const { body: signed } = await roborockFetch(pending.baseUrl, "/api/v3/key/sign", { method: "POST", query: { s: ks }, headers: clientHeaders });
  const k = (signed.data as Json | undefined)?.k;
  if (codeOf(signed) !== 200 || typeof k !== "string") throw unexpected(signed);

  const agreement = await agreementVersion(pending);

  refuseWhileHeld();
  let login: Json;
  try {
    ({ body: login } = await roborockFetch(pending.baseUrl, "/api/v4/auth/email/login/code", {
      method: "POST",
      form: {
        country: pending.country,
        countryCode: pending.countryCode,
        email: address,
        code: digits,
        majorVersion: String(agreement.major),
        minorVersion: String(agreement.minor),
      },
      headers: {
        ...clientHeaders,
        "x-mercy-ks": ks,
        "x-mercy-k": k,
        header_clientlang: "en",
        header_appversion: "4.54.02",
        header_phonesystem: "iOS",
        header_phonemodel: "iPhone16,1",
      },
    }));
  } catch (err) {
    throw slowedDown(err);
  }
  const loginCode = codeOf(login);
  if (loginCode === 2018) throw new RoborockError("wrong_code", loginCode);
  if (loginCode === 3009 || loginCode === 3006) throw new RoborockError("agreement", loginCode);
  if (loginCode === 3039 || loginCode === 2008) throw new RoborockError("bad_email", loginCode);
  if (loginCode === 9002 || loginCode === 3011) throw codesRefused(loginCode);
  if (loginCode !== 200) throw slowedDown(unexpected(login));
  const data = (login.data ?? {}) as Json;
  const token = typeof data.token === "string" ? data.token : "";
  const rriot = parseRriot(data.rriot);
  if (!token || !rriot) throw new RoborockError("login_changed");
  if (!roborockUrlAllowed("api", rriot.r.a) || !roborockUrlAllowed("mqtt", rriot.r.m)) throw new RoborockError("login_changed");

  const base = { v: 1 as const, baseUrl: pending.baseUrl, clientId: pending.clientId, token, rriot };
  const home = await readHome(householdId, base, { charge: false });
  return { ...base, ...home, roomsReadAt: Date.now() };
}

/** The user agreement version Roborock wants now; a fixed fallback if it can't be read, as python-roborock does. */
async function agreementVersion(pending: PendingRoborockSignIn): Promise<{ major: number; minor: number }> {
  try {
    const { body } = await roborockFetch(pending.baseUrl, "/api/v3/app/agreement/latest", { method: "GET", query: { country: pending.country }, headers: { header_clientlang: "en" } });
    const data = (body.data ?? {}) as Json;
    if (codeOf(body) === 200 && Number.isInteger(data.majorVersion) && Number.isInteger(data.minorVersion)) {
      return { major: data.majorVersion as number, minor: data.minorVersion as number };
    }
  } catch (err) {
    if (err instanceof RoborockError && err.problem === "robot_check") throw err;
  }
  return { major: 14, minor: 0 };
}

type LoginBase = Pick<RoborockLogin, "baseUrl" | "clientId" | "token" | "rriot">;

/** The home's id, its vacuums and its room names. Two GETs. */
async function readHome(householdId: number, login: LoginBase, options: { charge: boolean }): Promise<Pick<RoborockLogin, "homeId" | "vacuums" | "rooms">> {
  if (options.charge) takeHomeRead(householdId);
  const homeId = await readHomeId(login);
  const data = await hawkGetHome(login.rriot, homeId);
  const products = new Map<string, string>();
  for (const product of Array.isArray(data.products) ? data.products : []) {
    const p = product as Json;
    if (typeof p.id === "string" && typeof p.model === "string") products.set(p.id, p.model.slice(0, 60));
  }
  const vacuums: StoredVacuum[] = [];
  for (const device of [...(Array.isArray(data.devices) ? data.devices : []), ...(Array.isArray(data.receivedDevices) ? data.receivedDevices : [])]) {
    const d = device as Json;
    if (typeof d.duid !== "string" || typeof d.localKey !== "string" || !d.duid || !d.localKey) continue;
    if (vacuums.some(v => v.duid === d.duid)) continue;
    vacuums.push({
      duid: d.duid.slice(0, 64),
      name: (typeof d.name === "string" && d.name.trim() ? d.name.trim() : "Vacuum").slice(0, 60),
      localKey: d.localKey.slice(0, 64),
      pv: typeof d.pv === "string" ? d.pv.slice(0, 8) : "",
      model: typeof d.productId === "string" ? products.get(d.productId) ?? null : null,
    });
    if (vacuums.length >= 8) break;
  }
  const rooms = (Array.isArray(data.rooms) ? data.rooms : []).flatMap(room => {
    const r = room as Json;
    const id = typeof r.id === "number" || typeof r.id === "string" ? String(r.id) : null;
    const name = typeof r.name === "string" ? r.name.replace(/\s+/g, " ").trim().slice(0, 40) : "";
    return id && name ? [{ id, name }] : [];
  }).slice(0, 60);
  return { homeId, vacuums, rooms };
}

async function readHomeId(login: LoginBase): Promise<number> {
  const { body } = await roborockFetch(login.baseUrl, "/api/v1/getHomeDetail", { method: "GET", headers: { header_clientid: login.clientId, Authorization: login.token } });
  const code = codeOf(body);
  if (code === 2010) throw new RoborockError("refused", code);
  if (code !== 200) throw unexpected(body);
  const homeId = (body.data as Json | undefined)?.rrHomeId;
  if (typeof homeId !== "number" || !Number.isSafeInteger(homeId)) throw new RoborockError("login_changed");
  return homeId;
}

/** The home's data from the Hawk-signed API ("v3" first, then the original path, as python-roborock has both). */
async function hawkGetHome(rriot: RRiot, homeId: number): Promise<Json> {
  let last: RoborockError | null = null;
  for (const path of [`/v3/user/homes/${homeId}`, `/user/homes/${homeId}`]) {
    const { status, body } = await roborockFetch(rriot.r.a, path, { method: "GET", headers: { Authorization: hawkHeader(rriot, path) } });
    if (status === 401 || status === 403) throw new RoborockError("refused", status);
    if (body.success === true && body.result && typeof body.result === "object" && !Array.isArray(body.result)) return body.result as Json;
    last = unexpected(body);
  }
  throw last ?? new RoborockError("login_changed");
}

/**
 * Reads the home again (room names; a vacuum added or renamed), under the
 * per-household limit. A refused token comes back as "refused".
 */
export async function refreshRoborockHome(householdId: number, login: RoborockLogin): Promise<RoborockLogin> {
  const home = await readHome(householdId, login, { charge: true });
  return { ...login, ...home, roomsReadAt: Date.now() };
}

/** Whether Roborock still takes the login (one GET). Throws "refused" when it doesn't. */
export async function checkRoborockLogin(login: LoginBase): Promise<void> {
  await readHomeId(login);
}

// ---------------------------------------------------------------------------
// Talking to a vacuum over Roborock's MQTT broker

/** How long a vacuum gets to answer. */
export const RPC_TIMEOUT_MS = 10_000;
let rpcTimeoutMs = RPC_TIMEOUT_MS;
/** Tests only: how long a vacuum gets to answer. */
export function setRoborockRpcTimeout(ms: number): void {
  rpcTimeoutMs = ms;
}
/** A household's connection to the broker closes this long after its last use. */
export const SESSION_IDLE_MS = 2 * MINUTE;
/**
 * While the kitchen wall screen is asking (keepRoborockSessionOpen), the
 * connection stays open this long after its last use instead: longer than the
 * wall's 5-minute idle read, so a day of reads is about one connection rather
 * than a new one every read (about 190 a day). MQTT's own keepalive pings
 * (every 45 s) hold it open meanwhile; nothing else is sent.
 */
export const SESSION_WALL_IDLE_MS = 6 * MINUTE;
/** How often an open, unused connection checks whether it should close. */
const SESSION_CHECK_MS = MINUTE;
/** Until when (ms) each household's wall screen last said it is still asking. */
const keepOpenUntil = new Map<number, number>();

/**
 * The wall screen is asking: keep the household's connection open for
 * SESSION_WALL_IDLE_MS after each use, until `forMs` from now. Opens nothing by
 * itself and sends nothing; a closed or held-off connection stays so until the
 * next planned read.
 */
export function keepRoborockSessionOpen(householdId: number, forMs: number, now = Date.now()): void {
  keepOpenUntil.set(householdId, Math.max(keepOpenUntil.get(householdId) ?? 0, now + forMs));
}

/** Whether an unused connection last used at `lastUsed` stays open at `now` (pure; the session timer and tests). */
export function sessionStaysOpen(lastUsed: number, now: number, keepOpenTill: number): boolean {
  return now - lastUsed < (keepOpenTill > now ? SESSION_WALL_IDLE_MS : SESSION_IDLE_MS);
}
const BACKOFF_START_MS = 30 * SECOND;
const BACKOFF_MAX_MS = 15 * MINUTE;
/** After the broker says "not authorized" (Roborock also says that for rate limits). */
const UNAUTHORIZED_BACKOFF_MS = 30 * MINUTE;

interface Waiting {
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
  timer: NodeJS.Timeout;
}

interface Session {
  user: string;
  mqtt: MiniMqtt;
  keys: Map<string, string>;
  subscribed: Map<string, Promise<void>>;
  waiting: Map<number, Waiting>;
  idle: NodeJS.Timeout | null;
  /** When it was last used (ms): it closes once unused for the idle time (sessionStaysOpen). */
  lastUsed: number;
  /** This session's entry in `sessions`, so closing it never drops a newer one. */
  entry: Promise<Session> | null;
}

const sessions = new Map<number, Promise<Session>>();
const backoff = new Map<number, { until: number; next: number; problem: RoborockProblem }>();
/**
 * A vacuum not answering may mean the broker connection died quietly: the
 * session is dropped so the next request connects afresh. At most once per
 * 5 minutes per household (python-roborock's HealthManager waits 30), so an
 * unplugged vacuum can't make HomeHub reconnect on every 30-second read.
 */
const NO_ANSWER_RESTART_MS = 5 * MINUTE;
const noAnswerRestarts = new Map<number, number>();

function failSession(householdId: number, session: Session, err: Error): void {
  for (const wait of session.waiting.values()) {
    clearTimeout(wait.timer);
    wait.reject(err);
  }
  session.waiting.clear();
  if (session.idle) clearTimeout(session.idle);
  session.idle = null;
  if (session.entry && sessions.get(householdId) === session.entry) sessions.delete(householdId);
}

function restartAfterNoAnswer(householdId: number, session: Session): void {
  const now = Date.now();
  if (now - (noAnswerRestarts.get(householdId) ?? 0) < NO_ANSWER_RESTART_MS) return;
  if (!session.entry || sessions.get(householdId) !== session.entry) return;
  noAnswerRestarts.set(householdId, now);
  forgetRoborockSession(householdId);
}

/** Closes a household's broker connection (on disconnect, reconnect, or a refused login). */
export function forgetRoborockSession(householdId: number): void {
  const pending = sessions.get(householdId);
  sessions.delete(householdId);
  backoff.delete(householdId);
  keepOpenUntil.delete(householdId);
  void pending?.then(session => {
    failSession(householdId, session, new RoborockError("unavailable"));
    session.mqtt.close();
  }).catch(() => {});
}

function holdOff(householdId: number, problem: RoborockProblem, ms?: number): void {
  const previous = backoff.get(householdId);
  const wait = ms ?? Math.min(previous?.next ?? BACKOFF_START_MS, BACKOFF_MAX_MS);
  backoff.set(householdId, { until: Date.now() + wait, next: Math.min(wait * 2, BACKOFF_MAX_MS), problem });
}

async function openSession(householdId: number, login: RoborockLogin): Promise<Session> {
  if (!roborockUrlAllowed("mqtt", login.rriot.r.m)) throw new RoborockError("login_changed");
  const first = login.vacuums[0];
  const params = mqttParams(login.rriot, first?.duid ?? "");
  let mqtt: MiniMqtt;
  try {
    mqtt = await MiniMqtt.connect({ url: login.rriot.r.m, username: params.username, password: params.password, allowPlain: !isProduction() });
  } catch (err) {
    if (err instanceof MqttError && err.problem === "unauthorized") {
      // Not authorized can mean a dead login or Roborock's rate limit: ask the
      // sign-in API which, and wait a long time either way.
      holdOff(householdId, "unavailable", UNAUTHORIZED_BACKOFF_MS);
      await checkRoborockLogin(login);
      throw new RoborockError("unavailable", err.reasonCode);
    }
    holdOff(householdId, "unavailable");
    throw new RoborockError(err instanceof MqttError && err.problem === "not_allowed" ? "login_changed" : "unavailable");
  }
  backoff.delete(householdId);
  const session: Session = { user: login.rriot.u, mqtt, keys: new Map(), subscribed: new Map(), waiting: new Map(), idle: null, lastUsed: Date.now(), entry: null };
  for (const vacuum of login.vacuums) session.keys.set(vacuum.duid, vacuum.localKey);
  mqtt.whenClosed(() => failSession(householdId, session, new RoborockError("unavailable")));
  mqtt.onMessage((topic, payload) => {
    const duid = topic.slice(topic.lastIndexOf("/") + 1);
    const key = session.keys.get(duid);
    if (!key) return;
    const message = decodeV1Message(payload, key);
    const answer = message ? rpcAnswer(message) : null;
    if (!answer) return;
    const wait = session.waiting.get(answer.id);
    if (!wait) return;
    session.waiting.delete(answer.id);
    clearTimeout(wait.timer);
    if ("error" in answer) wait.reject(new RoborockError("vacuum_refused", errorCode(answer.error)));
    else if (answer.result === "unknown_method") wait.reject(new RoborockError("not_supported"));
    else wait.resolve(answer.result);
  });
  // Closes by itself when unused, even if the first request never gets as far as sending.
  keepAlive(householdId, session);
  return session;
}

function errorCode(error: unknown): number | null {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === "number" && Number.isInteger(code) ? code : null;
}

async function sessionFor(householdId: number, login: RoborockLogin): Promise<Session> {
  const held = backoff.get(householdId);
  if (held && held.until > Date.now()) throw new RoborockError(held.problem);
  const existing = sessions.get(householdId);
  if (existing) {
    const session = await existing.catch(() => null);
    if (session && !session.mqtt.closed && session.user === login.rriot.u) return session;
    if (session) {
      failSession(householdId, session, new RoborockError("unavailable"));
      session.mqtt.close();
    }
  }
  const opening = openSession(householdId, login);
  sessions.set(householdId, opening);
  opening.then(session => {
    session.entry = opening;
  }, () => {
    if (sessions.get(householdId) === opening) sessions.delete(householdId);
  });
  return opening;
}

function keepAlive(householdId: number, session: Session): void {
  session.lastUsed = Date.now();
  closeWhenIdle(householdId, session, SESSION_IDLE_MS);
}

/**
 * Closes the connection once it has been unused for SESSION_IDLE_MS, or
 * SESSION_WALL_IDLE_MS while the wall screen is asking; checks at most a
 * minute apart after the first wait, so it closes soon after the wall stops.
 */
function closeWhenIdle(householdId: number, session: Session, waitMs: number): void {
  if (session.idle) clearTimeout(session.idle);
  session.idle = setTimeout(() => {
    session.idle = null;
    const now = Date.now();
    if (session.waiting.size > 0 || sessionStaysOpen(session.lastUsed, now, keepOpenUntil.get(householdId) ?? 0)) {
      if (session.waiting.size > 0) session.lastUsed = now;
      return closeWhenIdle(householdId, session, SESSION_CHECK_MS);
    }
    failSession(householdId, session, new RoborockError("unavailable"));
    session.mqtt.close();
  }, waitMs);
  session.idle.unref?.();
}

/**
 * Sends one allowed RPC method to one vacuum and waits for its answer. Only
 * methods in VACUUM_COMMANDS; anything else is refused before it's built.
 */
export async function roborockRpc(householdId: number, login: RoborockLogin, duid: string, method: VacuumMethod, params: unknown[] = []): Promise<unknown> {
  if (!isVacuumMethod(method) || !(VACUUM_COMMANDS as readonly string[]).includes(method)) throw new RoborockError("not_allowed");
  const vacuum = login.vacuums.find(item => item.duid === duid);
  if (!vacuum) throw new RoborockError("not_allowed");
  if (!isV1(vacuum)) throw new RoborockError("not_supported");
  const session = await sessionFor(householdId, login);
  session.keys.set(vacuum.duid, vacuum.localKey);
  const topics = mqttParams(login.rriot, vacuum.duid);
  let subscribing = session.subscribed.get(vacuum.duid);
  if (!subscribing) {
    subscribing = session.mqtt.subscribe(topics.subscribe);
    session.subscribed.set(vacuum.duid, subscribing);
    subscribing.catch(() => session.subscribed.delete(vacuum.duid));
  }
  try {
    await subscribing;
  } catch {
    throw new RoborockError("unavailable");
  }
  keepAlive(householdId, session);
  const { id, message } = rpcRequest(method, params, login.rriot);
  const answer = new Promise<unknown>((resolve, reject) => {
    const timer = setTimeout(() => {
      session.waiting.delete(id);
      reject(new RoborockError("no_answer"));
      restartAfterNoAnswer(householdId, session);
    }, rpcTimeoutMs);
    session.waiting.set(id, { resolve, reject, timer });
  });
  try {
    session.mqtt.publish(topics.publish, encodeV1Message(message, vacuum.localKey));
  } catch {
    const wait = session.waiting.get(id);
    if (wait) clearTimeout(wait.timer);
    session.waiting.delete(id);
    throw new RoborockError("unavailable");
  }
  return answer;
}
