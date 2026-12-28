// Sonos as the "where" for the household's music: which rooms play together,
// and each group's play/pause/skip/volume, through the official Sonos Control
// API (cloud, docs.sonos.com). Spotify keeps choosing *what* plays.
//
// The server holds the tokens. The wall screen calls /api/kiosk/sonos*, never
// Sonos directly, and never sees a token. Everything here fails into a
// SonosError with a plain-language `problem`, so a Sonos outage can never take
// the rest of the screen down.

// SONOS_LOGIN_URL / SONOS_API_URL let local tests point at a pretend Sonos;
// they are ignored in production. Read on every call (not at import) so a test
// can start its fake server first.
const DEFAULT_LOGIN_URL = "https://api.sonos.com/login/v3";
const DEFAULT_API_URL = "https://api.ws.sonos.com/control/api/v1";
const DEFAULT_APP_URL = "https://homehub-production-5db0.up.railway.app";
const REQUEST_TIMEOUT_MS = 8_000;
/** Refresh this long before Sonos says the access token expires (Sonos tokens last 24 hours). */
const EXPIRY_MARGIN_MS = 5 * 60_000;
const DEFAULT_RATE_PAUSE_MS = 30_000;
const MAX_RATE_PAUSE_MS = 10 * 60_000;

function devOverride(name: "SONOS_LOGIN_URL" | "SONOS_API_URL"): string | null {
  if (process.env.NODE_ENV === "production") return null;
  const value = process.env[name]?.trim();
  return value ? value.replace(/\/+$/, "") : null;
}
function loginUrl(): string { return devOverride("SONOS_LOGIN_URL") ?? DEFAULT_LOGIN_URL; }
function apiUrl(): string { return devOverride("SONOS_API_URL") ?? DEFAULT_API_URL; }

/** Sonos has exactly one scope: control playback and grouping. It can't change the account. */
export const SONOS_SCOPE = "playback-control-all";

export interface SonosAppConfig {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
}

/** The redirect URI the Sonos integration must list, exactly. Shown in Settings so it can be copied. */
export function sonosRedirectUri(env: NodeJS.ProcessEnv = process.env): string {
  const explicit = env.SONOS_REDIRECT_URI?.trim();
  if (explicit) return explicit;
  const appUrl = (env.HOMEHUB_APP_URL?.trim() || DEFAULT_APP_URL).replace(/\/+$/, "");
  return `${appUrl}/api/sonos/callback`;
}

/** Null until SONOS_CLIENT_ID and SONOS_CLIENT_SECRET are both set. */
export function sonosConfig(env: NodeJS.ProcessEnv = process.env): SonosAppConfig | null {
  const clientId = env.SONOS_CLIENT_ID?.trim();
  const clientSecret = env.SONOS_CLIENT_SECRET?.trim();
  if (!clientId || !clientSecret) return null;
  return { clientId, clientSecret, redirectUri: sonosRedirectUri(env) };
}

// ── errors ───────────────────────────────────────────────────────────────────

export type SonosProblem =
  | "not_connected" // nobody has connected Sonos yet
  | "reconnect" // Sonos stopped accepting our login; a parent reconnects in Settings
  | "no_household" // the Sonos account has no speakers set up
  | "unknown_room" // the screen named a room that isn't in this Sonos system (any more)
  | "group_changed" // someone regrouped the speakers meanwhile; the screen refreshes
  | "failed" // the speakers refused the command (nothing queued, fixed volume…)
  | "spotify_not_found" // Spotify can't see that room's speaker
  | "unknown_favorite" // the screen named a Sonos Favorite the household doesn't have (any more)
  | "spotify_problem" // Spotify itself said no (not connected, Premium…)
  | "rate_limited"
  | "unavailable";

export class SonosError extends Error {
  constructor(public readonly problem: SonosProblem, message: string, public readonly retryAfterMs?: number, /** HomeHub's own command limit, not Sonos's. */ public readonly ownLimit = false) {
    super(message);
    this.name = "SonosError";
  }
}

