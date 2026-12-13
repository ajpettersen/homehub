/**
 * The wall screen's rain radar: RainViewer's free radar frames over an
 * OpenStreetMap base map, both fetched by this server and passed through.
 *
 * Why through the server (not straight from the tablet): the tablet then
 * never talks to a new company, so neither RainViewer nor OpenStreetMap
 * learns the household's internet address. They only see this server asking
 * for a few map squares about 150 km across. The household's location
 * already goes to Open-Meteo for the forecast. The screen never gets a
 * latitude or longitude here either: only a grid of squares numbered from
 * its corner, and where home is on it.
 *
 * Only that grid can be asked for (no open proxy): a handful of squares
 * around the household's own (already rounded) place, for the last hour's
 * frames, at the one zoom level RainViewer's free tier allows.
 *
 * RainViewer's free tier (2026): personal use, past radar only (two hours,
 * every 10 minutes, no forecast), zoom 7 at most, the "Universal Blue"
 * colours, 100 requests a minute per address, credit with a link to
 * rainviewer.com. OpenStreetMap's tile policy: light use, an identifying
 * User-Agent, keep tiles cached, credit "© OpenStreetMap contributors".
 */
import { createHmac } from "node:crypto";

export const RADAR_ZOOM = 7;
/** RainViewer square size in pixels; a 512 square at zoom 7 lines up with 2×2 OpenStreetMap squares at zoom 8. */
export const RADAR_TILE = 512;
export const MAP_ZOOM = RADAR_ZOOM + 1;
export const MAP_TILE = 256;
/** How far around home the grid reaches, in pixels each way: enough to cover a 1472-wide screen centred on home. */
export const RADAR_REACH = 768;
/** The last hour: 10-minute frames. */
export const RADAR_FRAMES = 6;
/** RainViewer's colour scheme 2 ("Universal Blue", the only one left free), smoothed, snow shown. */
const RADAR_STYLE = "2/1_1";

const RAINVIEWER_LIST = "https://api.rainviewer.com/public/weather-maps.json";
const RAINVIEWER_TILES = "https://tilecache.rainviewer.com";
const OSM_TILES = "https://tile.openstreetmap.org";
/** OpenStreetMap asks apps to say who they are. Generic on purpose: no household, person or account in it. */
const USER_AGENT = "HomeHub-wall-screen/1.0 (family dashboard; tiles cached server-side)";

const LIST_TTL_MS = 5 * 60_000;
/** A frame list this old is still shown if RainViewer can't be reached. */
const LIST_STALE_OK_MS = 30 * 60_000;
const RADAR_TILE_TTL_MS = 3 * 60 * 60_000;
const MAP_TILE_TTL_MS = 7 * 24 * 60 * 60_000;
const FETCH_TIMEOUT_MS = 8_000;
const MAX_TILE_BYTES = 1_000_000;
const MAX_CACHE_BYTES = 60 * 1024 * 1024;
const MAX_CACHE_ENTRIES = 600;
/** Kept under RainViewer's 100 a minute, and gentle on OpenStreetMap; shared by every household. */
const PER_MINUTE = { rainviewer: 80, osm: 60 } as const;

export class RadarBusyError extends Error {
  constructor() { super("radar_busy"); this.name = "RadarBusyError"; }
}

type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;
let fetchImpl: FetchLike = (url, init) => fetch(url, init);
let clock = () => Date.now();
/** Tests only. */
export function setRadarDepsForTests(deps: { fetch?: FetchLike; now?: () => number }): void {
  if (deps.fetch) fetchImpl = deps.fetch;
  if (deps.now) clock = deps.now;
  frameList = null;
  tileCache.clear();
  recentFailures.clear();
  cacheBytes = 0;
  sent.rainviewer.length = 0;
  sent.osm.length = 0;
}

// ---------------------------------------------------------------------------
// The grid around home

export interface RadarGrid {
  /** Changes when the household's place does, so the screen's cached squares can't show the old place. */
  area: string;
  cols: number;
  rows: number;
  /** Home, in pixels from the grid's top-left corner (radar squares are RADAR_TILE wide). */
  homeX: number;
  homeY: number;
  /** Server-only: the grid's first square. Never sent to the screen. */
  x0: number;
  y0: number;
}

const SQUARES = 2 ** RADAR_ZOOM;

