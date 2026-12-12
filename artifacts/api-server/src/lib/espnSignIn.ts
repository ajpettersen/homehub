// "Sign in with ESPN": a parent types the household ESPN account's email and
// password in Settings, and the server signs in to Disney's account service
// (MyDisney, the one ESPN uses) once, the way ESPN's website does, to get the
// two values private leagues need (espn_s2 and SWID). Only those are kept
// (encrypted, by the caller). The password is used for this one request and
// then dropped: never stored, never logged, never sent anywhere but Disney.
//
// Disney's sign-in is unofficial and guarded against bots. When it wants more
// than a password (a captcha, a code sent by email or text, a risk check),
// HomeHub does NOT try to get around it: it says so, and Settings offers the
// copy-from-your-browser steps instead. Attempts are rate limited per
// household and server-wide, and a refusal for being automated backs that
// household off for an hour, so HomeHub can't hammer the account into a lock.

import { EspnError, normalizeEspnLogin, type EspnLogin } from "./espnFantasy";

const DEFAULT_SIGN_IN_URL = "https://registerdisney.go.com";
/** ESPN's website client id at Disney. */
const CLIENT_ID = "ESPN-ONESITE.WEB-PROD";
const REQUEST_TIMEOUT_MS = 10_000;
const MAX_BODY_BYTES = 256 * 1024;
const USER_AGENT = "Mozilla/5.0 (compatible; HomeHub; +household wall screen)";

/** ESPN_SIGN_IN_URL points at a fake Disney for local testing; production always uses Disney's own host. */
export function espnSignInBase(env: NodeJS.ProcessEnv = process.env): string {
  const override = env.NODE_ENV !== "production" ? env.ESPN_SIGN_IN_URL?.trim() : "";
  return (override || DEFAULT_SIGN_IN_URL).replace(/\/+$/, "");
}

export type SignInOutcome =
  | { kind: "ok"; login: EspnLogin }
  /** Disney said the email or password is wrong. */
  | { kind: "wrong_password" }
  /** Disney wants a captcha, a one-time code or another check a server can't (and shouldn't) do. */
  | { kind: "needs_browser"; reason: "captcha" | "code" | "other" }
  /** Disney locked sign-in for this account for now (too many tries). */
  | { kind: "locked" }
  /** Disney is down, slow, or answered something we can't read. */
  | { kind: "unavailable" };

export function normalizeSignIn(email: unknown, password: unknown): { email: string; password: string } | { error: string } {
  const cleanEmail = typeof email === "string" ? email.trim() : "";
  if (!/^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,}$/.test(cleanEmail) || cleanEmail.length > 254) {
    return { error: "Type the email address you use to sign in to ESPN." };
  }
  if (typeof password !== "string" || password.length === 0 || password.length > 256) {
    return { error: "Type the ESPN password." };
  }
  return { email: cleanEmail, password };
}

async function readCapped(response: Response): Promise<string> {
  if (!response.body) return "";
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_BODY_BYTES) {
      await reader.cancel().catch(() => {});
      throw new EspnError("unavailable", "Disney response too large");
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf8");
}

type Json = Record<string, unknown>;
const obj = (value: unknown): Json => (value && typeof value === "object" && !Array.isArray(value) ? value as Json : {});

/** A string field anywhere in the answer (Disney nests these differently over time). */
function findString(value: unknown, names: readonly string[], depth = 0): string | null {
  if (!value || typeof value !== "object" || depth > 5) return null;
  for (const [key, inner] of Object.entries(value as Json)) {
    if (names.includes(key.toLowerCase()) && typeof inner === "string" && inner) return inner;
  }
  for (const inner of Object.values(value as Json)) {
    const found = findString(inner, names, depth + 1);
    if (found) return found;
  }
  return null;
}

/**
 * Disney's error codes (names only, no account data). Exported so the route
 * can log them: they're how we learn what a real account runs into.
 */
export function errorCodes(body: unknown): string[] {
  const errors = obj(obj(body).error).errors;
  return (Array.isArray(errors) ? errors : [])
    .map(error => obj(error).code)
    .filter((code): code is string => typeof code === "string" && /^[A-Z0-9_.-]{1,80}$/.test(code))
    .slice(0, 5);
}

/** What Disney's error codes mean for us. Unknown codes count as "needs a browser", never as a wrong password. */
export function classifyErrors(codes: string[], status: number): SignInOutcome {
  const all = codes.join(" ");
  if (status === 429 || /RATE|TOO_MANY|THROTTL/.test(all)) return { kind: "locked" };
  if (/LOCK|SUSPEND|DISABLED/.test(all)) return { kind: "locked" };
  if (/CAPTCHA|RECAPTCHA|PALOMINO|BOT|RISK|CHALLENGE/.test(all)) return { kind: "needs_browser", reason: "captcha" };
  if (/OTP|PASSCODE|VERIF|MFA|2FA|TWO_FACTOR|CODE_REQUIRED/.test(all)) return { kind: "needs_browser", reason: "code" };
  if (/AUTHORIZATION_CREDENTIALS|INVALID_CREDENTIALS|INVALID_PASSWORD|ACCOUNT_NOT_FOUND/.test(all)) return { kind: "wrong_password" };
  if (status >= 500) return { kind: "unavailable" };
  return { kind: "needs_browser", reason: "other" };
}

