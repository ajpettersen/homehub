// Honeywell Home thermostats through Resideo's official consumer API
// (developer.honeywellhome.com): OAuth 2 Authorization Code, then
// GET /v2/locations for every thermostat the account can see, and (from the
// signed-in app only) POST /v2/devices/thermostats/{id} to change a setpoint.
//
// The server holds the tokens; browsers only ever get the shaped readings.
// Resideo asks apps to poll no more than every five minutes, so readings are
// cached (see lib/thermostats.ts). Everything here fails into a
// HoneywellError with a short `problem` code, so an outage can never take the
// rest of the app down and nothing provider-written ends up in a log.

// HONEYWELL_API_URL lets local tests point at a pretend Resideo; it is ignored in production.
function apiBase(env: NodeJS.ProcessEnv = process.env): string {
  const override = env.NODE_ENV !== "production" ? env.HONEYWELL_API_URL?.trim() : "";
  return (override || "https://api.honeywellhome.com").replace(/\/+$/, "");
}

const DEFAULT_APP_URL = "https://homehub-production-5db0.up.railway.app";
const REQUEST_TIMEOUT_MS = 10_000;
/** Refresh this long before Resideo says the access token expires. */
const EXPIRY_MARGIN_MS = 60_000;
/** Resideo's access tokens last about 30 minutes; assume that if it doesn't say. */
const DEFAULT_TOKEN_SECONDS = 1_799;

export interface HoneywellAppConfig {
  /** Resideo's "Consumer Key". Also sent as `apikey` on every API call. */
  consumerKey: string;
  consumerSecret: string;
  redirectUri: string;
}

/** The callback URL the Resideo app must have on file, exactly. Shown in Settings so it can be copied. */
export function honeywellRedirectUri(env: NodeJS.ProcessEnv = process.env): string {
  const explicit = env.HONEYWELL_REDIRECT_URI?.trim();
  if (explicit) return explicit;
  const appUrl = (env.HOMEHUB_APP_URL?.trim() || DEFAULT_APP_URL).replace(/\/+$/, "");
  return `${appUrl}/api/honeywell/callback`;
}

/** Null until HONEYWELL_CONSUMER_KEY and HONEYWELL_CONSUMER_SECRET are both set. */
export function honeywellConfig(env: NodeJS.ProcessEnv = process.env): HoneywellAppConfig | null {
  const consumerKey = env.HONEYWELL_CONSUMER_KEY?.trim();
  const consumerSecret = env.HONEYWELL_CONSUMER_SECRET?.trim();
  if (!consumerKey || !consumerSecret) return null;
  return { consumerKey, consumerSecret, redirectUri: honeywellRedirectUri(env) };
}

// ── errors ───────────────────────────────────────────────────────────────────

export type HoneywellProblem =
  | "not_connected" // nobody has connected Honeywell yet
  | "reconnect" // Resideo stopped accepting our login; a parent reconnects in Settings
  | "rate_limited"
  | "refused" // the thermostat turned a change down (out of its range, or a mode it doesn't allow)
  | "unavailable";

export class HoneywellError extends Error {
  constructor(public readonly problem: HoneywellProblem, message: string) {
    super(message);
    this.name = "HoneywellError";
  }
}

export function honeywellProblemMessage(problem: HoneywellProblem): string {
  switch (problem) {
    case "not_connected": return "Honeywell isn't connected yet. A parent can connect it in Settings → Connections → Thermostats.";
    case "reconnect": return "Honeywell needs to be connected again. A parent can do that in Settings → Connections → Thermostats.";
    case "rate_limited": return "Honeywell asked us to slow down. The thermostat will update in a few minutes.";
    case "refused": return "The Honeywell thermostat didn't accept that change.";
    case "unavailable": return "The Honeywell thermostat isn't available right now.";
  }
}

// ── sign-in (Authorization Code) ─────────────────────────────────────────────

export function buildHoneywellAuthorizeUrl(config: HoneywellAppConfig, state: string, env: NodeJS.ProcessEnv = process.env): string {
  const url = new URL(`${apiBase(env)}/oauth2/authorize`);
  url.search = new URLSearchParams({
    response_type: "code",
    client_id: config.consumerKey,
    redirect_uri: config.redirectUri,
    state,
    // Lets the parent pick the Resideo (Honeywell Home) account rather than First Alert.
    appSelect: "1",
  }).toString();
  return url.toString();
}

export interface HoneywellTokens {
  accessToken: string;
  /** Resideo may hand back a new refresh token; when it does, save it. */
  refreshToken: string | null;
  expiresAt: number;
}