/** What the wall screen says for each problem. Plain words; read from across a kitchen. */
export function sonosProblemMessage(problem: SonosProblem): string {
  switch (problem) {
    case "not_connected": return "Sonos isn't connected yet. A parent can connect it in Settings → Music → Sonos speakers.";
    // No service name or menu path: anyone can read the wall screen (lib/connectionHealth.ts tells parents the detail).
    case "reconnect": return "Music needs a parent to reconnect it in HomeHub.";
    case "no_household": return "The connected Sonos account doesn't have any speakers set up.";
    case "unknown_room": return "That room isn't in the Sonos system anymore.";
    case "group_changed": return "The speakers were just regrouped. Try again.";
    case "failed": return "The speakers didn't do that. Pick some music first, then try again.";
    case "unknown_favorite": return "That isn't in the Sonos Favorites anymore.";
    case "spotify_not_found": return "Spotify can't see that speaker right now. Play something on it once from the Spotify app, then try again.";
    case "spotify_problem": return "Spotify couldn't start the music. Check the Music tab.";
    case "rate_limited": return "Sonos asked us to slow down. Try again in a moment.";
    case "unavailable": return "Sonos isn't available right now.";
  }
}

function retryAfterMs(header: string | null): number {
  const seconds = Number(header);
  if (!Number.isFinite(seconds) || seconds <= 0) return DEFAULT_RATE_PAUSE_MS;
  return Math.min(MAX_RATE_PAUSE_MS, Math.ceil(seconds) * 1000);
}

/**
 * Turns a failed Control API response into a SonosError. Sonos's error body is
 * `{ errorCode, reason? }`; a stale group id answers 404 ERROR_GROUP_CHANGED
 * (or a `groupStatus` body), and 499 is Sonos's "the speaker refused".
 */
export function classifySonosError(status: number, body: unknown, retryAfter: string | null = null): SonosError {
  const data = (body && typeof body === "object" ? body : {}) as { errorCode?: unknown; reason?: unknown; groupStatus?: unknown };
  const code = typeof data.errorCode === "string" ? data.errorCode : "";
  const message = code || (typeof data.groupStatus === "string" ? data.groupStatus : `Sonos said ${status}`);
  if (status === 429) return new SonosError("rate_limited", message, retryAfterMs(retryAfter));
  if (status === 401 || code === "ERROR_NOT_AUTHORIZED") return new SonosError("reconnect", message);
  if (status === 403 || code === "ERROR_NO_PERMISSION") return new SonosError("reconnect", message);
  if (code === "ERROR_GROUP_CHANGED" || typeof data.groupStatus === "string" || status === 410) return new SonosError("group_changed", message);
  if (status === 400 && code === "ERROR_INVALID_OBJECT_ID") return new SonosError("unknown_room", message);
  if (status === 499) return new SonosError("failed", message);
  return new SonosError("unavailable", message);
}

// ── sign-in (Authorization Code; Sonos doesn't document PKCE) ────────────────

export function buildSonosAuthorizeUrl(config: SonosAppConfig, state: string): string {
  const url = new URL(`${loginUrl()}/oauth`);
  url.search = new URLSearchParams({
    client_id: config.clientId,
    response_type: "code",
    state,
    scope: SONOS_SCOPE,
    redirect_uri: config.redirectUri,
  }).toString();
  return url.toString();
}

export interface SonosTokens {
  accessToken: string;
  /** Store whatever Sonos returns: if it ever rotates the refresh token, the old one stops working. */
  refreshToken: string | null;
  expiresAt: number;
}

/** Parses a token endpoint response. Throws on anything that isn't a usable access token. */
export function parseSonosTokenResponse(body: unknown, now = Date.now()): SonosTokens {
  const data = body as { access_token?: unknown; refresh_token?: unknown; expires_in?: unknown } | null;
  if (!data || typeof data.access_token !== "string" || !data.access_token) {
    throw new SonosError("unavailable", "Sonos's token response had no access token");
  }
  const expiresIn = typeof data.expires_in === "number" && data.expires_in > 0 ? data.expires_in : 3600;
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
    throw new SonosError("unavailable", "Couldn't reach Sonos");
  }
}