export function radarGrid(latitude: number, longitude: number, secret = process.env.SESSION_SECRET ?? "homehub-radar"): RadarGrid {
  const world = RADAR_TILE * SQUARES;
  const lat = Math.max(-85, Math.min(85, latitude)) * Math.PI / 180;
  const px = (longitude + 180) / 360 * world;
  const py = (1 - Math.log(Math.tan(lat) + 1 / Math.cos(lat)) / Math.PI) / 2 * world;
  const x0 = Math.floor((px - RADAR_REACH) / RADAR_TILE);
  const y0 = Math.floor((py - RADAR_REACH) / RADAR_TILE);
  const cols = Math.floor((px + RADAR_REACH - 1) / RADAR_TILE) - x0 + 1;
  const rows = Math.floor((py + RADAR_REACH - 1) / RADAR_TILE) - y0 + 1;
  const area = createHmac("sha256", secret).update(`radar-area-v1:${x0}:${y0}`).digest("base64url").slice(0, 12);
  return { area, cols, rows, homeX: Math.round(px - x0 * RADAR_TILE), homeY: Math.round(py - y0 * RADAR_TILE), x0, y0 };
}

/** The real square for grid square (col, row), or null outside the grid or off the top or bottom of the world. */
function square(grid: RadarGrid, col: number, row: number, scale: 1 | 2): { x: number; y: number } | null {
  if (!Number.isInteger(col) || !Number.isInteger(row) || col < 0 || row < 0 || col >= grid.cols * scale || row >= grid.rows * scale) return null;
  const size = SQUARES * scale;
  const y = grid.y0 * scale + row;
  if (y < 0 || y >= size) return null;
  const x = (((grid.x0 * scale + col) % size) + size) % size;
  return { x, y };
}

// ---------------------------------------------------------------------------
// Frames

interface Frame { time: number; path: string }
let frameList: { at: number; frames: Frame[] } | null = null;
let frameFetch: Promise<Frame[]> | null = null;

async function loadFrames(): Promise<Frame[]> {
  if (frameList && clock() - frameList.at < LIST_TTL_MS) return frameList.frames;
  if (!frameFetch) {
    frameFetch = (async () => {
      try {
        const response = await upstream("rainviewer", RAINVIEWER_LIST, "application/json");
        const data = JSON.parse(new TextDecoder().decode(response)) as { radar?: { past?: Array<{ time?: unknown; path?: unknown }> } };
        // The list names its own tile host; it's ignored: squares only ever come from RAINVIEWER_TILES.
        const frames = (data.radar?.past ?? [])
          .filter((frame): frame is Frame => Number.isInteger(frame.time) && typeof frame.path === "string" && /^\/v2\/radar\/[A-Za-z0-9_]{1,40}$/.test(frame.path))
          .map(frame => ({ time: frame.time, path: frame.path }))
          .sort((a, b) => a.time - b.time)
          .slice(-RADAR_FRAMES);
        if (frames.length === 0) throw new Error("no_frames");
        frameList = { at: clock(), frames };
        return frames;
      } catch (err) {
        if (frameList && clock() - frameList.at < LIST_STALE_OK_MS) return frameList.frames;
        throw err;
      } finally {
        frameFetch = null;
      }
    })();
  }
  return frameFetch;
}

export interface KioskRadar {
  available: true;
  area: string;
  /** Unix seconds, oldest first. */
  frames: number[];
  cols: number;
  rows: number;
  tile: number;
  mapTile: number;
  homeX: number;
  homeY: number;
}

export async function kioskRadar(latitude: number, longitude: number): Promise<KioskRadar> {
  const grid = radarGrid(latitude, longitude);
  const frames = await loadFrames();
  return {
    available: true, area: grid.area, frames: frames.map(frame => frame.time),
    cols: grid.cols, rows: grid.rows, tile: RADAR_TILE, mapTile: MAP_TILE, homeX: grid.homeX, homeY: grid.homeY,
  };
}

// ---------------------------------------------------------------------------
// Squares

const tileCache = new Map<string, { at: number; ttl: number; body: Uint8Array }>();
const tileFetches = new Map<string, Promise<Uint8Array>>();
let cacheBytes = 0;
const sent: Record<keyof typeof PER_MINUTE, number[]> = { rainviewer: [], osm: [] };

