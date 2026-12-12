import { db } from "@workspace/db";
import { sql } from "drizzle-orm";
import { SpotifyError, pickImage, type MusicPlaylist, type SpotifySession } from "./spotifyClient";

// The household's playlists beyond the connected account's own list
// (migration 0086, Settings → Music → Playlists): playlists added by their
// Spotify link from any account Spotify lets HomeHub read, and spoken names
// ("Emily's workout", "dinner music") for any of them. Added playlists join
// the wall screen's allow-list (lib/kioskMusic.ts loadPlaylists). Nothing is
// ever written to Spotify. Read with plain SQL, so a deploy before the
// migration runs breaks nothing: no rows, as before.

/** At most this many rows (added playlists plus named ones) per household. */
export const MAX_HOUSEHOLD_PLAYLISTS = 40;
/** Spoken names per playlist, and how long each may be. */
export const MAX_SPOKEN_NAMES = 5;
export const SPOKEN_NAME_MAX = 40;

const PLAYLIST_ID = /^[A-Za-z0-9]{1,64}$/;
const ROWS_FRESH_MS = 30_000;

export interface HouseholdPlaylist {
  playlistId: string;
  added: boolean;
  name: string;
  imageUrl: string | null;
  trackCount: number | null;
  ownerName: string | null;
  songsVisible: boolean;
  forFamily: boolean;
  spokenNames: string[];
  position: number;
}

export class HouseholdPlaylistsNeedMigration extends Error {}

function errorCode(err: unknown): string | undefined {
  return (err as { code?: string })?.code;
}

const rowsCache = new Map<number, { at: number; value: Promise<HouseholdPlaylist[]> }>();

export function forgetHouseholdPlaylists(householdId: number): void {
  rowsCache.delete(householdId);
}

function toPlaylist(row: Record<string, unknown>): HouseholdPlaylist {
  const names = Array.isArray(row.spoken_names) ? row.spoken_names.filter((name): name is string => typeof name === "string") : [];
  return {
    playlistId: String(row.playlist_id),
    added: row.added === true,
    name: String(row.name ?? ""),
    imageUrl: typeof row.image_url === "string" ? row.image_url : null,
    trackCount: typeof row.track_count === "number" ? row.track_count : null,
    ownerName: typeof row.owner_name === "string" ? row.owner_name : null,
    songsVisible: row.songs_visible === true,
    forFamily: row.for_family === true,
    spokenNames: names,
    position: Number(row.position ?? 0),
  };
}

/** The household's rows in their saved order. Empty before migration 0086 (or on a database error, logged). */
export function getHouseholdPlaylists(householdId: number): Promise<HouseholdPlaylist[]> {
  const cached = rowsCache.get(householdId);
  if (cached && Date.now() - cached.at < ROWS_FRESH_MS) return cached.value;
  const value = (async () => {
    try {
      const result = await db.execute(sql`
        SELECT playlist_id, added, name, image_url, track_count, owner_name, songs_visible, for_family, spoken_names, position
        FROM household_playlists WHERE household_id = ${householdId}
        ORDER BY position, created_at`);
      return (result.rows as Record<string, unknown>[]).map(toPlaylist);
    } catch (err) {
      if (errorCode(err) !== "42P01") console.error("Failed to read household playlists", errorCode(err) ?? (err as Error)?.name);
      return [];
    }
  })();
  rowsCache.set(householdId, { at: Date.now(), value });
  return value;
}

/** Shown as a person on the wall screen and matched by voice ("the family playlist"). */
export const FAMILY_LABEL = "Family";

/**
 * The household's playlists in order: those with a row (in their saved order;
 * one of the account's own that left the account isn't kept), then the rest
 * of the account's own. Each carries its spoken names and people.
 */