async function tokenRequest(config: SonosAppConfig, params: Record<string, string>): Promise<SonosTokens> {
  const response = await timedFetch(`${loginUrl()}/oauth/access`, {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded;charset=utf-8",
      Authorization: `Basic ${Buffer.from(`${config.clientId}:${config.clientSecret}`).toString("base64")}`,
    },
    body: new URLSearchParams(params).toString(),
  });
  const body = await response.json().catch(() => null) as { error?: unknown } | null;
  if (response.ok) return parseSonosTokenResponse(body);
  if (response.status === 429) throw new SonosError("rate_limited", "Sonos rate-limited a token request", retryAfterMs(response.headers.get("retry-after")));
  // invalid_grant: the refresh token was revoked, expired (a year) or already used, or the code expired.
  // Sonos doesn't document its error body, so any 400/401 on a refresh counts as "reconnect".
  if (body?.error === "invalid_grant" || response.status === 400 || response.status === 401) {
    throw new SonosError("reconnect", "Sonos no longer accepts this login");
  }
  throw new SonosError("unavailable", `Sonos's token endpoint said ${response.status}${typeof body?.error === "string" ? ` (${body.error})` : ""}`);
}

export function exchangeSonosCode(config: SonosAppConfig, code: string): Promise<SonosTokens> {
  return tokenRequest(config, { grant_type: "authorization_code", code, redirect_uri: config.redirectUri });
}

export function refreshSonosAccessToken(config: SonosAppConfig, refreshToken: string): Promise<SonosTokens> {
  return tokenRequest(config, { grant_type: "refresh_token", refresh_token: refreshToken });
}

async function apiRequest(config: SonosAppConfig, accessToken: string, method: string, path: string, body?: unknown): Promise<Response> {
  return timedFetch(`${apiUrl()}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${accessToken}`,
      // Required by Control API v1.
      "X-Sonos-Api-Key": config.clientId,
      ...(body === undefined ? {} : { "Content-Type": "application/json" }),
    },
    body: body === undefined ? (method === "GET" ? undefined : "{}") : JSON.stringify(body),
  });
}

/** The Sonos systems the account can see. Used once at connect time to pick the household. */
export async function fetchSonosHouseholds(config: SonosAppConfig, accessToken: string): Promise<string[]> {
  const response = await apiRequest(config, accessToken, "GET", "/households");
  const body = await response.json().catch(() => null) as { households?: unknown } | null;
  if (!response.ok) throw classifySonosError(response.status, body, response.headers.get("retry-after"));
  const list = Array.isArray(body?.households) ? body!.households : [];
  return list
    .map(item => (item as { id?: unknown } | null)?.id)
    .filter((id): id is string => typeof id === "string" && SONOS_ID.test(id));
}

// ── response shapes for the wall screen ───────────────────────────────────────

/** Sonos ids look like "RINCON_000E58A0123401400" (players) or "RINCON_…:3285" (groups); households "Sonos_abc.def". */
export const SONOS_ID = /^(?!\.+$)[A-Za-z0-9_:.\-]{1,64}$/;

export interface SonosRoom {
  /** Sonos player id. */
  id: string;
  name: string;
  groupId: string;
}

export type SonosPlayback = "playing" | "paused" | "idle";

export interface SonosGroup {
  id: string;
  name: string;
  coordinatorId: string;
  roomIds: string[];
  playback: SonosPlayback;
}