async function upstream(host: keyof typeof PER_MINUTE, url: string, type: string): Promise<Uint8Array> {
  const now = clock();
  const recent = sent[host];
  while (recent.length && now - recent[0] > 60_000) recent.shift();
  if (recent.length >= PER_MINUTE[host]) throw new RadarBusyError();
  recent.push(now);
  const response = await fetchImpl(url, { headers: { "User-Agent": USER_AGENT, Accept: type }, redirect: "error", signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
  if (!response.ok) throw new Error(`upstream_${response.status}`);
  if (!(response.headers.get("content-type") ?? "").startsWith(type)) throw new Error("upstream_type");
  if (Number(response.headers.get("content-length") ?? 0) > MAX_TILE_BYTES) throw new Error("upstream_size");
  // Read at most MAX_TILE_BYTES, even when no length was given.
  const chunks: Uint8Array[] = [];
  let size = 0;
  const reader = response.body?.getReader();
  if (!reader) throw new Error("upstream_empty");
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_TILE_BYTES) {
      await reader.cancel().catch(() => undefined);
      throw new Error("upstream_size");
    }
    chunks.push(value);
  }
  const body = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) { body.set(chunk, offset); offset += chunk.byteLength; }
  return body;
}

/** A square that just failed isn't asked for again for a minute, so retries can't use up the shared per-minute cap. */
const FAILURE_PAUSE_MS = 60_000;
const recentFailures = new Map<string, number>();

async function cachedSquare(host: keyof typeof PER_MINUTE, url: string, ttl: number): Promise<Uint8Array> {
  const hit = tileCache.get(url);
  if (hit && clock() - hit.at < hit.ttl) {
    tileCache.delete(url);
    tileCache.set(url, hit);
    return hit.body;
  }
  const running = tileFetches.get(url);
  if (running) return running;
  const failedAt = recentFailures.get(url);
  if (failedAt !== undefined && clock() - failedAt < FAILURE_PAUSE_MS) throw new RadarBusyError();
  recentFailures.delete(url);
  const fetching = upstream(host, url, "image/png").catch(err => {
    // "Busy" spent no request, so it isn't held against the square.
    if (!(err instanceof RadarBusyError)) {
      if (recentFailures.size >= MAX_CACHE_ENTRIES) recentFailures.clear();
      recentFailures.set(url, clock());
    }
    throw err;
  }).then(body => {
    const old = tileCache.get(url);
    if (old) { cacheBytes -= old.body.byteLength; tileCache.delete(url); }
    tileCache.set(url, { at: clock(), ttl, body });
    cacheBytes += body.byteLength;
    for (const [key, entry] of tileCache) {
      if (cacheBytes <= MAX_CACHE_BYTES && tileCache.size <= MAX_CACHE_ENTRIES) break;
      tileCache.delete(key);
      cacheBytes -= entry.body.byteLength;
    }
    return body;
  }).finally(() => tileFetches.delete(url));
  tileFetches.set(url, fetching);
  return fetching;
}

/** A radar square of the grid, for one of the current frames. Null: not part of what this screen may ask for. */
export async function radarSquare(latitude: number, longitude: number, area: string, time: number, col: number, row: number): Promise<{ body: Uint8Array; maxAgeSeconds: number } | null> {
  const grid = radarGrid(latitude, longitude);
  if (area !== grid.area) return null;
  const at = square(grid, col, row, 1);
  if (!at) return null;
  const frame = (await loadFrames()).find(candidate => candidate.time === time);
  if (!frame) return null;
  const body = await cachedSquare("rainviewer", `${RAINVIEWER_TILES}${frame.path}/${RADAR_TILE}/${RADAR_ZOOM}/${at.x}/${at.y}/${RADAR_STYLE}.png`, RADAR_TILE_TTL_MS);
  return { body, maxAgeSeconds: RADAR_TILE_TTL_MS / 1000 };
}

/** A base-map square (OpenStreetMap, one zoom closer, so 2×2 per radar square). */
export async function mapSquare(latitude: number, longitude: number, area: string, col: number, row: number): Promise<{ body: Uint8Array; maxAgeSeconds: number } | null> {
  const grid = radarGrid(latitude, longitude);
  if (area !== grid.area) return null;
  const at = square(grid, col, row, 2);
  if (!at) return null;
  const body = await cachedSquare("osm", `${OSM_TILES}/${MAP_ZOOM}/${at.x}/${at.y}.png`, MAP_TILE_TTL_MS);
  return { body, maxAgeSeconds: MAP_TILE_TTL_MS / 1000 };
}
