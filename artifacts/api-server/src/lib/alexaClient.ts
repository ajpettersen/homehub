import { createHash, randomBytes } from "node:crypto";

// Amazon Alexa, for playing music on the household's Echos. Amazon has no
// public API for this; this follows what the Alexa phone app does, as the
// community libraries do (ioBroker's alexa-remote / alexa-cookie, Home
// Assistant's Alexa Media Player). Unofficial: Amazon can change it.
//
// Sign-in never touches the password: a parent signs in on Amazon's own page
// in their own browser (PKCE, like the Alexa app), Amazon lands on a "page not
// found" address carrying a one-time code, the parent pastes that address
// into Settings, and HomeHub registers itself as a device with the code. Only
// the resulting refresh token and Alexa cookies are kept, encrypted.
//
// That session can do anything the Alexa app can (lists, smart home, maybe
// purchases), so this file is the limit: it only offers the music operations
// below, and every request is checked against ALLOWED before it is sent.
//
// ALEXA_WWW_URL / ALEXA_AUTH_URL / ALEXA_SITE_URL point at a fake Amazon for
// local tests; they are ignored in production. US Amazon (amazon.com) only.

const DEV = () => process.env.NODE_ENV !== "production";
const WWW = () => (DEV() && process.env.ALEXA_WWW_URL) || "https://www.amazon.com";
const AUTH = () => (DEV() && process.env.ALEXA_AUTH_URL) || "https://api.amazon.com";
const SITE = () => (DEV() && process.env.ALEXA_SITE_URL) || "https://alexa.amazon.com";
const COOKIE_DOMAIN = ".amazon.com";

const APP_VERSION = "2.2.651540.0";
const USER_AGENT = `AmazonWebView/Amazon Alexa/${APP_VERSION}/iOS/18.3.1/iPhone`;
/** The Alexa iOS app's device type; registration is as that app, named HomeHub. */
const DEVICE_TYPE = "A2IVLV5VM2W81";
const APP_NAME = "HomeHub";
const REQUEST_TIMEOUT_MS = 8_000;
/** Alexa cookies last about 14 days; refresh well before. */
export const COOKIE_REFRESH_MS = 4 * 24 * 60 * 60_000;

export type AlexaProblem =
  | "not_connected" // no parent has connected Alexa
  | "reconnect" // Amazon stopped accepting the sign-in; a parent reconnects in Settings
  | "bad_landing" // the pasted address isn't Amazon's sign-in result
  | "sign_in_expired" // the sign-in was started too long ago (or the server restarted)
  | "unknown_echo" // not one of this household's Echos (any more)
  | "not_found" // Alexa couldn't find music for that
  | "rate_limited"
  | "unavailable"; // Amazon didn't answer, or answered something unexpected

export class AlexaError extends Error {
  constructor(readonly problem: AlexaProblem, message: string) {
    super(message);
  }
}

export function alexaProblemMessage(problem: AlexaProblem): string {
  switch (problem) {
    case "not_connected": return "Alexa isn't connected yet. A parent can connect it in Settings → Wall Screen.";
    case "reconnect": return "Alexa needs a parent to reconnect it in Settings → Wall Screen.";
    case "bad_landing": return "That isn't the address Amazon showed after signing in. Copy the whole address from the \"page not found\" page and paste it here.";
    case "sign_in_expired": return "That sign-in took too long. Start again.";
    case "unknown_echo": return "That Echo isn't on the household's Alexa account anymore.";
    case "not_found": return "Alexa couldn't find that on Spotify.";
    case "rate_limited": return "Alexa asked us to slow down. Try again in a moment.";
    case "unavailable": return "Alexa isn't answering right now. Try again in a moment.";
  }
}

/** What is kept (encrypted) after signing in. Never sent to a browser or logged. */
export interface AlexaLogin {
  refreshToken: string;
  /** HomeHub's own device serial, made up at sign-in. */
  deviceSerial: string;
  /** Cookies for alexa.amazon.com, from the refresh token. */
  cookie: string;
  csrf: string;
  cookieAt: number;
}

export interface AlexaStore {
  load(householdId: number): Promise<{ login: AlexaLogin | null; needsReconnect: boolean } | null>;
  save(householdId: number, login: AlexaLogin): Promise<void>;
  markNeedsReconnect(householdId: number): Promise<void>;
}

// ── Sign-in ─────────────────────────────────────────────────────────────────

/** What the server remembers between "Connect" and the pasted address (in memory, 15 minutes). */
export interface AlexaPendingSignIn {
  verifier: string;
  deviceSerial: string;
  clientId: string;
}

