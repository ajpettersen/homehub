// Spotify as a remote for the household's speakers (Spotify Connect). The
// music plays on speakers and phones that already run Spotify; HomeHub only
// shows what's playing and sends play/pause/skip/volume/"play on" commands.
//
// The server holds the tokens. The wall screen calls /api/kiosk/music*, never
// Spotify directly, and never sees a token. Everything here fails into a
// SpotifyError with a plain-language `problem` so a Spotify outage can never
// take the rest of the screen down.

import { createHash, randomBytes } from "node:crypto";
import {
  countSpotifyRequest,
  isAccountLimit,
  noteSpotifyAnswered,
  noteSpotifyLimited,
  parseRetryAfter,
  spotifyRequestKind,
  spotifyWaitMs,
  type SpotifyLane,
} from "./spotifyLimit";

// SPOTIFY_ACCOUNTS_URL / SPOTIFY_API_URL let local tests point at a pretend
// Spotify; they are ignored in production.
const DEV = process.env.NODE_ENV !== "production";
const ACCOUNTS_URL = (DEV && process.env.SPOTIFY_ACCOUNTS_URL) || "https://accounts.spotify.com";
const API_URL = (DEV && process.env.SPOTIFY_API_URL) || "https://api.spotify.com/v1";
const DEFAULT_APP_URL = "https://homehub-production-5db0.up.railway.app";
const REQUEST_TIMEOUT_MS = 8_000;
/** Refresh this long before Spotify says the access token expires. */
const EXPIRY_MARGIN_MS = 60_000;

/** What the wall screen's remote needs: see and control playback, list the household's playlists. */
export const REMOTE_SCOPES = [
  "user-read-playback-state",
  "user-modify-playback-state",
  "user-read-currently-playing",
  "playlist-read-private",
];

/**
 * What the Web Playback SDK ("Play on this computer" in the signed-in app)
 * needs on top. All read-only or playback-only; nothing changes the account.
 */
export const PLAYER_SCOPES = ["streaming", "user-read-email", "user-read-private"];

/** Everything a new connection asks for. */
export const SPOTIFY_SCOPES = [...REMOTE_SCOPES, ...PLAYER_SCOPES];

/**
 * Which of `required` the connection wasn't granted. `granted` is Spotify's
 * space-separated `scope` from the token response, saved at connect time.
 * Connections made before the player existed lack PLAYER_SCOPES and need
 * reconnecting once; the remote keeps working meanwhile.
 */
export function missingScopes(granted: string | null | undefined, required: readonly string[] = PLAYER_SCOPES): string[] {
  const have = new Set((granted ?? "").split(/\s+/).filter(Boolean));
  return required.filter(scope => !have.has(scope));
}

export interface SpotifyAppConfig {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
}

/** The redirect URI Spotify must have on file, exactly. Shown in Settings so it can be copied. */
export function spotifyRedirectUri(env: NodeJS.ProcessEnv = process.env): string {
  const explicit = env.SPOTIFY_REDIRECT_URI?.trim();
  if (explicit) return explicit;
  const appUrl = (env.HOMEHUB_APP_URL?.trim() || DEFAULT_APP_URL).replace(/\/+$/, "");
  return `${appUrl}/api/spotify/callback`;
}

/** Null until SPOTIFY_CLIENT_ID and SPOTIFY_CLIENT_SECRET are both set. */
export function spotifyConfig(env: NodeJS.ProcessEnv = process.env): SpotifyAppConfig | null {
  const clientId = env.SPOTIFY_CLIENT_ID?.trim();
  const clientSecret = env.SPOTIFY_CLIENT_SECRET?.trim();
  if (!clientId || !clientSecret) return null;
  return { clientId, clientSecret, redirectUri: spotifyRedirectUri(env) };
}

// ── errors ───────────────────────────────────────────────────────────────────

export type SpotifyProblem =
  | "not_connected" // nobody has connected Spotify yet
  | "reconnect" // Spotify stopped accepting our login; a parent reconnects in Settings
  | "premium" // playback control needs Spotify Premium
  | "no_device" // nothing is playing anywhere, so there's nothing to pause/skip
  | "speaker_asleep" // the speaker asked for didn't answer Spotify, even after being made the active one
  | "restricted" // the speaker refused this command (e.g. skipping during an ad)
  | "unknown_playlist" // the screen asked for a playlist that isn't one of the household's
  | "explicit" // explicit music is off, and what was picked is (all) marked explicit
  | "cant_filter" // explicit music is off, and Spotify won't show us what's inside a playlist to check it
  | "not_found" // the song, album, artist or playlist isn't on Spotify (anymore)
  | "rate_limited"
  | "unavailable";