export function mergeHouseholdPlaylists(own: MusicPlaylist[], rows: HouseholdPlaylist[], people: Map<string, string[]>): MusicPlaylist[] {
  const ownById = new Map(own.map(playlist => [playlist.id, playlist]));
  const merged: MusicPlaylist[] = [];
  const seen = new Set<string>();
  const decorate = (playlist: MusicPlaylist, row: HouseholdPlaylist | undefined): MusicPlaylist => {
    const names = [...(people.get(playlist.id) ?? [])];
    if (row?.forFamily && !names.includes(FAMILY_LABEL)) names.push(FAMILY_LABEL);
    return { ...playlist, aliases: row?.spokenNames ?? [], people: names };
  };
  for (const row of rows) {
    if (seen.has(row.playlistId)) continue;
    const mine = ownById.get(row.playlistId);
    if (!mine && !row.added) continue;
    seen.add(row.playlistId);
    merged.push(decorate(mine ?? { id: row.playlistId, name: row.name, imageUrl: row.imageUrl, trackCount: row.trackCount }, row));
  }
  for (const playlist of own) {
    if (seen.has(playlist.id)) continue;
    seen.add(playlist.id);
    merged.push(decorate(playlist, undefined));
  }
  return merged;
}

// ── input ────────────────────────────────────────────────────────────────────

export type LinkProblem = "bad_link" | "short_link";

/**
 * The playlist id in what a parent pasted: an open.spotify.com link (any
 * locale prefix, any ?si=…), a spotify:playlist: URI, or a bare id. Short
 * spotify.link / spoti.fi links are refused rather than followed.
 */