function base64Url(buffer: Buffer): string {
  return buffer.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** Amazon's own sign-in page, set up like the Alexa app's, and what to remember for the code exchange. */
export function startAlexaSignIn(): { url: string; pending: AlexaPendingSignIn } {
  const verifier = base64Url(randomBytes(32));
  const challenge = base64Url(createHash("sha256").update(verifier).digest());
  const deviceSerial = randomBytes(16).toString("hex").toUpperCase();
  // The app's client id: the serial's hex, then "#" + the device type, all hex-encoded.
  const clientId = Buffer.from(`${deviceSerial}#${DEVICE_TYPE}`).toString("hex");
  const params = new URLSearchParams({
    "openid.return_to": "https://www.amazon.com/ap/maplanding",
    "openid.assoc_handle": "amzn_dp_project_dee_ios",
    "openid.identity": "http://specs.openid.net/auth/2.0/identifier_select",
    pageId: "amzn_dp_project_dee_ios",
    accountStatusPolicy: "P1",
    "openid.claimed_id": "http://specs.openid.net/auth/2.0/identifier_select",
    "openid.mode": "checkid_setup",
    "openid.ns.oa2": "http://www.amazon.com/ap/ext/oauth/2",
    "openid.oa2.client_id": `device:${clientId}`,
    "openid.ns.pape": "http://specs.openid.net/extensions/pape/1.0",
    "openid.oa2.response_type": "code",
    "openid.ns": "http://specs.openid.net/auth/2.0",
    "openid.pape.max_auth_age": "0",
    "openid.oa2.scope": "device_auth_access",
    "openid.oa2.code_challenge_method": "S256",
    "openid.oa2.code_challenge": challenge,
  });
  return { url: `${WWW()}/ap/signin?${params}`, pending: { verifier, deviceSerial, clientId } };
}

/** The one-time code from the address Amazon lands on after sign-in, or null if it isn't that address. */
export function codeFromLandingUrl(pasted: string): string | null {
  let url: URL;
  try {
    url = new URL(pasted.trim());
  } catch {
    return null;
  }
  const host = url.hostname.toLowerCase();
  if (url.protocol !== "https:" || (host !== "www.amazon.com" && host !== "amazon.com") || url.pathname !== "/ap/maplanding") return null;
  const code = url.searchParams.get("openid.oa2.authorization_code");
  return code && /^[A-Za-z0-9_\-.]{8,512}$/.test(code) ? code : null;
}

async function send(url: string, init: RequestInit): Promise<Response> {
  try {
    return await fetch(url, { ...init, redirect: "manual", signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
  } catch {
    throw new AlexaError("unavailable", "Amazon didn't answer");
  }
}

async function json(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    return null;
  }
}

/** Registers HomeHub as a device with the one-time code; returns the refresh token. */
async function registerDevice(code: string, pending: AlexaPendingSignIn): Promise<string> {
  const response = await send(`${AUTH()}/auth/register`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json", "User-Agent": USER_AGENT, "x-amzn-identity-auth-domain": "api.amazon.com" },
    body: JSON.stringify({
      requested_extensions: ["device_info", "customer_info"],
      cookies: { website_cookies: [], domain: COOKIE_DOMAIN },
      registration_data: {
        domain: "Device",
        app_version: APP_VERSION,
        device_type: DEVICE_TYPE,
        device_name: `%FIRST_NAME%'s%DUPE_STRATEGY_1ST%${APP_NAME}`,
        os_version: "18.3.1",
        device_serial: pending.deviceSerial,
        device_model: "iPhone",
        app_name: APP_NAME,
        software_version: "1",
      },
      auth_data: {
        client_id: pending.clientId,
        authorization_code: code,
        code_verifier: pending.verifier,
        code_algorithm: "SHA-256",
        client_domain: "DeviceLegacy",
      },
      requested_token_type: ["bearer", "website_cookies"],
    }),
  });
  const body = await json(response) as { response?: { success?: { tokens?: { bearer?: { refresh_token?: unknown } } } } } | null;
  const token = body?.response?.success?.tokens?.bearer?.refresh_token;
  if (response.status >= 500) throw new AlexaError("unavailable", `Amazon register: HTTP ${response.status}`);
  // A used or wrong code (or a PKCE mismatch) comes back as a 4xx without tokens.
  if (typeof token !== "string" || !token.startsWith("Atnr|")) throw new AlexaError("bad_landing", "Amazon didn't accept that sign-in");
  return token;
}

function cookieHeader(cookies: Map<string, string>): string {
  return [...cookies].map(([name, value]) => `${name}=${value}`).join("; ");
}

/** Alexa cookies (and the csrf one) from the refresh token. Throws "reconnect" when Amazon refuses the token. */
async function cookiesFromRefreshToken(refreshToken: string): Promise<{ cookie: string; csrf: string }> {
  const response = await send(`${WWW()}/ap/exchangetoken/cookies`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "*/*", "User-Agent": USER_AGENT, "x-amzn-identity-auth-domain": "api.amazon.com" },
    body: new URLSearchParams({
      "di.os.name": "iOS",
      app_version: APP_VERSION,
      domain: COOKIE_DOMAIN,
      source_token: refreshToken,
      requested_token_type: "auth_cookies",
      source_token_type: "refresh_token",
      "di.hw.version": "iPhone",
      "di.sdk.version": "6.12.4",
      app_name: APP_NAME,
      "di.os.version": "16.6",
    }),
  });
  if (response.status === 400 || response.status === 401 || response.status === 403) throw new AlexaError("reconnect", "Amazon refused the stored sign-in");
  if (!response.ok) throw new AlexaError("unavailable", `Amazon cookies: HTTP ${response.status}`);
  const body = await json(response) as { response?: { tokens?: { cookies?: Record<string, unknown> } } } | null;
  const list = body?.response?.tokens?.cookies?.[COOKIE_DOMAIN];
  if (!Array.isArray(list) || list.length === 0) throw new AlexaError("reconnect", "Amazon sent no cookies");
  const cookies = new Map<string, string>();
  for (const raw of list.slice(0, 50)) {
    const entry = raw as { Name?: unknown; Value?: unknown } | null;
    if (typeof entry?.Name === "string" && typeof entry.Value === "string" && /^[\w.-]{1,64}$/.test(entry.Name)) {
      cookies.set(entry.Name, entry.Value.replace(/^"|"$/g, "").replace(/[;\r\n]/g, ""));
    }
  }
  // The Alexa site hands out the csrf cookie on any page; /api/language is the light one.
  const page = await send(`${SITE()}/api/language`, { method: "GET", headers: siteHeaders(cookieHeader(cookies), "") });
  for (const line of page.headers.getSetCookie?.() ?? []) {
    const match = /^csrf=([^;]+)/.exec(line);
    if (match) cookies.set("csrf", match[1]);
  }
  const csrf = cookies.get("csrf");
  if (!csrf) throw new AlexaError("unavailable", "Alexa sent no csrf cookie");
  return { cookie: cookieHeader(cookies), csrf };
}