export class SpotifyError extends Error {
  constructor(public readonly problem: SpotifyProblem, message: string, public readonly retryAfterMs?: number) {
    super(message);
    this.name = "SpotifyError";
  }
}

/** What the wall screen says for each problem. Plain words; read from across a kitchen. */
export function problemMessage(problem: SpotifyProblem): string {
  switch (problem) {
    case "not_connected": return "Spotify isn't connected yet. A parent can connect it in Settings → Music → Spotify.";
    // No service name or menu path: anyone can read the wall screen (lib/connectionHealth.ts tells parents the detail).
    case "reconnect": return "Music needs a parent to reconnect it in HomeHub.";
    case "premium": return "Playing music from here needs Spotify Premium, and the connected Spotify account doesn't have it.";
    case "no_device": return "Nothing is playing right now. Pick a speaker to play on.";
    case "speaker_asleep": return "That speaker didn't answer Spotify. It may be off or asleep: wake it, or play something on it once from the Spotify app, then try again.";
    case "restricted": return "That speaker didn't allow that right now.";
    case "unknown_playlist": return "That playlist isn't on this screen's list anymore. Pick another one.";
    case "explicit": return "That's marked explicit, and explicit music is off. A parent can change that in HomeHub's Settings → Music → Music search & explicit songs.";
    case "cant_filter": return "Spotify doesn't let HomeHub look inside that playlist to skip explicit songs, so it can't play while explicit music is off. A parent can fix that in Settings → Music → Playlists.";
    case "not_found": return "Spotify couldn't find that anymore. Try searching again.";
    case "rate_limited": return "Spotify needs a short break. Try again in a minute.";
    case "unavailable": return "Spotify isn't available right now.";
  }
}

/**
 * Turns a failed Web API response into a SpotifyError. Spotify's error body is
 * `{ error: { status, message, reason? } }`; `reason` is the reliable part.
 */
export function classifyApiError(status: number, body: unknown, retryAfter: string | null = null): SpotifyError {
  const error = (body as { error?: { message?: unknown; reason?: unknown } } | null)?.error;
  const reason = typeof error?.reason === "string" ? error.reason : "";
  const message = typeof error?.message === "string" ? error.message : `Spotify said ${status}`;
  if (status === 429) return new SpotifyError("rate_limited", message, parseRetryAfter(retryAfter) ?? undefined);
  if (status === 401) return new SpotifyError("reconnect", message);
  if (status === 403) {
    if (reason === "PREMIUM_REQUIRED" || /premium/i.test(message)) return new SpotifyError("premium", message);
    // An app in development mode answers 403 for accounts not on its user list.
    if (/not registered|user may not be registered|developer\.spotify\.com/i.test(message)) return new SpotifyError("reconnect", message);
    return new SpotifyError("restricted", message);
  }
  if (status === 404 && (reason === "NO_ACTIVE_DEVICE" || /no active device|device not found/i.test(message))) {
    return new SpotifyError("no_device", message);
  }
  return new SpotifyError("unavailable", message);
}

// ── sign-in (Authorization Code + PKCE) ───────────────────────────────────────

export function createPkcePair(): { verifier: string; challenge: string } {
  const verifier = randomBytes(48).toString("base64url"); // 64 characters, inside the 43–128 allowed
  return { verifier, challenge: pkceChallenge(verifier) };
}

export function pkceChallenge(verifier: string): string {
  return createHash("sha256").update(verifier).digest("base64url");
}

export function buildAuthorizeUrl(config: SpotifyAppConfig, state: string, challenge: string): string {
  const url = new URL(`${ACCOUNTS_URL}/authorize`);
  url.search = new URLSearchParams({
    client_id: config.clientId,
    response_type: "code",
    redirect_uri: config.redirectUri,
    state,
    scope: SPOTIFY_SCOPES.join(" "),
    code_challenge_method: "S256",
    code_challenge: challenge,
    // Always show Spotify's screen, so a parent can tell which account they are connecting.
    show_dialog: "true",
  }).toString();
  return url.toString();
}

export interface SpotifyTokens {
  accessToken: string;
  /** Spotify may hand back a new refresh token; when it does, the old one stops working. */
  refreshToken: string | null;
  expiresAt: number;
  scope: string;
}