export function parsePlaylistLink(value: unknown): { id: string } | { problem: LinkProblem } {
  if (typeof value !== "string") return { problem: "bad_link" };
  const text = value.trim().slice(0, 500);
  const uri = /^spotify:(?:user:[^:]+:)?playlist:([A-Za-z0-9]{10,40})$/.exec(text);
  if (uri) return { id: uri[1] };
  if (/^[A-Za-z0-9]{22}$/.test(text)) return { id: text };
  let url: URL;
  try {
    url = new URL(/^https?:\/\//i.test(text) ? text : `https://${text}`);
  } catch {
    return { problem: "bad_link" };
  }
  const host = url.hostname.toLowerCase();
  if (host === "spotify.link" || host.endsWith(".spotify.link") || host === "spoti.fi") return { problem: "short_link" };
  if (host !== "open.spotify.com" && host !== "play.spotify.com") return { problem: "bad_link" };
  const path = /^\/(?:intl-[a-z-]+\/)?(?:embed\/)?(?:user\/[^/]+\/)?playlist\/([A-Za-z0-9]{10,40})\/?$/i.exec(url.pathname);
  return path ? { id: path[1] } : { problem: "bad_link" };
}

/** What people call a playlist out loud: plain words, at most MAX_SPOKEN_NAMES of them. Null when malformed. */
export function cleanSpokenNames(value: unknown): string[] | null {
  if (!Array.isArray(value) || value.length > MAX_SPOKEN_NAMES * 2) return null;
  const names: string[] = [];
  for (const raw of value) {
    if (typeof raw !== "string") return null;
    const name = raw.normalize("NFKC").replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, " ").replace(/\s+/g, " ").trim();
    if (!name) continue;
    if (name.length > SPOKEN_NAME_MAX || !/^[\p{L}\p{N}][\p{L}\p{N} '\u2019&.\-]*$/u.test(name)) return null;
    if (!names.some(existing => existing.toLowerCase() === name.toLowerCase())) names.push(name);
  }
  return names.length > MAX_SPOKEN_NAMES ? null : names;
}

export function isPlaylistId(value: unknown): value is string {
  return typeof value === "string" && PLAYLIST_ID.test(value);
}

// ── Spotify ──────────────────────────────────────────────────────────────────

export interface PlaylistDetails {
  playlistId: string;
  name: string;
  imageUrl: string | null;
  trackCount: number | null;
  ownerName: string | null;
  ownerId: string | null;
  songsVisible: boolean;
}

export type LookupProblem = "hidden" | "unavailable";

function hiddenError(error: unknown): boolean {
  return error instanceof SpotifyError
    && (error.problem === "restricted" || error.problem === "not_found"
      || (error.problem === "unavailable" && /404|not found|invalid (playlist )?id|non existing/i.test(error.message)));
}

function text(value: unknown, max = 200): string {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

/**
 * Reads a playlist as HomeHub's Spotify account sees it. `hidden` means
 * Spotify won't show it (private, or gone). `songsVisible` says whether its
 * songs can be read, which explicit filtering needs (Spotify only shows the
 * songs of playlists the account owns or collaborates on).
 */
export async function lookupPlaylist(session: SpotifySession, playlistId: string): Promise<PlaylistDetails | { problem: LookupProblem }> {
  let body: unknown;
  try {
    body = await session.request("GET", `/playlists/${playlistId}`);
  } catch (error) {
    if (hiddenError(error)) return { problem: "hidden" };
    throw error;
  }
  const playlist = body as Record<string, unknown> | null;
  if (!playlist || typeof playlist !== "object" || playlist.id !== playlistId) return { problem: "hidden" };
  const owner = playlist.owner as { display_name?: unknown; id?: unknown } | undefined;
  const total = ((playlist.items ?? playlist.tracks) as { total?: unknown } | undefined)?.total;
  let songsVisible = false;
  try {
    const page = await session.request("GET", `/playlists/${playlistId}/items?limit=1`) as { items?: unknown } | null;
    songsVisible = Array.isArray(page?.items);
  } catch (error) {
    if (!hiddenError(error)) throw error;
  }
  return {
    playlistId,
    name: text(playlist.name) || "Untitled playlist",
    imageUrl: pickImage(playlist.images, 120),
    trackCount: typeof total === "number" && Number.isFinite(total) ? total : null,
    ownerName: text(owner?.display_name, 80) || null,
    ownerId: text(owner?.id, 80) || null,
    songsVisible,
  };
}

/** Playlists Spotify finds for a Settings search (any account's). */
export async function searchPlaylistsForSettings(session: SpotifySession, query: string): Promise<Array<{ id: string; name: string; ownerName: string | null; imageUrl: string | null; trackCount: number | null }>> {
  const params = new URLSearchParams({ q: query, type: "playlist", limit: "10" });
  const body = await session.request("GET", `/search?${params}`) as { playlists?: { items?: unknown } } | null;
  const items = Array.isArray(body?.playlists?.items) ? body.playlists.items : [];
  const found: Array<{ id: string; name: string; ownerName: string | null; imageUrl: string | null; trackCount: number | null }> = [];
  for (const raw of items) {
    const playlist = raw as Record<string, unknown> | null;
    if (!playlist || !isPlaylistId(playlist.id)) continue;
    const total = ((playlist.items ?? playlist.tracks) as { total?: unknown } | undefined)?.total;
    found.push({
      id: playlist.id,
      name: text(playlist.name) || "Untitled playlist",
      ownerName: text((playlist.owner as { display_name?: unknown } | undefined)?.display_name, 80) || null,
      imageUrl: pickImage(playlist.images, 120),
      trackCount: typeof total === "number" && Number.isFinite(total) ? total : null,
    });
  }
  return found;
}

// ── saving ───────────────────────────────────────────────────────────────────

async function guarded<T>(work: () => Promise<T>, householdId: number): Promise<T> {
  try {
    return await work();
  } catch (err) {
    if (errorCode(err) === "42P01") throw new HouseholdPlaylistsNeedMigration();
    throw err;
  } finally {
    forgetHouseholdPlaylists(householdId);
  }
}

export class TooManyPlaylists extends Error {}

/** Adds (or refreshes) a playlist added by link. Keeps its spoken names, owner people and place in the list. */
export async function saveAddedPlaylist(householdId: number, details: PlaylistDetails, added: boolean): Promise<void> {
  await guarded(async () => {
    await db.transaction(async tx => {
      const count = await tx.execute(sql`SELECT count(*)::int AS n FROM household_playlists WHERE household_id = ${householdId} AND added AND playlist_id <> ${details.playlistId}`);
      if (Number((count.rows[0] as { n?: number } | undefined)?.n ?? 0) >= MAX_HOUSEHOLD_PLAYLISTS) throw new TooManyPlaylists();
      await tx.execute(sql`
        INSERT INTO household_playlists (household_id, playlist_id, added, name, image_url, track_count, owner_name, songs_visible, position)
        VALUES (${householdId}, ${details.playlistId}, ${added}, ${details.name}, ${details.imageUrl}, ${details.trackCount}, ${details.ownerName}, ${details.songsVisible},
          (SELECT coalesce(max(position), -1) + 1 FROM household_playlists WHERE household_id = ${householdId}))
        ON CONFLICT (household_id, playlist_id) DO UPDATE SET
          added = household_playlists.added OR excluded.added, name = excluded.name, image_url = excluded.image_url,
          track_count = excluded.track_count, owner_name = excluded.owner_name, songs_visible = excluded.songs_visible, updated_at = now()`);
    });
  }, householdId);
}

/**
 * Spoken names and "for the whole family" for one playlist. A playlist of the
 * connected account's own gets a row on first change (`base` holds its name).
 */
export async function saveSpokenDetails(
  householdId: number,
  playlistId: string,
  change: { spokenNames?: string[]; forFamily?: boolean },
  base: { name: string; imageUrl: string | null; trackCount: number | null },
): Promise<void> {
  await guarded(async () => {
    await db.transaction(async tx => {
      const count = await tx.execute(sql`SELECT count(*)::int AS n FROM household_playlists WHERE household_id = ${householdId} AND playlist_id <> ${playlistId}`);
      const exists = await tx.execute(sql`SELECT 1 FROM household_playlists WHERE household_id = ${householdId} AND playlist_id = ${playlistId}`);
      if (exists.rows.length === 0 && Number((count.rows[0] as { n?: number } | undefined)?.n ?? 0) >= MAX_HOUSEHOLD_PLAYLISTS) throw new TooManyPlaylists();
      await tx.execute(sql`
        INSERT INTO household_playlists (household_id, playlist_id, added, name, image_url, track_count, songs_visible, for_family, spoken_names, position)
        VALUES (${householdId}, ${playlistId}, false, ${base.name}, ${base.imageUrl}, ${base.trackCount}, true,
          ${change.forFamily ?? false}, ${JSON.stringify(change.spokenNames ?? [])}::jsonb,
          (SELECT coalesce(max(position), -1) + 1 FROM household_playlists WHERE household_id = ${householdId}))
        ON CONFLICT (household_id, playlist_id) DO UPDATE SET
          for_family = ${change.forFamily === undefined ? sql`household_playlists.for_family` : sql`${change.forFamily}`},
          spoken_names = ${change.spokenNames === undefined ? sql`household_playlists.spoken_names` : sql`${JSON.stringify(change.spokenNames)}::jsonb`},
          updated_at = now()`);
    });
  }, householdId);
}

/** Takes a playlist off the household's list (an added one leaves the allow-list; its owner tags go too). */
export async function removeHouseholdPlaylist(householdId: number, playlistId: string): Promise<void> {
  await guarded(async () => {
    await db.transaction(async tx => {
      const removed = await tx.execute(sql`DELETE FROM household_playlists WHERE household_id = ${householdId} AND playlist_id = ${playlistId} RETURNING added`);
      if ((removed.rows[0] as { added?: boolean } | undefined)?.added) {
        await tx.execute(sql`DELETE FROM spotify_playlist_tags WHERE household_id = ${householdId} AND playlist_id = ${playlistId}`).catch(() => undefined);
      }
    });
  }, householdId);
}

/**
 * The order playlists show in. `ordered` is every playlist id as shown in
 * Settings; ids without a row (the account's own, untouched) get one so they
 * keep their place. `bases` gives those rows a name.
 */
export async function saveHouseholdPlaylistOrder(
  householdId: number,
  ordered: string[],
  bases: Map<string, { name: string; imageUrl: string | null; trackCount: number | null }>,
): Promise<void> {
  await guarded(async () => {
    await db.transaction(async tx => {
      for (const [position, playlistId] of ordered.entries()) {
        const base = bases.get(playlistId);
        if (!base) continue;
        await tx.execute(sql`
          INSERT INTO household_playlists (household_id, playlist_id, added, name, image_url, track_count, songs_visible, position)
          VALUES (${householdId}, ${playlistId}, false, ${base.name}, ${base.imageUrl}, ${base.trackCount}, true, ${position})
          ON CONFLICT (household_id, playlist_id) DO UPDATE SET position = ${position}, updated_at = now()`);
      }
          });
  }, householdId);
}