/** A non-JSON or key refusal: 429 is a lock, other 4xx is Disney turning HomeHub away, the rest is an outage. */
function refusal(status: number): SignInOutcome {
  if (status === 429) return { kind: "locked" };
  if (status >= 400 && status < 500) return { kind: "needs_browser", reason: "other" };
  return { kind: "unavailable" };
}

async function post(url: string, init: { headers: Record<string, string>; body?: string }): Promise<Response> {
  try {
    return await fetch(url, { method: "POST", headers: init.headers, body: init.body, redirect: "manual", signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
  } catch {
    throw new EspnError("unavailable", "Disney request failed");
  }
}

/**
 * One sign-in, no retries. Never throws: every failure is an outcome. The
 * result's `codes` are Disney's error code names, safe to log; nothing else
 * from the answer is.
 */
export async function signInToEspn(email: string, password: string, options: { env?: NodeJS.ProcessEnv } = {}): Promise<SignInOutcome & { codes: string[] }> {
  const base = `${espnSignInBase(options.env)}/jgc/v8/client/${CLIENT_ID}`;
  try {
    const keyResponse = await post(`${base}/api-key?langPref=en-US`, { headers: { "User-Agent": USER_AGENT } });
    await keyResponse.body?.cancel().catch(() => {});
    const apiKey = keyResponse.headers.get("api-key");
    if (!keyResponse.ok || !apiKey || apiKey.length > 2000 || /[\r\n]/.test(apiKey)) {
      return { ...refusal(keyResponse.status), codes: [] };
    }
    const response = await post(`${base}/guest/login?langPref=en-US`, {
      headers: {
        Authorization: `APIKEY ${apiKey}`,
        "Content-Type": "application/json",
        Accept: "application/json",
        "User-Agent": USER_AGENT,
      },
      body: JSON.stringify({ loginValue: email, password }),
    });
    if (response.status >= 300 && response.status < 400) {
      await response.body?.cancel().catch(() => {});
      return { kind: "needs_browser", reason: "other", codes: [] };
    }
    let body: unknown;
    try {
      body = JSON.parse(await readCapped(response));
    } catch {
      // Disney's bot wall answers with a web page, not JSON.
      return { ...refusal(response.status), codes: [] };
    }
    const codes = errorCodes(body);
    if (!response.ok || codes.length > 0) return { ...classifyErrors(codes, response.status), codes };

    const data = obj(body).data;
    const s2 = findString(data, ["s2", "espn_s2"]);
    const swid = findString(obj(data).profile, ["swid"]) ?? findString(data, ["swid"]);
    const login = normalizeEspnLogin(s2, swid);
    // Signed in, but without the two values: Disney changed its answer, or wants another step.
    if ("error" in login) return { kind: "needs_browser", reason: "other", codes: [] };
    return { kind: "ok", login, codes: [] };
  } catch {
    return { kind: "unavailable", codes: [] };
  }
}

// ── keeping HomeHub from hammering the account ────────────────────────────────

const pausedUntil = new Map<number, number>();
const PAUSE_MS = 60 * 60_000;

/** After Disney refuses an automated sign-in or locks it, wait an hour before letting this household try again. */
export function pauseSignIn(householdId: number, now = Date.now()): void {
  pausedUntil.set(householdId, now + PAUSE_MS);
  if (pausedUntil.size > 500) {
    for (const [id, until] of pausedUntil) if (until < now) pausedUntil.delete(id);
  }
}

/** Minutes left on a pause, or 0. */
export function signInPausedFor(householdId: number, now = Date.now()): number {
  const until = pausedUntil.get(householdId) ?? 0;
  return until > now ? Math.ceil((until - now) / 60_000) : 0;
}

const wrongPasswords = new Map<number, number[]>();
const WRONG_PASSWORD_LIMIT = 3;

/**
 * Counts a wrong password. After three in an hour that household waits an
 * hour, so typos (or guessing) can't get Disney to lock the family's account.
 * Returns true when this one started the pause.
 */
export function noteWrongPassword(householdId: number, now = Date.now()): boolean {
  const recent = (wrongPasswords.get(householdId) ?? []).filter(at => now - at < PAUSE_MS);
  recent.push(now);
  wrongPasswords.set(householdId, recent);
  if (wrongPasswords.size > 500) {
    for (const [id, times] of wrongPasswords) if (times.every(at => now - at >= PAUSE_MS)) wrongPasswords.delete(id);
  }
  if (recent.length < WRONG_PASSWORD_LIMIT) return false;
  wrongPasswords.delete(householdId);
  pauseSignIn(householdId, now);
  return true;
}

export function forgetSignInPauses(): void {
  pausedUntil.clear();
  wrongPasswords.clear();
}
