// ecobee thermostats, signed in with the household's ecobee.com email and
// password. UNOFFICIAL: ecobee stopped issuing developer API keys in 2024, so
// this signs in the way ecobee's own website does (its Auth0 login page and
// web app client id), exactly as Home Assistant's ecobee integration
// (python-ecobee-api ≥ 0.4) does. ecobee can change that login page at any
// time; when it does, connecting fails with "login_changed" and the
// thermostat keeps working until its stored login runs out.
//
// What HomeHub keeps: only the refresh token, encrypted. The password goes
// through the server once, at connect time, and is never stored or logged.
// We ask for read-only access (smartRead): no thermostat changes, no account
// or personal-data scopes.

import { createHash, randomBytes } from "node:crypto";
import type { ThermostatHold, ThermostatMode, ThermostatReading } from "./honeywellClient";

// ECOBEE_AUTH_URL / ECOBEE_API_URL let local tests point at a pretend ecobee; they are ignored in production.
function authBase(env: NodeJS.ProcessEnv = process.env): string {
  const override = env.NODE_ENV !== "production" ? env.ECOBEE_AUTH_URL?.trim() : "";
  return (override || "https://auth.ecobee.com").replace(/\/+$/, "");
}
function apiBase(env: NodeJS.ProcessEnv = process.env): string {
  const override = env.NODE_ENV !== "production" ? env.ECOBEE_API_URL?.trim() : "";
  return (override || "https://api.ecobee.com").replace(/\/+$/, "");
}

/** ecobee's own web app (from python-ecobee-api). Public values, not secrets. */
export const ECOBEE_WEB_CLIENT_ID = "183eORFPlXyz9BbDZwqexHPBQoVjgadh";
export const ECOBEE_WEB_REDIRECT_URI = "https://www.ecobee.com/home/authCallback";
const ECOBEE_AUDIENCE = "https://prod.ecobee.com/api/v1";
/** Read-only. ecobee's website asks for much more (smartWrite, piiRead, piiWrite, deleteGrants). */
export const ECOBEE_SCOPE = "openid offline_access smartRead";

const REQUEST_TIMEOUT_MS = 15_000;
const MAX_REDIRECTS = 10;
const EXPIRY_MARGIN_MS = 60_000;
const DEFAULT_TOKEN_SECONDS = 3_600;

// ── errors ───────────────────────────────────────────────────────────────────

export type EcobeeProblem =
  | "wrong_login" // ecobee rejected the email or password
  | "wrong_code" // the two-step code wasn't accepted
  | "unsupported_mfa" // the account uses a two-step method we can't answer (push, email)
  | "login_changed" // ecobee's login page didn't behave as expected (changed, or a robot check)
  | "not_connected"
  | "reconnect" // ecobee stopped accepting our stored login; a parent reconnects
  | "rate_limited"
  | "unavailable";

export class EcobeeError extends Error {
  constructor(public readonly problem: EcobeeProblem, message: string) {
    super(message);
    this.name = "EcobeeError";
  }
}

export function ecobeeProblemMessage(problem: EcobeeProblem): string {
  switch (problem) {
    case "wrong_login": return "ecobee didn't accept that email and password.";
    case "wrong_code": return "ecobee didn't accept that code. Try the newest one.";
    case "unsupported_mfa": return "Your ecobee account uses a two-step sign-in HomeHub can't answer (push or email). Switch it to an authenticator app or text message in the ecobee app, then try again.";
    case "login_changed": return "ecobee's sign-in page didn't work the way HomeHub expects. ecobee may have changed it; try again later.";
    case "not_connected": return "ecobee isn't connected yet. A parent can connect it in Settings → Thermostats.";
    case "reconnect": return "ecobee needs to be connected again. A parent can do that in Settings → Thermostats.";
    case "rate_limited": return "ecobee asked us to slow down. The thermostat will update in a few minutes.";
    case "unavailable": return "The ecobee thermostat isn't available right now.";
  }
}

// ── a tiny browser: cookies and redirects, only on ecobee's sign-in host ──────

class AuthSession {
  readonly cookies = new Map<string, string>();
  constructor(readonly origin: string, initial?: Record<string, string>) {
    for (const [name, value] of Object.entries(initial ?? {})) this.cookies.set(name, value);
  }