/** Parses a token endpoint response. Throws on anything that isn't a usable access token. */
export function parseTokenResponse(body: unknown, now = Date.now()): SpotifyTokens {
  const data = body as { access_token?: unknown; refresh_token?: unknown; expires_in?: unknown; scope?: unknown } | null;
  if (!data || typeof data.access_token !== "string" || !data.access_token) {
    throw new SpotifyError("unavailable", "Spotify's token response had no access token");
  }
  const expiresIn = typeof data.expires_in === "number" && data.expires_in > 0 ? data.expires_in : 3600;
  return {
    accessToken: data.access_token,
    refreshToken: typeof data.refresh_token === "string" && data.refresh_token ? data.refresh_token : null,
    expiresAt: now + expiresIn * 1000,
    scope: typeof data.scope === "string" ? data.scope : "",
  };
}

async function timedFetch(url: string, init: RequestInit): Promise<Response> {
  try {
    return await fetch(url, { ...init, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
  } catch {
    throw new SpotifyError("unavailable", "Couldn't reach Spotify");
  }
}

async function tokenRequest(config: SpotifyAppConfig, params: Record<string, string>, householdId = 0, lane: SpotifyLane = "command"): Promise<SpotifyTokens> {
  countSpotifyRequest("token", householdId);
  const response = await timedFetch(`${ACCOUNTS_URL}/api/token`, {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      Authorization: `Basic ${Buffer.from(`${config.clientId}:${config.clientSecret}`).toString("base64")}`,
    },
    body: new URLSearchParams({ ...params, client_id: config.clientId }).toString(),
  });
  const body = await response.json().catch(() => null) as { error?: unknown } | null;
  if (response.ok) return parseTokenResponse(body);
  if (response.status === 429) {
    const wait = parseRetryAfter(response.headers.get("retry-after"));
    noteSpotifyLimited(householdId, lane, wait);
    throw new SpotifyError("rate_limited", "Spotify rate-limited a token request", wait ?? undefined);
  }
  // invalid_grant: the refresh token was revoked or already used, or the code expired.
  if (response.status === 400 && body?.error === "invalid_grant") throw new SpotifyError("reconnect", "Spotify no longer accepts this login");
  throw new SpotifyError("unavailable", `Spotify's token endpoint said ${response.status}${typeof body?.error === "string" ? ` (${body.error})` : ""}`);
}

export function exchangeCode(config: SpotifyAppConfig, code: string, verifier: string): Promise<SpotifyTokens> {
  return tokenRequest(config, { grant_type: "authorization_code", code, redirect_uri: config.redirectUri, code_verifier: verifier });
}

export function refreshAccessToken(config: SpotifyAppConfig, refreshToken: string, householdId = 0, lane: SpotifyLane = "command"): Promise<SpotifyTokens> {
  return tokenRequest(config, { grant_type: "refresh_token", refresh_token: refreshToken }, householdId, lane);
}

/** Who just connected, for "Connected as …" in Settings. */
export async function fetchProfile(accessToken: string): Promise<{ id: string; displayName: string | null }> {
  const response = await timedFetch(`${API_URL}/me`, { headers: { Authorization: `Bearer ${accessToken}` } });
  const body = await response.json().catch(() => null) as { id?: unknown; display_name?: unknown } | null;
  if (!response.ok) throw classifyApiError(response.status, body, response.headers.get("retry-after"));
  if (!body || typeof body.id !== "string") throw new SpotifyError("unavailable", "Spotify's profile had no id");
  return { id: body.id, displayName: typeof body.display_name === "string" && body.display_name.trim() ? body.display_name.trim() : null };
}

// ── response shapes for the wall screen ───────────────────────────────────────

export interface MusicSpeaker {
  id: string;
  name: string;
  /** Spotify's device type, e.g. "Speaker", "Smartphone", "Computer", "TV", "CastAudio". */
  type: string;
  isActive: boolean;
  volumePercent: number | null;
  supportsVolume: boolean;
}

export interface MusicNowPlaying {
  isPlaying: boolean;
  title: string;
  /** Artists for a song, the show for a podcast. */
  subtitle: string;
  imageUrl: string | null;
  durationMs: number | null;
  progressMs: number | null;
  speaker: MusicSpeaker | null;
  canSkip: boolean;
  /** Spotify's shuffle and repeat for this session (playback state, not the account). */
  playModes?: { shuffle: boolean; repeat: "off" | "all" | "one" };
}

export interface MusicPlaylist {
  id: string;
  name: string;
  imageUrl: string | null;
  trackCount: number | null;
  /** What the family calls it out loud (Settings → Music → Playlists, lib/householdPlaylists.ts). */
  aliases?: string[];
  /** Whose it is: first names, plus "Family" for the whole family. */
  people?: string[];
}

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

/** Picks the smallest image that's still at least `minWidth` wide, so the screen doesn't download a 640px cover for a 64px tile. */
export function pickImage(images: unknown, minWidth = 300): string | null {
  if (!Array.isArray(images)) return null;
  const usable = images
    .filter((image): image is { url: string; width?: number | null } => !!image && typeof image.url === "string" && image.url.startsWith("https://"))
    .map(image => ({ url: image.url, width: typeof image.width === "number" ? image.width : null }));
  if (usable.length === 0) return null;
  const sized = usable.filter(image => image.width !== null).sort((a, b) => a.width! - b.width!);
  return (sized.find(image => image.width! >= minWidth) ?? sized[sized.length - 1] ?? usable[0]).url;
}

function finiteNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

export function parseSpeaker(raw: unknown): MusicSpeaker | null {
  const device = raw as Record<string, unknown> | null;
  if (!device || typeof device.id !== "string" || !device.id) return null;
  // Restricted devices (some TVs, cars) can't be controlled through the Web API at all.
  if (device.is_restricted === true) return null;
  const volume = finiteNumber(device.volume_percent);
  return {
    id: device.id,
    name: text(device.name) || "Speaker",
    type: text(device.type) || "Speaker",
    isActive: device.is_active === true,
    volumePercent: volume === null ? null : Math.max(0, Math.min(100, Math.round(volume))),
    supportsVolume: device.supports_volume !== false && volume !== null,
  };
}

export function parseSpeakers(body: unknown): MusicSpeaker[] {
  const devices = (body as { devices?: unknown } | null)?.devices;
  if (!Array.isArray(devices)) return [];
  return devices.map(parseSpeaker).filter((speaker): speaker is MusicSpeaker => speaker !== null);
}

/** GET /me/player. Spotify answers 204 (no body) when nothing is playing anywhere. */
export function parsePlayer(body: unknown): MusicNowPlaying | null {
  const player = body as Record<string, unknown> | null;
  if (!player || typeof player !== "object") return null;
  const item = player.item as Record<string, unknown> | null | undefined;
  const speaker = parseSpeaker(player.device);
  const disallows = ((player.actions as { disallows?: Record<string, unknown> } | undefined)?.disallows) ?? {};
  let title = "";
  let subtitle = "";
  let imageUrl: string | null = null;
  if (item && typeof item === "object") {
    title = text(item.name);
    if (item.type === "episode") {
      const show = item.show as Record<string, unknown> | undefined;
      subtitle = text(show?.name);
      imageUrl = pickImage(item.images) ?? pickImage(show?.images);
    } else {
      subtitle = Array.isArray(item.artists)
        ? item.artists.map(artist => text((artist as { name?: unknown } | null)?.name)).filter(Boolean).join(", ")
        : "";
      imageUrl = pickImage((item.album as { images?: unknown } | undefined)?.images);
    }
  } else if (player.currently_playing_type === "ad") {
    title = "Advertisement";
  }
  if (!title && !speaker) return null;
  return {
    isPlaying: player.is_playing === true,
    title: title || "Nothing playing",
    subtitle,
    imageUrl,
    durationMs: finiteNumber(item?.duration_ms),
    progressMs: finiteNumber(player.progress_ms),
    speaker,
    canSkip: disallows.skipping_next !== true && player.currently_playing_type !== "ad",
    playModes: {
      shuffle: player.shuffle_state === true,
      repeat: player.repeat_state === "track" ? "one" : player.repeat_state === "context" ? "all" : "off",
    },
  };
}

/** GET /tracks/{id} → title, artists and cover, for a track the Sonos relay reports by id. */
export function parseTrackInfo(body: unknown): { title: string; subtitle: string; imageUrl: string | null } | null {
  const item = body as Record<string, unknown> | null;
  if (!item || typeof item !== "object" || item.type !== "track") return null;
  const title = text(item.name);
  if (!title) return null;
  const subtitle = Array.isArray(item.artists)
    ? item.artists.map(artist => text((artist as { name?: unknown } | null)?.name)).filter(Boolean).join(", ")
    : "";
  const image = pickImage((item.album as { images?: unknown } | undefined)?.images);
  // Only Spotify's own image host: this ends up as an <img> on the wall screen.
  return { title, subtitle, imageUrl: image && /^https:\/\/i\.scdn\.co\//.test(image) ? image : null };
}

export function parsePlaylists(body: unknown, limit = 12): MusicPlaylist[] {
  const items = (body as { items?: unknown } | null)?.items;
  if (!Array.isArray(items)) return [];
  const playlists: MusicPlaylist[] = [];
  for (const raw of items) {
    const playlist = raw as Record<string, unknown> | null;
    // Spotify's list can contain nulls for playlists it can no longer show.
    if (!playlist || typeof playlist.id !== "string" || !/^[A-Za-z0-9]{1,64}$/.test(playlist.id)) continue;
    const tracks = (playlist.tracks ?? playlist.items) as { total?: unknown } | undefined;
    playlists.push({
      id: playlist.id,
      name: text(playlist.name) || "Untitled playlist",
      imageUrl: pickImage(playlist.images, 120),
      trackCount: finiteNumber(tracks?.total),
    });
    if (playlists.length >= limit) break;
  }
  return playlists;
}

// ── a household's session: tokens, retries, rate limits ─────────────────────

/** Where the refresh token lives (the database in the app; a fake in tests). */
export interface SpotifyTokenStore {
  /**
   * `spotifyUserId`: the connected account's id, to tell its own playlists from others'.
   * `version` identifies the stored login; writes back pass it, so they never touch a newer connection.
   */
  load(householdId: number): Promise<{ refreshToken: string; needsReconnect: boolean; spotifyUserId?: string | null; version?: unknown } | null>;
  /** Called when Spotify rotates the refresh token. */
  saveRefreshToken(householdId: number, refreshToken: string, version?: unknown): Promise<void>;
  markNeedsReconnect(householdId: number, version?: unknown): Promise<void>;
}

const accessTokens = new Map<number, { token: string; expiresAt: number }>();
const refreshing = new Map<number, Promise<string>>();
/** A rotated refresh token the database wouldn't take, held so the next refresh can still use and save it. */
const unsaved = new Map<number, { refreshToken: string; version: unknown }>();
const SAVE_AGAIN_MS = 500;

/**
 * Anything but Spotify's own problems in fixed words: a database error's message holds the values it was
 * saving, the sealed login among them, and callers log messages.
 */
function plainError(error: unknown): SpotifyError {
  return error instanceof SpotifyError ? error : new SpotifyError("unavailable", "Spotify request failed");
}

/** Drops everything cached for a household, e.g. after it connects a different account or disconnects. */
export function forgetSpotifySession(householdId: number): void {
  accessTokens.delete(householdId);
  refreshing.delete(householdId);
  unsaved.delete(householdId);
}

/** Spotify's limit is on (lib/spotifyLimit.ts, app-wide): nothing is sent, unless this request may try anyway. */
function waitOutLimit(householdId: number, lane: SpotifyLane): void {
  const wait = spotifyWaitMs(householdId, lane);
  if (wait > 0) throw new SpotifyError("rate_limited", "Waiting out Spotify's rate limit", wait);
}

export interface SpotifyAccessToken { token: string; expiresAt: number }

/** Forgets the cached access token (not the stored login), e.g. after Spotify rejected it early. */
export function dropSpotifyAccessToken(householdId: number): void {
  if (!refreshing.has(householdId)) accessTokens.delete(householdId);
}

/**
 * A current access token for the household, refreshing it if needed. The
 * stored refresh token never leaves the server; refreshes are serialized so a
 * rotated refresh token is never used twice.
 */
export async function getSpotifyAccessToken(householdId: number, config: SpotifyAppConfig, store: SpotifyTokenStore): Promise<SpotifyAccessToken> {
  await accessTokenFor(householdId, config, store, "command");
  const cached = accessTokens.get(householdId);
  if (!cached) throw new SpotifyError("unavailable", "No access token");
  return { token: cached.token, expiresAt: cached.expiresAt };
}

async function accessTokenFor(householdId: number, config: SpotifyAppConfig, store: SpotifyTokenStore, lane: SpotifyLane): Promise<string> {
  const cached = accessTokens.get(householdId);
  if (cached && cached.expiresAt - EXPIRY_MARGIN_MS > Date.now()) return cached.token;
  // One refresh at a time per household: Spotify may rotate the refresh token,
  // and two refreshes racing with the same old one would sign us out.
  const pending = refreshing.get(householdId);
  if (pending) return pending.catch(error => { throw plainError(error); });
  const current = () => refreshing.get(householdId) === work;
  const work: Promise<string> = (async () => {
    const stored = await store.load(householdId);
    if (!stored) throw new SpotifyError("not_connected", "Spotify isn't connected");
    if (stored.needsReconnect) throw new SpotifyError("reconnect", "Spotify needs reconnecting");
    // If the last rotation couldn't be saved, the row still holds a token Spotify has retired: use the held one.
    const held = unsaved.get(householdId);
    const using = held && held.version === stored.version ? held.refreshToken : stored.refreshToken;
    try {
      waitOutLimit(householdId, lane);
      const tokens = await refreshAccessToken(config, using, householdId, lane);
      // First of all, so a rotated token is never lost. The store saves it only over the login this refresh
      // loaded: another account connected meanwhile keeps its own.
      const newest = tokens.refreshToken ?? using;
      if (newest !== stored.refreshToken) {
        const save = () => store.saveRefreshToken(householdId, newest, stored.version);
        // Losing it loses the connection: a database hiccup gets one more try, then it's held in memory.
        const saved = await save().catch(() => new Promise(resolve => setTimeout(resolve, SAVE_AGAIN_MS)).then(save)).then(() => true, () => false);
        if (current()) {
          if (saved) unsaved.delete(householdId);
          else unsaved.set(householdId, { refreshToken: newest, version: stored.version });
        }
      }
      // Another account was connected (or this one removed) meanwhile: this access token is the old one's.
      if (!current()) throw new SpotifyError("unavailable", "The Spotify connection changed meanwhile");
      accessTokens.set(householdId, { token: tokens.accessToken, expiresAt: tokens.expiresAt });
      return tokens.accessToken;
    } catch (error) {
      if (error instanceof SpotifyError && error.problem === "reconnect" && current()) await store.markNeedsReconnect(householdId, stored.version);
      throw error;
    }
  })();
  refreshing.set(householdId, work);
  try {
    return await work;
  } catch (error) {
    throw plainError(error);
  } finally {
    if (refreshing.get(householdId) === work) refreshing.delete(householdId);
  }
}

export interface SpotifySession {
  /** Calls the Web API. Resolves to the parsed JSON body, or null for an empty (204) answer. */
  request(method: "GET" | "PUT" | "POST", path: string, body?: unknown): Promise<unknown>;
}

/** `lane`: who is asking, for when Spotify's limit is on (lib/spotifyLimit.ts). Anything nobody asked for is "background". */
export function spotifySession(householdId: number, config: SpotifyAppConfig, store: SpotifyTokenStore, lane: SpotifyLane = "background"): SpotifySession {
  const send = async (method: string, path: string, body: unknown, token: string) => (countSpotifyRequest(spotifyRequestKind(method, path), householdId), timedFetch(`${API_URL}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      ...(body === undefined ? {} : { "Content-Type": "application/json" }),
    },
    body: body === undefined ? (method === "GET" ? undefined : "") : JSON.stringify(body),
  }));

  return {
    async request(method, path, body) {
      waitOutLimit(householdId, lane);
      try {
        let response = await send(method, path, body, await accessTokenFor(householdId, config, store, lane));
        if (response.status === 401) {
          // The access token expired early or was revoked: get a fresh one and try once more.
          accessTokens.delete(householdId);
          response = await send(method, path, body, await accessTokenFor(householdId, config, store, lane));
        }
        const limited = response.status === 429;
        if (!limited) noteSpotifyAnswered(householdId, lane);
        const raw = await (limited ? response.text().catch(() => "") : response.text());
        let parsed: unknown = null;
        if (raw) {
          try { parsed = JSON.parse(raw); } catch { parsed = null; }
        }
        if (response.ok) return parsed;
        // Its body says whether it's about HomeHub's requests or this one account's player.
        if (limited) {
          const reason = (parsed as { error?: { reason?: unknown } } | null)?.error?.reason;
          noteSpotifyLimited(householdId, lane, parseRetryAfter(response.headers.get("retry-after")), isAccountLimit(method, typeof reason === "string" ? reason : ""));
        }
        throw classifyApiError(response.status, parsed, response.headers.get("retry-after"));
      } catch (error) {
        throw plainError(error);
      }
    },
  };
}