/** Finishes signing in with the pasted address. The result is what gets stored. */
export async function finishAlexaSignIn(pastedUrl: string, pending: AlexaPendingSignIn): Promise<AlexaLogin> {
  const code = codeFromLandingUrl(pastedUrl);
  if (!code) throw new AlexaError("bad_landing", "Not Amazon's sign-in result");
  const refreshToken = await registerDevice(code, pending);
  const { cookie, csrf } = await cookiesFromRefreshToken(refreshToken);
  return { refreshToken, deviceSerial: pending.deviceSerial, cookie, csrf, cookieAt: Date.now() };
}

// ── The allowed Alexa requests ──────────────────────────────────────────────

const SERIAL = /^[A-Za-z0-9]{6,40}$/;
const TYPE = /^[A-Za-z0-9]{6,20}$/;
/** Every request to the Alexa site must match one of these; nothing else is ever sent. */
const ALLOWED: Array<{ method: "GET" | "POST"; path: RegExp }> = [
  { method: "GET", path: /^\/api\/devices-v2\/device\?cached=true$/ },
  { method: "GET", path: /^\/api\/np\/player\?deviceSerialNumber=[A-Za-z0-9]+&deviceType=[A-Za-z0-9]+$/ },
  { method: "POST", path: /^\/api\/np\/command\?deviceSerialNumber=[A-Za-z0-9]+&deviceType=[A-Za-z0-9]+$/ },
  { method: "POST", path: /^\/api\/behaviors\/operation\/validate$/ },
  { method: "POST", path: /^\/api\/behaviors\/preview$/ },
];
const NP_COMMANDS = new Set(["PlayCommand", "PauseCommand", "NextCommand", "VolumeLevelCommand"]);
const MUSIC_OPERATION = "Alexa.Music.PlaySearchPhrase";

function siteHeaders(cookie: string, csrf: string): Record<string, string> {
  return {
    "User-Agent": USER_AGENT,
    Accept: "application/json; charset=utf-8",
    "Content-Type": "application/json; charset=utf-8",
    "Accept-Language": "en-US",
    Referer: "https://alexa.amazon.com/spa/index.html",
    Origin: "https://alexa.amazon.com",
    Cookie: cookie,
    ...(csrf ? { csrf } : {}),
  };
}