function text(value: unknown, max = 100): string {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

export function parsePlaybackState(value: unknown): SonosPlayback {
  if (value === "PLAYBACK_STATE_PLAYING" || value === "PLAYBACK_STATE_BUFFERING") return "playing";
  if (value === "PLAYBACK_STATE_PAUSED") return "paused";
  return "idle";
}

/** GET /households/{id}/groups → rooms (players) and the groups they're in. Drops anything malformed. */
export function parseSonosGroups(body: unknown): { rooms: SonosRoom[]; groups: SonosGroup[] } {
  const data = (body && typeof body === "object" ? body : {}) as { groups?: unknown; players?: unknown };
  const playerNames = new Map<string, string>();
  for (const raw of Array.isArray(data.players) ? data.players : []) {
    const player = raw as { id?: unknown; name?: unknown } | null;
    if (!player || typeof player.id !== "string" || !SONOS_ID.test(player.id)) continue;
    playerNames.set(player.id, text(player.name, 64) || "Speaker");
  }
  const groups: SonosGroup[] = [];
  const rooms: SonosRoom[] = [];
  const placed = new Set<string>();
  for (const raw of Array.isArray(data.groups) ? data.groups : []) {
    const group = raw as Record<string, unknown> | null;
    if (!group || typeof group.id !== "string" || !SONOS_ID.test(group.id)) continue;
    const roomIds = (Array.isArray(group.playerIds) ? group.playerIds : [])
      .filter((id): id is string => typeof id === "string" && playerNames.has(id) && !placed.has(id));
    if (roomIds.length === 0) continue;
    const coordinatorId = typeof group.coordinatorId === "string" && roomIds.includes(group.coordinatorId) ? group.coordinatorId : roomIds[0];
    // Coordinator first, then the rest by name, so the screen's order is stable.
    roomIds.sort((a, b) => (a === coordinatorId ? -1 : b === coordinatorId ? 1 : playerNames.get(a)!.localeCompare(playerNames.get(b)!)));
    for (const id of roomIds) {
      placed.add(id);
      rooms.push({ id, name: playerNames.get(id)!, groupId: group.id });
    }
    groups.push({
      id: group.id,
      name: text(group.name, 69) || playerNames.get(coordinatorId)!,
      coordinatorId,
      roomIds,
      playback: parsePlaybackState(group.playbackState),
    });
  }
  rooms.sort((a, b) => a.name.localeCompare(b.name));
  return { rooms, groups };
}

export interface SonosNowPlaying {
  title: string;
  subtitle: string;
  imageUrl: string | null;
  /** e.g. "Spotify", from the music service Sonos reports. */
  source: string | null;
  /** How far into the track, and how long it is, when known (for the progress line). */
  progressMs?: number | null;
  durationMs?: number | null;
}

/** Shuffle and repeat for what a group (or Spotify) plays. Playback state, never the account. */
export interface PlayModes {
  shuffle: boolean;
  repeat: "off" | "all" | "one";
}

/** A duration in ms from Sonos or the relay: whole, 0 to a day, else null. */
export function cleanMs(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 86_400_000 ? Math.round(value) : null;
}

/** GET /groups/{id}/playback → play modes and how far into the track. */
export function parseSonosPlayback(body: unknown): { playModes: PlayModes | null; positionMs: number | null } {
  const data = (body && typeof body === "object" ? body : {}) as { playModes?: unknown; positionMillis?: unknown };
  const modes = (data.playModes && typeof data.playModes === "object" ? data.playModes : null) as Record<string, unknown> | null;
  return {
    playModes: modes
      ? { shuffle: modes.shuffle === true, repeat: modes.repeatOne === true ? "one" : modes.repeat === true ? "all" : "off" }
      : null,
    positionMs: cleanMs(data.positionMillis),
  };
}

function httpsUrl(value: unknown): string | null {
  // Sonos often points at the speaker on the home network (http://192.168…); the screen can't use those.
  return typeof value === "string" && value.startsWith("https://") && value.length <= 1024 ? value : null;
}

/**
 * Something saved in the household's Sonos app that a room can play without
 * Spotify Connect: a Sonos Favorite (often a Spotify playlist, album or
 * station saved there) or a Sonos playlist.
 */
export interface SonosFavorite {
  id: string;
  name: string;
  kind: "favorite" | "playlist";
  /** The music service, e.g. "Spotify", when Sonos says. */
  source: string | null;
  imageUrl: string | null;
}

/** Sonos ids for favorites and playlists: at most 36 characters. */
export const SONOS_FAVORITE_ID = /^[A-Za-z0-9_:.\-]{1,36}$/;
const MAX_FAVORITES = 70;
const MAX_SONOS_PLAYLISTS = 100;

/** GET /households/{id}/favorites: `{ version, items: [{ id, name, description, service: { name } }] }`. */
export function parseSonosFavorites(body: unknown): SonosFavorite[] {
  const items = (body as { items?: unknown } | null)?.items;
  if (!Array.isArray(items)) return [];
  return items.slice(0, MAX_FAVORITES).flatMap((raw): SonosFavorite[] => {
    const item = raw as Record<string, unknown> | null;
    if (!item || typeof item.id !== "string" || !SONOS_FAVORITE_ID.test(item.id)) return [];
    const name = text(item.name);
    if (!name) return [];
    const service = item.service as Record<string, unknown> | null | undefined;
    // Sonos may leave out `service`; a description like "Spotify Playlist" still says where it's from.
    const source = text(service?.name, 31) || (/\bspotify\b/i.test(text(item.description, 80)) ? "Spotify" : "");
    return [{ id: item.id, name, kind: "favorite", source: source || null, imageUrl: firstImage(item.images) ?? httpsUrl(item.imageUrl) }];
  });
}

/** GET /households/{id}/playlists: `{ version, playlists: [{ id, name, type, trackCount }] }`. */
export function parseSonosPlaylists(body: unknown): SonosFavorite[] {
  const items = (body as { playlists?: unknown } | null)?.playlists;
  if (!Array.isArray(items)) return [];
  return items.slice(0, MAX_SONOS_PLAYLISTS).flatMap((raw): SonosFavorite[] => {
    const item = raw as Record<string, unknown> | null;
    if (!item || typeof item.id !== "string" || !SONOS_FAVORITE_ID.test(item.id)) return [];
    const name = text(item.name);
    return name ? [{ id: item.id, name, kind: "playlist", source: "Sonos", imageUrl: null }] : [];
  });
}

function firstImage(images: unknown): string | null {
  if (!Array.isArray(images)) return null;
  for (const image of images) {
    const url = httpsUrl((image as { url?: unknown } | null)?.url);
    if (url) return url;
  }
  return null;
}

/** GET /groups/{id}/playbackMetadata → what the screen shows for a group. */
export function parseSonosMetadata(body: unknown): SonosNowPlaying | null {
  const data = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
  const container = (data.container ?? {}) as Record<string, unknown>;
  const track = ((data.currentItem as Record<string, unknown> | undefined)?.track ?? {}) as Record<string, unknown>;
  const show = (data.currentShow ?? {}) as Record<string, unknown>;
  const title = text(track.name) || text(show.name) || text(container.name);
  if (!title) return null;
  const artist = text((track.artist as { name?: unknown } | undefined)?.name);
  const album = text((track.album as { name?: unknown } | undefined)?.name);
  const service = text((track.service as { name?: unknown } | undefined)?.name, 40)
    || text((container.service as { name?: unknown } | undefined)?.name, 40);
  return {
    title,
    subtitle: artist || album || (text(track.name) ? text(container.name) : ""),
    imageUrl: httpsUrl(track.imageUrl) ?? firstImage(track.images) ?? httpsUrl(container.imageUrl) ?? firstImage(container.images),
    source: service || null,
    ...(cleanMs(track.durationMillis) !== null ? { durationMs: cleanMs(track.durationMillis) } : {}),
  };
}

/** GET /groups/{id}/groupVolume → 0–100, or null if the group's volume is fixed. */
export function parseSonosVolume(body: unknown): number | null {
  const data = (body && typeof body === "object" ? body : {}) as { volume?: unknown; fixed?: unknown };
  if (data.fixed === true || typeof data.volume !== "number" || !Number.isFinite(data.volume)) return null;
  return Math.max(0, Math.min(100, Math.round(data.volume)));
}

// ── a household's session: tokens, retries, rate limits ─────────────────────

/** Where the refresh token lives (the database in the app; a fake in tests). */
export interface SonosTokenStore {
  load(householdId: number): Promise<{ refreshToken: string; sonosHouseholdId: string; needsReconnect: boolean } | null>;
  /** Called when Sonos hands back a different refresh token. */
  saveRefreshToken(householdId: number, refreshToken: string): Promise<void>;
  markNeedsReconnect(householdId: number): Promise<void>;
  /** Keeps another of the account's Sonos systems, when the stored one shows no rooms (lib/sonosHouseholdPick.ts). */
  saveSonosHouseholdId?(householdId: number, sonosHouseholdId: string, replacing: string): Promise<void>;
}

const accessTokens = new Map<number, { token: string; expiresAt: number }>();
const refreshing = new Map<number, Promise<string>>();
const pausedUntil = new Map<number, number>();
/** Requests sent to the Control API this UTC day, per household (Sonos seems to count by the day). In memory: a deploy starts it again. */
const sentToday = new Map<number, { day: string; count: number }>();
export function sonosRequestsToday(householdId: number, now = Date.now()): number {
  const sent = sentToday.get(householdId);
  return sent && sent.day === new Date(now).toISOString().slice(0, 10) ? sent.count : 0;
}
function countRequest(householdId: number): void {
  const now = Date.now();
  sentToday.set(householdId, { day: new Date(now).toISOString().slice(0, 10), count: sonosRequestsToday(householdId, now) + 1 });
}
/** Bumped by forgetSonosSession, so a refresh that was already running can't write over a new connection. */
const generations = new Map<number, number>();
/** How long to stop calling Sonos after it refuses even a freshly refreshed token. */
const REFUSED_PAUSE_MS = 5 * 60_000;

/** Drops everything cached for a household, e.g. after it connects a different account or disconnects. */
export function forgetSonosSession(householdId: number): void {
  accessTokens.delete(householdId);
  refreshing.delete(householdId);
  pausedUntil.delete(householdId);
  generations.set(householdId, (generations.get(householdId) ?? 0) + 1);
}

async function accessTokenFor(householdId: number, config: SonosAppConfig, store: SonosTokenStore): Promise<string> {
  const cached = accessTokens.get(householdId);
  if (cached && cached.expiresAt - EXPIRY_MARGIN_MS > Date.now()) return cached.token;
  // One refresh at a time per household: if Sonos rotates the refresh token,
  // two refreshes racing with the same old one would sign us out.
  const pending = refreshing.get(householdId);
  if (pending) return pending;
  const generation = generations.get(householdId) ?? 0;
  const current = () => (generations.get(householdId) ?? 0) === generation;
  const work = (async () => {
    const stored = await store.load(householdId);
    if (!stored) throw new SonosError("not_connected", "Sonos isn't connected");
    if (stored.needsReconnect) throw new SonosError("reconnect", "Sonos needs reconnecting");
    try {
      const tokens = await refreshSonosAccessToken(config, stored.refreshToken);
      // A parent reconnected (or disconnected) while this was running: leave the new connection alone.
      if (!current()) throw new SonosError("unavailable", "The Sonos connection changed; try again");
      if (tokens.refreshToken && tokens.refreshToken !== stored.refreshToken) {
        await store.saveRefreshToken(householdId, tokens.refreshToken);
      }
      accessTokens.set(householdId, { token: tokens.accessToken, expiresAt: tokens.expiresAt });
      return tokens.accessToken;
    } catch (error) {
      if (error instanceof SonosError && error.problem === "reconnect" && current()) await store.markNeedsReconnect(householdId);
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

export interface SonosSession {
  /** The Sonos household this connection controls. */
  sonosHouseholdId(): Promise<string>;
  /** Calls the Control API. Resolves to the parsed JSON body (or null for an empty one). */
  request(method: "GET" | "POST", path: string, body?: unknown): Promise<unknown>;
}

export function sonosSession(householdId: number, config: SonosAppConfig, store: SonosTokenStore): SonosSession {
  return {
    async sonosHouseholdId() {
      const stored = await store.load(householdId);
      if (!stored) throw new SonosError("not_connected", "Sonos isn't connected");
      return stored.sonosHouseholdId;
    },
    async request(method, path, body) {
      const pause = pausedUntil.get(householdId) ?? 0;
      if (pause > Date.now()) throw new SonosError("rate_limited", "Waiting out Sonos's rate limit", pause - Date.now());
      try {
        const token = await accessTokenFor(householdId, config, store);
        countRequest(householdId);
        let response = await apiRequest(config, token, method, path, body);
        if (response.status === 401) {
          // The access token expired early or was revoked: get a fresh one and try once more.
          accessTokens.delete(householdId);
          countRequest(householdId);
          response = await apiRequest(config, await accessTokenFor(householdId, config, store), method, path, body);
          if (response.status === 401 || response.status === 403) {
            // Refused even with a brand-new token: access was revoked. Stop refreshing on every poll.
            accessTokens.delete(householdId);
            pausedUntil.set(householdId, Date.now() + REFUSED_PAUSE_MS);
            if (response.status === 401) await store.markNeedsReconnect(householdId);
            throw new SonosError("reconnect", "Sonos refused a fresh token");
          }
        }
        const raw = await response.text();
        let parsed: unknown = null;
        if (raw) {
          try { parsed = JSON.parse(raw); } catch { parsed = null; }
        }
        if (response.ok) return parsed;
        throw classifySonosError(response.status, parsed, response.headers.get("retry-after"));
      } catch (error) {
        if (error instanceof SonosError && error.problem === "rate_limited" && error.retryAfterMs !== undefined) {
          pausedUntil.set(householdId, Date.now() + (error.retryAfterMs ?? DEFAULT_RATE_PAUSE_MS));
        }
        if (error instanceof SonosError) throw error;
        // A fixed message: a database error's text can hold the (encrypted) token, and this gets logged.
        throw new SonosError("unavailable", "Sonos request failed");
      }
    },
  };
}