  private remember(response: Response): void {
    for (const line of response.headers.getSetCookie()) {
      const [pair] = line.split(";");
      const at = pair.indexOf("=");
      if (at <= 0) continue;
      const name = pair.slice(0, at).trim();
      const value = pair.slice(at + 1).trim();
      if (/;\s*max-age=0\b/i.test(line) || value === "") this.cookies.delete(name);
      else this.cookies.set(name, value);
    }
  }

  async request(url: string, form?: Record<string, string>): Promise<Response> {
    if (new URL(url).origin !== this.origin) throw new EcobeeError("login_changed", "sign-in left ecobee's sign-in host");
    const headers: Record<string, string> = { Accept: "text/html,application/json" };
    if (this.cookies.size > 0) headers.Cookie = [...this.cookies].map(([name, value]) => `${name}=${value}`).join("; ");
    if (form) headers["Content-Type"] = "application/x-www-form-urlencoded";
    let response: Response;
    try {
      response = await fetch(url, {
        method: form ? "POST" : "GET",
        headers,
        body: form ? new URLSearchParams(form).toString() : undefined,
        redirect: "manual",
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch {
      throw new EcobeeError("unavailable", "couldn't reach ecobee");
    }
    this.remember(response);
    if (response.status === 429) throw new EcobeeError("rate_limited", "sign-in rate-limited");
    return response;
  }

  /**
   * Follows redirects while they stay on the sign-in host. Returns where it
   * landed: the last page fetched, or the first address off the host (the
   * callback with the code), which is never fetched.
   */
  async follow(url: string, response: Response): Promise<{ url: string; status: number }> {
    let current = url;
    for (let hop = 0; hop < MAX_REDIRECTS; hop += 1) {
      const location = response.headers.get("location");
      if (response.status < 300 || response.status >= 400 || !location) {
        await response.body?.cancel().catch(() => undefined);
        return { url: current, status: response.status };
      }
      await response.body?.cancel().catch(() => undefined);
      const next = new URL(location, current).toString();
      if (new URL(next).origin !== this.origin) return { url: next, status: response.status };
      current = next;
      response = await this.request(current);
    }
    throw new EcobeeError("login_changed", "too many redirects");
  }
}

function param(url: string, name: string): string {
  try {
    return new URL(url).searchParams.get(name) ?? "";
  } catch {
    return "";
  }
}

function pathOf(url: string): string {
  try {
    return new URL(url).pathname;
  } catch {
    return "";
  }
}

function pkcePair(): { verifier: string; challenge: string } {
  const verifier = randomBytes(48).toString("base64url");
  return { verifier, challenge: createHash("sha256").update(verifier).digest("base64url") };
}

// ── signing in ───────────────────────────────────────────────────────────────

export interface EcobeeTokens {
  accessToken: string;
  refreshToken: string | null;
  expiresAt: number;
  /** What ecobee says it granted (space-separated), when it says. */
  scope: string;
}

/** Scopes we never asked for that would let a token change things or read personal data. */
const BROADER_SCOPES = ["smartWrite", "piiRead", "piiWrite", "deleteGrants"];

/** Which unasked-for scopes ecobee granted anyway (Auth0 apps can hand out their defaults). */
export function extraEcobeeScopes(granted: string): string[] {
  const have = new Set(granted.split(/\s+/).filter(Boolean));
  return BROADER_SCOPES.filter(scope => have.has(scope));
}

/** Where a sign-in paused for a two-step code. Kept on the server only; it holds sign-in cookies. */
export interface EcobeeMfaChallenge {
  url: string;
  state: string;
  cookies: Record<string, string>;
  verifier: string;
  mfaType: "otp" | "sms";
}

export type EcobeeLoginResult =
  | { kind: "tokens"; tokens: EcobeeTokens }
  | { kind: "mfa"; challenge: EcobeeMfaChallenge };

export function parseEcobeeTokens(body: unknown, now = Date.now()): EcobeeTokens {
  const data = body as { access_token?: unknown; refresh_token?: unknown; expires_in?: unknown; scope?: unknown } | null;
  if (!data || typeof data.access_token !== "string" || !data.access_token) {
    throw new EcobeeError("unavailable", "token response had no access token");
  }
  const seconds = Number(data.expires_in);
  return {
    accessToken: data.access_token,
    refreshToken: typeof data.refresh_token === "string" && data.refresh_token ? data.refresh_token : null,
    expiresAt: now + (Number.isFinite(seconds) && seconds > 0 ? seconds : DEFAULT_TOKEN_SECONDS) * 1000,
    scope: typeof data.scope === "string" ? data.scope : "",
  };
}

async function tokenRequest(params: Record<string, string>, refreshing: boolean): Promise<EcobeeTokens> {
  let response: Response;
  try {
    response = await fetch(`${authBase()}/oauth/token`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
      body: new URLSearchParams({ ...params, client_id: ECOBEE_WEB_CLIENT_ID }).toString(),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch {
    throw new EcobeeError("unavailable", "couldn't reach ecobee");
  }
  const body = await response.json().catch(() => null) as { error?: unknown } | null;
  if (response.ok) return parseEcobeeTokens(body);
  if (response.status === 429) throw new EcobeeError("rate_limited", "token request rate-limited");
  if (refreshing && (body?.error === "invalid_grant" || response.status === 401 || response.status === 403)) {
    throw new EcobeeError("reconnect", `token refresh refused (${response.status})`);
  }
  throw new EcobeeError(refreshing ? "unavailable" : "login_changed", `token endpoint said ${response.status}`);
}

async function finishWithCode(landedUrl: string, verifier: string): Promise<EcobeeTokens> {
  // Only accept a code delivered to ecobee's own callback address.
  if (!landedUrl.startsWith(`${ECOBEE_WEB_REDIRECT_URI}?`)) throw new EcobeeError("login_changed", "unexpected landing after sign-in");
  const code = param(landedUrl, "code");
  if (!code) throw new EcobeeError("login_changed", "no code after sign-in");
  const tokens = await tokenRequest({ grant_type: "authorization_code", code, code_verifier: verifier, redirect_uri: ECOBEE_WEB_REDIRECT_URI }, false);
  if (!tokens.refreshToken) throw new EcobeeError("login_changed", "no refresh token");
  return tokens;
}

function afterPassword(landed: { url: string; status: number }, session: AuthSession, verifier: string): Promise<EcobeeLoginResult> | EcobeeLoginResult {
  const path = pathOf(landed.url);
  if (path.startsWith("/u/mfa-otp-challenge") || path.startsWith("/u/mfa-sms-challenge")) {
    return {
      kind: "mfa",
      challenge: {
        url: landed.url,
        state: param(landed.url, "state"),
        cookies: Object.fromEntries(session.cookies),
        verifier,
        mfaType: path.startsWith("/u/mfa-sms") ? "sms" : "otp",
      },
    };
  }
  if (path.startsWith("/u/mfa-")) throw new EcobeeError("unsupported_mfa", "unsupported two-step method");
  if (path.startsWith("/u/login/password") || path.startsWith("/u/login/identifier")) throw new EcobeeError("wrong_login", "password rejected");
  return finishWithCode(landed.url, verifier).then(tokens => ({ kind: "tokens" as const, tokens }));
}

/** Signs in to ecobee.com. Resolves to tokens, or to a challenge when ecobee asks for a two-step code. */
export async function startEcobeeLogin(email: string, password: string): Promise<EcobeeLoginResult> {
  const origin = new URL(authBase()).origin;
  const session = new AuthSession(origin);
  const { verifier, challenge } = pkcePair();
  const authorize = new URL(`${authBase()}/authorize`);
  authorize.search = new URLSearchParams({
    response_type: "code",
    client_id: ECOBEE_WEB_CLIENT_ID,
    redirect_uri: ECOBEE_WEB_REDIRECT_URI,
    audience: ECOBEE_AUDIENCE,
    scope: ECOBEE_SCOPE,
    code_challenge: challenge,
    code_challenge_method: "S256",
  }).toString();

  const start = await session.follow(authorize.toString(), await session.request(authorize.toString()));
  if (!pathOf(start.url).startsWith("/u/login/identifier") || start.status !== 200) {
    throw new EcobeeError("login_changed", "no email step");
  }
  // Auth0 Universal Login: the email first, then the password.
  const identifierUrl = start.url;
  const afterEmail = await session.follow(identifierUrl, await session.request(identifierUrl, { state: param(identifierUrl, "state"), username: email }));
  if (!pathOf(afterEmail.url).startsWith("/u/login/password")) {
    if (pathOf(afterEmail.url).startsWith("/u/login/identifier") && afterEmail.status < 500) throw new EcobeeError("wrong_login", "email rejected");
    throw new EcobeeError("login_changed", "no password step");
  }
  const passwordUrl = afterEmail.url;
  const response = await session.request(passwordUrl, { state: param(passwordUrl, "state"), username: email, password });
  if (response.status === 400 || response.status === 401) {
    await response.body?.cancel().catch(() => undefined);
    throw new EcobeeError("wrong_login", "password rejected");
  }
  return afterPassword(await session.follow(passwordUrl, response), session, verifier);
}

/** Answers the two-step challenge with the code from the parent's authenticator app or text message. */
export async function submitEcobeeMfa(challenge: EcobeeMfaChallenge, code: string): Promise<EcobeeTokens> {
  const origin = new URL(authBase()).origin;
  if (new URL(challenge.url).origin !== origin) throw new EcobeeError("login_changed", "challenge from another host");
  const session = new AuthSession(origin, challenge.cookies);
  const response = await session.request(challenge.url, { state: challenge.state, code });
  if (response.status === 400 || response.status === 401) {
    await response.body?.cancel().catch(() => undefined);
    throw new EcobeeError("wrong_code", "code rejected");
  }
  const landed = await session.follow(challenge.url, response);
  if (pathOf(landed.url).startsWith("/u/mfa-")) throw new EcobeeError("wrong_code", "code rejected");
  return finishWithCode(landed.url, challenge.verifier);
}

export function refreshEcobeeToken(refreshToken: string): Promise<EcobeeTokens> {
  return tokenRequest({ grant_type: "refresh_token", refresh_token: refreshToken }, true);
}

// ── readings ─────────────────────────────────────────────────────────────────

/** ecobee reports temperatures in tenths of a degree Fahrenheit. */
function tenthsF(value: unknown, unit: "F" | "C"): number | null {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  // -5002 means "unknown", -5003 "calibrating".
  if (value <= -5000) return null;
  const fahrenheit = value / 10;
  return unit === "F" ? Math.round(fahrenheit * 10) / 10 : Math.round(((fahrenheit - 32) * 5 / 9) * 2) / 2;
}

function cleanText(value: unknown, max = 60): string {
  return typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, max) : "";
}

function parseMode(value: unknown): ThermostatMode {
  switch (value) {
    case "heat": case "auxHeatOnly": return "heat";
    case "cool": return "cool";
    case "auto": return "auto";
    case "off": return "off";
    default: return "other";
  }
}

function parseHold(events: unknown): ThermostatHold {
  if (!Array.isArray(events)) return "schedule";
  const running = events.find(event => event && (event as { running?: unknown }).running === true) as { type?: unknown; endDate?: unknown } | undefined;
  if (!running) return "schedule";
  if (running.type === "vacation") return "permanent";
  // An "indefinite" hold is a hold that ends years from now (ecobee uses 2035).
  const endYear = typeof running.endDate === "string" ? Number(running.endDate.slice(0, 4)) : NaN;
  return Number.isFinite(endYear) && endYear >= new Date().getUTCFullYear() + 2 ? "permanent" : "temporary";
}

/** The thermostat API's `thermostatList` → readings, all filed under "Home". Leaves out identifiers, serials and addresses. */
export function parseEcobeeThermostats(body: unknown, place = "Home"): ThermostatReading[] {
  const list = (body as { thermostatList?: unknown } | null)?.thermostatList;
  if (!Array.isArray(list)) return [];
  const readings: ThermostatReading[] = [];
  for (const raw of list) {
    const thermostat = raw as Record<string, unknown> | null;
    if (!thermostat || typeof thermostat !== "object") continue;
    const runtime = (thermostat.runtime ?? {}) as Record<string, unknown>;
    const settings = (thermostat.settings ?? {}) as Record<string, unknown>;
    const unit: "F" | "C" = settings.useCelsius === true ? "C" : "F";
    const mode = parseMode(settings.hvacMode);
    const humidity = typeof runtime.actualHumidity === "number" && Number.isFinite(runtime.actualHumidity) && runtime.actualHumidity >= 0
      ? Math.min(100, Math.round(runtime.actualHumidity))
      : null;
    readings.push({
      provider: "ecobee",
      place,
      name: cleanText(thermostat.name) || "Thermostat",
      unit,
      temperature: tenthsF(runtime.actualTemperature, unit),
      humidity,
      outdoorTemperature: null,
      mode,
      heatSetpoint: tenthsF(runtime.desiredHeat, unit),
      coolSetpoint: tenthsF(runtime.desiredCool, unit),
      hold: parseHold(thermostat.events),
      online: runtime.connected !== false,
    });
  }
  return readings;
}

// ── the session: one cached access token per household ───────────────────────

export interface EcobeeTokenStore {
  /** `version` identifies the stored login (its updated_at); writes back pass it so they never touch a newer connection. */
  load(householdId: number): Promise<{ refreshToken: string; needsReconnect: boolean; version?: unknown } | null>;
  saveRefreshToken(householdId: number, refreshToken: string, version?: unknown): Promise<void>;
  markNeedsReconnect(householdId: number, version?: unknown): Promise<void>;
}

const accessTokens = new Map<number, { token: string; expiresAt: number }>();
const refreshing = new Map<number, Promise<string>>();
const generations = new Map<number, number>();

export function forgetEcobeeSession(householdId: number): void {
  accessTokens.delete(householdId);
  refreshing.delete(householdId);
  generations.set(householdId, (generations.get(householdId) ?? 0) + 1);
}

async function accessTokenFor(householdId: number, store: EcobeeTokenStore): Promise<string> {
  const cached = accessTokens.get(householdId);
  if (cached && cached.expiresAt - EXPIRY_MARGIN_MS > Date.now()) return cached.token;
  const pending = refreshing.get(householdId);
  if (pending) return pending;
  const generation = generations.get(householdId) ?? 0;
  const work = (async () => {
    const stored = await store.load(householdId);
    if (!stored) throw new EcobeeError("not_connected", "not connected");
    if (stored.needsReconnect) throw new EcobeeError("reconnect", "needs reconnecting");
    try {
      const tokens = await refreshEcobeeToken(stored.refreshToken);
      if (tokens.refreshToken && tokens.refreshToken !== stored.refreshToken) {
        await store.saveRefreshToken(householdId, tokens.refreshToken, stored.version);
      }
      if ((generations.get(householdId) ?? 0) === generation) {
        accessTokens.set(householdId, { token: tokens.accessToken, expiresAt: tokens.expiresAt });
      }
      return tokens.accessToken;
    } catch (error) {
      // Stop using a refused login until a parent reconnects, so we never loop against ecobee.
      if (error instanceof EcobeeError && error.problem === "reconnect") await store.markNeedsReconnect(householdId, stored.version);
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

const SELECTION = JSON.stringify({
  selection: { selectionType: "registered", selectionMatch: "", includeRuntime: true, includeSettings: true, includeEvents: true },
});

/** ecobee answers API errors as HTTP 500 with `status.code`: 14 = token expired, 1 and 16 = token not valid. */
function statusCode(body: unknown): number | null {
  const code = (body as { status?: { code?: unknown } } | null)?.status?.code;
  return typeof code === "number" ? code : null;
}

/** Every thermostat on the connected account. */
export async function fetchEcobeeThermostats(householdId: number, store: EcobeeTokenStore): Promise<ThermostatReading[]> {
  const url = `${apiBase()}/1/thermostat?${new URLSearchParams({ json: SELECTION })}`;
  const send = async (token: string) => {
    try {
      const response = await fetch(url, {
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json;charset=UTF-8" },
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
      return { response, body: await response.json().catch(() => null) as unknown };
    } catch {
      throw new EcobeeError("unavailable", "couldn't reach ecobee");
    }
  };
  let { response, body } = await send(await accessTokenFor(householdId, store));
  const code = statusCode(body);
  if (response.status === 401 || code === 14 || code === 1 || code === 16) {
    // The access token expired early or was revoked: get a fresh one and try once more.
    accessTokens.delete(householdId);
    ({ response, body } = await send(await accessTokenFor(householdId, store)));
  }
  if (response.status === 429) throw new EcobeeError("rate_limited", "thermostat rate-limited");
  if (!response.ok) throw new EcobeeError("unavailable", `thermostat said ${response.status} (${statusCode(body) ?? "-"})`);
  return parseEcobeeThermostats(body);
}