/** Parses a token response. Resideo sends `expires_in` as a string ("1799"). */
export function parseHoneywellTokens(body: unknown, now = Date.now()): HoneywellTokens {
  const data = body as { access_token?: unknown; refresh_token?: unknown; expires_in?: unknown } | null;
  if (!data || typeof data.access_token !== "string" || !data.access_token) {
    throw new HoneywellError("unavailable", "token response had no access token");
  }
  const seconds = Number(data.expires_in);
  const expiresIn = Number.isFinite(seconds) && seconds > 0 ? seconds : DEFAULT_TOKEN_SECONDS;
  return {
    accessToken: data.access_token,
    refreshToken: typeof data.refresh_token === "string" && data.refresh_token ? data.refresh_token : null,
    expiresAt: now + expiresIn * 1000,
  };
}

async function timedFetch(url: string, init: RequestInit): Promise<Response> {
  try {
    return await fetch(url, { ...init, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
  } catch {
    throw new HoneywellError("unavailable", "couldn't reach Resideo");
  }
}

async function tokenRequest(config: HoneywellAppConfig, params: Record<string, string>, refreshing: boolean): Promise<HoneywellTokens> {
  const response = await timedFetch(`${apiBase()}/oauth2/token`, {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      Accept: "application/json",
      Authorization: `Basic ${Buffer.from(`${config.consumerKey}:${config.consumerSecret}`).toString("base64")}`,
    },
    body: new URLSearchParams({ ...params, client_id: config.consumerKey }).toString(),
  });
  const body = await response.json().catch(() => null);
  if (response.ok) return parseHoneywellTokens(body);
  if (response.status === 429) throw new HoneywellError("rate_limited", "token request rate-limited");
  // A refresh token that is revoked, expired or already used comes back as 400/401.
  // (A failed code exchange is just a failed connect, not a stored login gone bad.)
  if (refreshing && (response.status === 400 || response.status === 401)) {
    throw new HoneywellError("reconnect", `token refresh refused (${response.status})`);
  }
  throw new HoneywellError("unavailable", `token endpoint said ${response.status}`);
}

export function exchangeHoneywellCode(config: HoneywellAppConfig, code: string): Promise<HoneywellTokens> {
  return tokenRequest(config, { grant_type: "authorization_code", code, redirect_uri: config.redirectUri }, false);
}

export function refreshHoneywellToken(config: HoneywellAppConfig, refreshToken: string): Promise<HoneywellTokens> {
  return tokenRequest(config, { grant_type: "refresh_token", refresh_token: refreshToken }, true);
}

// ── readings ─────────────────────────────────────────────────────────────────

export type ThermostatMode = "heat" | "cool" | "auto" | "off" | "other";
export type ThermostatHold = "schedule" | "temporary" | "permanent";

/**
 * One thermostat, shaped for HomeHub. Deliberately leaves out device ids
 * (Resideo's contain the MAC address), serial numbers and location ids.
 */
export interface ThermostatReading {
  provider: "honeywell" | "ecobee";
  /** The place the provider files it under, e.g. "Cabin". */
  place: string;
  name: string;
  unit: "F" | "C";
  temperature: number | null;
  humidity: number | null;
  outdoorTemperature: number | null;
  mode: ThermostatMode;
  heatSetpoint: number | null;
  coolSetpoint: number | null;
  hold: ThermostatHold | null;
  online: boolean;
  /** What the equipment is doing right now, when the provider says. */
  running?: "heating" | "cooling" | "idle" | null;
  /** Opaque handle for changing it (an HMAC, never the provider's device id). Added by lib/thermostats.ts. */
  key?: string;
  /** True when a parent can change the temperature from HomeHub. Added by lib/thermostats.ts. */
  canChange?: boolean;
  /** The lowest and highest temperatures HomeHub will set, in `unit`. Added by lib/thermostats.ts. */
  limits?: { heat: [number, number] | null; cool: [number, number] | null; gap: number } | null;
}

function finite(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function cleanText(value: unknown, max = 60): string {
  return typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, max) : "";
}

function parseMode(value: unknown): ThermostatMode {
  switch (typeof value === "string" ? value.toLowerCase() : "") {
    case "heat": case "emergencyheat": return "heat";
    case "cool": return "cool";
    case "auto": return "auto";
    case "off": return "off";
    default: return "other";
  }
}

function parseOperation(value: unknown): "heating" | "cooling" | "idle" | null {
  const mode = (value as { mode?: unknown } | null)?.mode;
  if (typeof mode !== "string") return null;
  return mode === "Heat" ? "heating" : mode === "Cool" ? "cooling" : "idle";
}

function parseHold(value: unknown): ThermostatHold | null {
  switch (value) {
    case "NoHold": return "schedule";
    case "TemporaryHold": case "HoldUntil": return "temporary";
    case "PermanentHold": case "VacationHold": return "permanent";
    default: return null;
  }
}

/**
 * What the server needs to change one Honeywell thermostat. Stays on the
 * server: the device id contains the thermostat's MAC address.
 */
export interface HoneywellTarget {
  deviceId: string;
  locationId: string;
  /** The device's own limits, in its unit. */
  heatRange: [number, number] | null;
  coolRange: [number, number] | null;
  /** Resideo's changeableValues as they were, minus anything we don't send back. */
  values: Record<string, unknown>;
}

/** Only these changeableValues are sent back with a change (Resideo wants the whole set, not just the new setpoint). */
const WRITABLE_VALUES = ["mode", "heatSetpoint", "coolSetpoint", "autoChangeoverActive", "thermostatSetpointStatus", "nextPeriodTime", "heatCoolMode"];

function range(low: unknown, high: unknown): [number, number] | null {
  const a = finite(low);
  const b = finite(high);
  return a !== null && b !== null && a < b ? [a, b] : null;
}

/** GET /v2/locations → every thermostat, in the order Resideo lists them. Other devices (leak sensors, valves, cameras) are skipped. */
export function parseHoneywellLocations(body: unknown): ThermostatReading[] {
  return parseHoneywellDevices(body).map(device => device.reading);
}

/** Like parseHoneywellLocations, with the server-only details needed to change each one. */
export function parseHoneywellDevices(body: unknown): { reading: ThermostatReading; target: HoneywellTarget | null }[] {
  if (!Array.isArray(body)) return [];
  const readings: { reading: ThermostatReading; target: HoneywellTarget | null }[] = [];
  for (const rawLocation of body) {
    const location = rawLocation as { name?: unknown; devices?: unknown; locationID?: unknown } | null;
    if (!location || !Array.isArray(location.devices)) continue;
    const place = cleanText(location.name) || "Honeywell";
    for (const rawDevice of location.devices) {
      const device = rawDevice as Record<string, unknown> | null;
      if (!device || device.deviceClass !== "Thermostat") continue;
      const values = (device.changeableValues ?? {}) as Record<string, unknown>;
      const humidity = finite(device.indoorHumidity);
      const deviceId = typeof device.deviceID === "string" ? device.deviceID : "";
      const locationId = typeof location.locationID === "number" || typeof location.locationID === "string" ? String(location.locationID) : "";
      const target: HoneywellTarget | null = deviceId && locationId ? {
        deviceId,
        locationId,
        heatRange: range(device.minHeatSetpoint, device.maxHeatSetpoint),
        coolRange: range(device.minCoolSetpoint, device.maxCoolSetpoint),
        values: Object.fromEntries(WRITABLE_VALUES.filter(name => name in values).map(name => [name, values[name]])),
      } : null;
      const reading: ThermostatReading = {
        provider: "honeywell",
        place,
        name: cleanText(device.userDefinedDeviceName) || cleanText(device.name) || "Thermostat",
        unit: device.units === "Celsius" ? "C" : "F",
        temperature: finite(device.indoorTemperature),
        humidity: humidity === null ? null : Math.max(0, Math.min(100, Math.round(humidity))),
        outdoorTemperature: finite(device.outdoorTemperature),
        mode: parseMode(values.mode),
        heatSetpoint: finite(values.heatSetpoint),
        coolSetpoint: finite(values.coolSetpoint),
        hold: parseHold(values.thermostatSetpointStatus),
        online: device.isAlive !== false,
        running: parseOperation(device.operationStatus),
      };
      readings.push({ reading, target });
    }
  }
  return readings;
}

// ── the session: one cached access token per household ───────────────────────

export interface HoneywellTokenStore {
  /** `version` identifies the stored login (its updated_at); writes back pass it so they never touch a newer connection. */
  load(householdId: number): Promise<{ refreshToken: string; needsReconnect: boolean; version?: unknown } | null>;
  /** Called when Resideo rotates the refresh token. */
  saveRefreshToken(householdId: number, refreshToken: string, version?: unknown): Promise<void>;
  markNeedsReconnect(householdId: number, version?: unknown): Promise<void>;
}

const accessTokens = new Map<number, { token: string; expiresAt: number }>();
const refreshing = new Map<number, Promise<string>>();
/** Bumped on connect/disconnect, so a refresh already under way can't put the old login's token back. */
const generations = new Map<number, number>();

export function forgetHoneywellSession(householdId: number): void {
  accessTokens.delete(householdId);
  refreshing.delete(householdId);
  generations.set(householdId, (generations.get(householdId) ?? 0) + 1);
}

async function accessTokenFor(householdId: number, config: HoneywellAppConfig, store: HoneywellTokenStore): Promise<string> {
  const cached = accessTokens.get(householdId);
  if (cached && cached.expiresAt - EXPIRY_MARGIN_MS > Date.now()) return cached.token;
  // One refresh at a time per household, so a rotated refresh token is never used twice.
  const pending = refreshing.get(householdId);
  if (pending) return pending;
  const generation = generations.get(householdId) ?? 0;
  const current = () => (generations.get(householdId) ?? 0) === generation;
  const work = (async () => {
    const stored = await store.load(householdId);
    if (!stored) throw new HoneywellError("not_connected", "not connected");
    if (stored.needsReconnect) throw new HoneywellError("reconnect", "needs reconnecting");
    try {
      const tokens = await refreshHoneywellToken(config, stored.refreshToken);
      if (tokens.refreshToken && tokens.refreshToken !== stored.refreshToken) {
        await store.saveRefreshToken(householdId, tokens.refreshToken, stored.version);
      }
      if (current()) accessTokens.set(householdId, { token: tokens.accessToken, expiresAt: tokens.expiresAt });
      return tokens.accessToken;
    } catch (error) {
      // Stop using a refused login until a parent reconnects, so we never loop against Resideo.
      if (error instanceof HoneywellError && error.problem === "reconnect") await store.markNeedsReconnect(householdId, stored.version);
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

/** One signed request to Resideo, retried once with a fresh token if the access token was refused. */
async function authorizedFetch(householdId: number, config: HoneywellAppConfig, store: HoneywellTokenStore, url: string, init: RequestInit = {}): Promise<Response> {
  const send = async (token: string) => timedFetch(url, { ...init, headers: { ...init.headers as Record<string, string>, Authorization: `Bearer ${token}`, Accept: "application/json" } });
  let response = await send(await accessTokenFor(householdId, config, store));
  if (response.status === 401) {
    // The access token expired early or was revoked: get a fresh one and try once more.
    await response.body?.cancel().catch(() => undefined);
    accessTokens.delete(householdId);
    response = await send(await accessTokenFor(householdId, config, store));
  }
  return response;
}

/** Every thermostat on the connected account. One API call (plus a token refresh about every half hour). */
export async function fetchHoneywellThermostats(householdId: number, config: HoneywellAppConfig, store: HoneywellTokenStore): Promise<ThermostatReading[]> {
  return (await fetchHoneywellDevices(householdId, config, store)).map(device => device.reading);
}

export async function fetchHoneywellDevices(householdId: number, config: HoneywellAppConfig, store: HoneywellTokenStore) {
  const url = `${apiBase()}/v2/locations?${new URLSearchParams({ apikey: config.consumerKey })}`;
  const response = await authorizedFetch(householdId, config, store, url);
  if (response.status === 429) throw new HoneywellError("rate_limited", "locations rate-limited");
  if (!response.ok) throw new HoneywellError("unavailable", `locations said ${response.status}`);
  const body = await response.json().catch(() => {
    throw new HoneywellError("unavailable", "locations answer wasn't JSON");
  });
  return parseHoneywellDevices(body);
}

// ── changing the temperature (signed-in app only; checked in lib/thermostatControl.ts first) ──

/**
 * Sets new heat/cool setpoints as a temporary hold (until the thermostat's
 * next scheduled period), or `resume` returns it to its schedule. The values
 * have already been checked against HomeHub's limits; this only sends them.
 * Mode is never changed.
 */
export async function setHoneywellSetpoints(
  householdId: number,
  config: HoneywellAppConfig,
  store: HoneywellTokenStore,
  target: HoneywellTarget,
  change: { heat: number | null; cool: number | null } | { resume: true },
): Promise<void> {
  const body: Record<string, unknown> = { ...target.values };
  if ("resume" in change) {
    body.thermostatSetpointStatus = "NoHold";
    delete body.nextPeriodTime;
  } else {
    if (change.heat !== null) body.heatSetpoint = change.heat;
    if (change.cool !== null) body.coolSetpoint = change.cool;
    // A change made at the thermostat holds until the next period; do the same.
    if (body.thermostatSetpointStatus === "NoHold" || body.thermostatSetpointStatus === undefined) body.thermostatSetpointStatus = "TemporaryHold";
  }
  const url = `${apiBase()}/v2/devices/thermostats/${encodeURIComponent(target.deviceId)}?${new URLSearchParams({ apikey: config.consumerKey, locationId: target.locationId })}`;
  const response = await authorizedFetch(householdId, config, store, url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  await response.body?.cancel().catch(() => undefined);
  if (response.ok) return;
  if (response.status === 429) throw new HoneywellError("rate_limited", "change rate-limited");
  if (response.status === 400) throw new HoneywellError("refused", "change refused");
  throw new HoneywellError("unavailable", `change said ${response.status}`);
}