/** Checks a request against the allow-list, including what a POST body asks for. Throws if it isn't allowed. */
export function assertAllowed(method: "GET" | "POST", path: string, body?: unknown): void {
  if (!ALLOWED.some(rule => rule.method === method && rule.path.test(path))) throw new Error(`Alexa request not allowed: ${method} ${path.split("?")[0]}`);
  if (path.startsWith("/api/np/command")) {
    const type = (body as { type?: unknown } | null)?.type;
    if (typeof type !== "string" || !NP_COMMANDS.has(type)) throw new Error("Alexa command not allowed");
  }
  if (path === "/api/behaviors/operation/validate" && (body as { type?: unknown } | null)?.type !== MUSIC_OPERATION) {
    throw new Error("Alexa operation not allowed");
  }
  if (path === "/api/behaviors/preview") {
    let sequence: { startNode?: { type?: unknown; "@type"?: unknown } } | null = null;
    try {
      sequence = JSON.parse(String((body as { sequenceJson?: unknown } | null)?.sequenceJson ?? ""));
    } catch {
      sequence = null;
    }
    if (sequence?.startNode?.type !== MUSIC_OPERATION || (body as { behaviorId?: unknown }).behaviorId !== "PREVIEW") {
      throw new Error("Alexa sequence not allowed");
    }
  }
}

export interface Echo {
  serial: string;
  deviceType: string;
  name: string;
  customerId: string;
  /** A speaker group made in the Alexa app ("Everywhere", "Downstairs"). */
  group: boolean;
  /** For a group, the serials of its Echos. */
  members: string[];
  online: boolean;
}

/** Device families that are Echo-style speakers (and Alexa speaker groups). */
const SPEAKER_FAMILIES = new Set(["ECHO", "KNIGHT", "ROOK", "WHA"]);
const MAX_ECHOS = 50;

export function parseEchos(body: unknown): Echo[] {
  const devices = (body as { devices?: unknown } | null)?.devices;
  if (!Array.isArray(devices)) return [];
  const echos: Echo[] = [];
  for (const raw of devices) {
    if (echos.length >= MAX_ECHOS) break;
    const d = raw as Record<string, unknown> | null;
    if (!d || typeof d.serialNumber !== "string" || !SERIAL.test(d.serialNumber)) continue;
    if (typeof d.deviceType !== "string" || !TYPE.test(d.deviceType)) continue;
    if (typeof d.deviceFamily !== "string" || !SPEAKER_FAMILIES.has(d.deviceFamily)) continue;
    const capabilities = Array.isArray(d.capabilities) ? d.capabilities : [];
    const members = Array.isArray(d.clusterMembers) ? d.clusterMembers.filter((m): m is string => typeof m === "string" && SERIAL.test(m)) : [];
    const group = d.deviceFamily === "WHA" || members.length > 0;
    if (!group && !capabilities.includes("AUDIO_PLAYER")) continue;
    const name = typeof d.accountName === "string" ? d.accountName.replace(/[\u0000-\u001f\u007f<>]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 60) : "";
    if (!name) continue;
    echos.push({
      serial: d.serialNumber,
      deviceType: d.deviceType,
      name,
      customerId: typeof d.deviceOwnerCustomerId === "string" ? d.deviceOwnerCustomerId.slice(0, 40) : "",
      group,
      members,
      online: d.online !== false,
    });
  }
  return echos;
}

/** A spoken search phrase made safe to send: plain text, at most 120 characters. */
export function cleanPhrase(phrase: string): string {
  return phrase.replace(/[\u0000-\u001f\u007f"<>{}[\]\\]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 120);
}

const refreshing = new Map<number, Promise<AlexaLogin>>();

/** A household's Alexa session: only the music operations. */
export function alexaSession(householdId: number, store: AlexaStore) {
  const loadLogin = async (): Promise<AlexaLogin> => {
    const saved = await store.load(householdId);
    if (!saved) throw new AlexaError("not_connected", "Alexa isn't connected");
    if (saved.needsReconnect || !saved.login) throw new AlexaError("reconnect", "Alexa needs reconnecting");
    return saved.login;
  };

  // One refresh at a time per household; a refused token means reconnecting.
  const refresh = (login: AlexaLogin): Promise<AlexaLogin> => {
    const running = refreshing.get(householdId);
    if (running) return running;
    const work = (async () => {
      try {
        const { cookie, csrf } = await cookiesFromRefreshToken(login.refreshToken);
        const next = { ...login, cookie, csrf, cookieAt: Date.now() };
        await store.save(householdId, next);
        return next;
      } catch (error) {
        if (error instanceof AlexaError && error.problem === "reconnect") await store.markNeedsReconnect(householdId);
        throw error;
      }
    })();
    refreshing.set(householdId, work);
    work.finally(() => refreshing.delete(householdId)).catch(() => undefined);
    return work;
  };

  const request = async (method: "GET" | "POST", path: string, body?: unknown): Promise<unknown> => {
    assertAllowed(method, path, body);
    let login = await loadLogin();
    if (Date.now() - login.cookieAt > COOKIE_REFRESH_MS) login = await refresh(login);
    for (let attempt = 0; ; attempt++) {
      const response = await send(`${SITE()}${path}`, {
        method,
        headers: siteHeaders(login.cookie, login.csrf),
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      // Signed out (or a redirect to the sign-in page): fresh cookies once. If Amazon refuses the refresh
      // token, refresh() marks it for reconnecting; a refusal right after fresh cookies is treated as passing.
      if (response.status === 401 || response.status === 403 || (response.status >= 300 && response.status < 400)) {
        if (attempt === 0) {
          login = await refresh(login);
          continue;
        }
        throw new AlexaError("unavailable", "Alexa refused the request");
      }
      if (response.status === 429) throw new AlexaError("rate_limited", "Alexa rate limit");
      if (response.status >= 400) throw new AlexaError(response.status === 404 ? "unknown_echo" : "unavailable", `Alexa: HTTP ${response.status}`);
      return response.status === 204 ? null : json(response);
    }
  };

  const at = (echo: Echo) => `deviceSerialNumber=${encodeURIComponent(echo.serial)}&deviceType=${encodeURIComponent(echo.deviceType)}`;

  return {
    async echos(): Promise<Echo[]> {
      return parseEchos(await request("GET", "/api/devices-v2/device?cached=true"));
    },
    /** The Echo's volume (0–100), or null when it doesn't say. */
    async volume(echo: Echo): Promise<number | null> {
      const body = await request("GET", `/api/np/player?${at(echo)}`) as { playerInfo?: { volume?: { volume?: unknown } } } | null;
      const volume = body?.playerInfo?.volume?.volume;
      return typeof volume === "number" && volume >= 0 && volume <= 100 ? Math.round(volume) : null;
    },
    async command(echo: Echo, command: { type: "PlayCommand" | "PauseCommand" | "NextCommand" } | { type: "VolumeLevelCommand"; volumeLevel: number }): Promise<void> {
      const body = command.type === "VolumeLevelCommand"
        ? { contentFocusClientId: null, type: command.type, volumeLevel: Math.max(0, Math.min(100, Math.round(command.volumeLevel))) }
        : { contentFocusClientId: null, type: command.type };
      await request("POST", `/api/np/command?${at(echo)}`, body);
    },
    /** "Alexa, play <phrase> on Spotify" on this Echo (or Alexa speaker group). */
    async playOnSpotify(echo: Echo, phrase: string): Promise<void> {
      const searchPhrase = cleanPhrase(phrase);
      if (!searchPhrase) throw new AlexaError("not_found", "Nothing to search for");
      const payload = {
        deviceType: echo.deviceType,
        deviceSerialNumber: echo.serial,
        locale: "en-US",
        customerId: echo.customerId,
        musicProviderId: "SPOTIFY",
        searchPhrase,
      };
      const validated = await request("POST", "/api/behaviors/operation/validate", { type: MUSIC_OPERATION, operationPayload: JSON.stringify(payload) }) as { result?: unknown; operationPayload?: unknown } | null;
      if (validated?.result !== "VALID" || typeof validated.operationPayload !== "string") throw new AlexaError("not_found", "Alexa didn't accept that search");
      // Amazon may rewrite the payload (e.g. a sanitized phrase), but not where it plays or what it does.
      let checked: Record<string, unknown> | null = null;
      try {
        checked = JSON.parse(validated.operationPayload);
      } catch {
        checked = null;
      }
      if (!checked || checked.deviceSerialNumber !== echo.serial || checked.musicProviderId !== "SPOTIFY") throw new AlexaError("unavailable", "Alexa changed the request");
      const sequence = {
        "@type": "com.amazon.alexa.behaviors.model.Sequence",
        startNode: { "@type": "com.amazon.alexa.behaviors.model.OpaquePayloadOperationNode", type: MUSIC_OPERATION, operationPayload: validated.operationPayload },
      };
      await request("POST", "/api/behaviors/preview", { behaviorId: "PREVIEW", sequenceJson: JSON.stringify(sequence), status: "ENABLED" });
    },
  };
}

export type AlexaSession = ReturnType<typeof alexaSession>;
