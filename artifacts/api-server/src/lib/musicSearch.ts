// Searching Spotify and turning a picked result into what to play, for the
// wall screen, the desktop player and voice. Read-only on the account: search
// and reading tracks need no extra scopes, and nothing here saves, follows or
// edits anything.
//
// Kid-safe by default: unless a household admin allows explicit music
// (lib/kioskMusicSettings.ts), songs Spotify marks explicit never show up, and
// albums, artists and playlists start as a list of their non-explicit songs
// instead of the whole thing. That can't cover everything: see
// `EXPLICIT_LIMITS` (Settings shows it).
//
// Spotify's 2026 Web API limits shape this: search returns at most 10 per
// type, an artist's top tracks are gone (so an artist's songs come from a
// track search), and only the account's own playlists show their songs.

import { SpotifyError, pickImage, type SpotifyAppConfig, type SpotifyTokenStore, spotifySession } from "./spotifyClient";

export type MusicItemType = "track" | "artist" | "album" | "playlist";
export const MUSIC_ITEM_TYPES: readonly MusicItemType[] = ["track", "artist", "album", "playlist"];

export interface MusicSearchResult {
  type: MusicItemType;
  id: string;
  name: string;
  /** Artists for a song or album, the owner for a playlist, "Artist" for an artist. */
  subtitle: string;
  imageUrl: string | null;
  explicit: boolean;
}

export interface MusicSearchResults {
  tracks: MusicSearchResult[];
  artists: MusicSearchResult[];
  albums: MusicSearchResult[];
  playlists: MusicSearchResult[];
  /** How many songs were left out for being explicit. */
  hiddenExplicit: number;
}

export const EXPLICIT_LIMITS =
  "Songs Spotify marks explicit are left out of search, and albums, artists and playlists (the household's own too) play only their other songs. " +
  "Spotify doesn't let HomeHub look inside playlists made by others, so those don't show up in search and won't play while this is off. " +
  "Album and artist names and cover pictures in search results can't be checked. " +
  "When the music runs out, Spotify's Autoplay may keep going with similar songs, which HomeHub can't check: " +
  "to block explicit songs there too, turn off \"Allow explicit content\" in the Spotify account's settings.";

export const ITEM_ID = /^[A-Za-z0-9]{1,64}$/;
export const SEARCH_QUERY_MAX = 100;
const SEARCH_LIMIT = 10; // Spotify's most per type since February 2026
const MAX_URIS = 100;
const SEARCH_FRESH_MS = 2 * 60_000;
const SEARCH_WINDOW_MS = 60_000;
const MAX_SEARCHES_PER_WINDOW = 30;

/** Cleans up what someone typed or said. Null if there's nothing to search for. */
export function cleanSearchQuery(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const clean = value.replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, " ").replace(/\s+/g, " ").trim().slice(0, SEARCH_QUERY_MAX);
  return clean || null;
}

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function names(list: unknown): string {
  if (!Array.isArray(list)) return "";
  return list.map(entry => text((entry as { name?: unknown } | null)?.name)).filter(Boolean).join(", ");
}

function items(group: unknown): unknown[] {
  const list = (group as { items?: unknown } | null)?.items;
  return Array.isArray(list) ? list : [];
}

function id(raw: Record<string, unknown>): string | null {
  return typeof raw.id === "string" && ITEM_ID.test(raw.id) ? raw.id : null;
}

/**
 * Turns Spotify's search answer into results. Unless explicit music is
 * allowed, explicit songs are left out (a song without the flag counts as
 * explicit), and so are playlists other people made: their names and covers
 * are anyone's to write, and they couldn't be played anyway.
 */
export function parseSearchResults(body: unknown, allowExplicit: boolean, accountId: string | null = null): MusicSearchResults {
  const root = (body ?? {}) as Record<string, unknown>;
  const results: MusicSearchResults = { tracks: [], artists: [], albums: [], playlists: [], hiddenExplicit: 0 };
  for (const entry of items(root.tracks)) {
    const raw = entry as Record<string, unknown> | null;
    const trackId = raw && id(raw);
    if (!raw || !trackId || raw.is_playable === false) continue;
    const explicit = raw.explicit !== false;
    if (explicit && !allowExplicit) {
      results.hiddenExplicit += 1;
      continue;
    }
    const album = (raw.album ?? {}) as Record<string, unknown>;
    results.tracks.push({ type: "track", id: trackId, name: text(raw.name) || "Untitled", subtitle: names(raw.artists), imageUrl: pickImage(album.images, 64), explicit });
  }
  for (const entry of items(root.artists)) {
    const raw = entry as Record<string, unknown> | null;
    const artistId = raw && id(raw);
    if (!raw || !artistId) continue;
    results.artists.push({ type: "artist", id: artistId, name: text(raw.name) || "Unknown artist", subtitle: "Artist", imageUrl: pickImage(raw.images, 64), explicit: false });
  }
  for (const entry of items(root.albums)) {
    const raw = entry as Record<string, unknown> | null;
    const albumId = raw && id(raw);
    if (!raw || !albumId) continue;
    results.albums.push({ type: "album", id: albumId, name: text(raw.name) || "Untitled album", subtitle: names(raw.artists), imageUrl: pickImage(raw.images, 64), explicit: false });
  }
  for (const entry of items(root.playlists)) {
    // Spotify's playlist results can contain nulls.
    const raw = entry as Record<string, unknown> | null;
    const playlistId = raw && id(raw);
    if (!raw || !playlistId) continue;
    const ownerId = (raw.owner as { id?: unknown } | null)?.id;
    if (!allowExplicit && (!accountId || ownerId !== accountId)) continue;
    const owner = text((raw.owner as { display_name?: unknown } | null)?.display_name);
    results.playlists.push({ type: "playlist", id: playlistId, name: text(raw.name) || "Untitled playlist", subtitle: owner ? `Playlist · ${owner}` : "Playlist", imageUrl: pickImage(raw.images, 64), explicit: false });
  }
  return results;
}

const searchCache = new Map<string, { at: number; results: MusicSearchResults }>();
const searchTimes = new Map<number, number[]>();

export function forgetSearchCache(householdId?: number): void {
  if (householdId === undefined) {
    searchCache.clear();
    searchTimes.clear();
    return;
  }
  for (const key of searchCache.keys()) if (key.startsWith(`${householdId}|`)) searchCache.delete(key);
  searchTimes.delete(householdId);
}

/**
 * Searches Spotify for songs, artists, albums and playlists. Limited per
 * household (shared by the wall screen, the desktop player and voice), and
 * the same search is answered from memory for two minutes.
 */
export async function searchMusic(householdId: number, query: string, allowExplicit: boolean, config: SpotifyAppConfig, store: SpotifyTokenStore): Promise<MusicSearchResults> {
  const key = `${householdId}|${allowExplicit ? 1 : 0}|${query.toLowerCase()}`;
  const now = Date.now();
  const cached = searchCache.get(key);
  if (cached && now - cached.at < SEARCH_FRESH_MS) return cached.results;

  const recent = (searchTimes.get(householdId) ?? []).filter(at => now - at < SEARCH_WINDOW_MS);
  if (recent.length >= MAX_SEARCHES_PER_WINDOW) {
    throw new SpotifyError("rate_limited", "Too many music searches", SEARCH_WINDOW_MS - (now - recent[0]));
  }
  searchTimes.set(householdId, [...recent, now]);

  const params = new URLSearchParams({ q: query, type: "track,artist,album,playlist", limit: String(SEARCH_LIMIT) });
  const body = await spotifySession(householdId, config, store).request("GET", `/search?${params}`);
  const accountId = allowExplicit ? null : (await store.load(householdId).catch(() => null))?.spotifyUserId ?? null;
  const results = parseSearchResults(body, allowExplicit, accountId);
  searchCache.set(key, { at: now, results });
  if (searchCache.size > 200) {
    for (const [k, entry] of searchCache) if (now - entry.at >= SEARCH_FRESH_MS) searchCache.delete(k);
    if (searchCache.size > 200) searchCache.delete(searchCache.keys().next().value!);
  }
  return results;
}

// ── playing a picked result ────────────────────────────────────────────────────

export interface MusicItemRef { type: MusicItemType; id: string }
export type PlayBody = { uris: string[] } | { context_uri: string; offset?: { position: number } };

type Requester = { request(method: string, path: string, body?: unknown): Promise<unknown> };

/** A playable track's URI, or null if it's explicit and that's not allowed (or it isn't a playable song). */
function cleanTrackUri(raw: unknown, allowExplicit: boolean, stats: { explicit: number }): string | null {
  const track = raw as Record<string, unknown> | null;
  if (!track || track.is_local === true || track.is_playable === false) return null;
  if (track.type !== undefined && track.type !== "track") return null;
  const trackId = id(track);
  if (!trackId) return null;
  // A song without the flag counts as explicit: kid-safe if Spotify ever drops the field.
  if (track.explicit !== false && !allowExplicit) {
    stats.explicit += 1;
    return null;
  }
  return `spotify:track:${trackId}`;
}

function notFound(error: unknown): never {
  // A 404 on an item (not a speaker) means Spotify doesn't have it.
  if (error instanceof SpotifyError && error.problem === "unavailable" && /404|not found|non existing|invalid/i.test(error.message)) {
    throw new SpotifyError("not_found", error.message);
  }
  throw error;
}

function uniqueUris(uris: string[]): string[] {
  return [...new Set(uris)].slice(0, MAX_URIS);
}

function cleanOrRefuse(uris: string[], stats: { explicit: number }): PlayBody {
  const list = uniqueUris(uris);
  if (list.length > 0) return { uris: list };
  throw stats.explicit > 0
    ? new SpotifyError("explicit", "Everything there is marked explicit")
    : new SpotifyError("not_found", "Nothing playable there");
}

/**
 * What to send to Spotify's play endpoint for a picked result. With explicit
 * music allowed, that's the item itself. Otherwise it's a list of the item's
 * non-explicit songs, read fresh from Spotify (the screen's word that a
 * result was clean is never trusted).
 */
export async function playBodyFor(item: MusicItemRef, allowExplicit: boolean, session: Requester, { artistAsTracks = false } = {}): Promise<PlayBody> {
  const stats = { explicit: 0 };
  switch (item.type) {
    case "track": {
      if (allowExplicit) return { uris: [`spotify:track:${item.id}`] };
      const track = await session.request("GET", `/tracks/${item.id}`).catch(notFound);
      const uri = cleanTrackUri(track, false, stats);
      if (uri) return { uris: [uri] };
      throw stats.explicit ? new SpotifyError("explicit", "That song is marked explicit") : new SpotifyError("not_found", "That song can't be played");
    }
    case "album": {
      if (allowExplicit) return { context_uri: `spotify:album:${item.id}` };
      const uris: string[] = [];
      for (let offset = 0; offset < MAX_URIS; offset += 50) {
        const page = await session.request("GET", `/albums/${item.id}/tracks?limit=50&offset=${offset}`).catch(notFound);
        const list = items(page);
        for (const raw of list) {
          const uri = cleanTrackUri(raw, false, stats);
          if (uri) uris.push(uri);
        }
        const total = (page as { total?: unknown } | null)?.total;
        if (list.length < 50 || typeof total !== "number" || offset + 50 >= total) break;
      }
      return cleanOrRefuse(uris, stats);
    }
    case "artist": {
      // A Sonos speaker can't queue an artist (the wall screen's Sonos relay): it gets their songs as a list.
      if (allowExplicit && !artistAsTracks) return { context_uri: `spotify:artist:${item.id}` };
      // An artist's top tracks aren't available anymore: search their songs by name.
      const artist = await session.request("GET", `/artists/${item.id}`).catch(notFound) as Record<string, unknown> | null;
      const name = text(artist?.name).replace(/"/g, "");
      if (!name) throw new SpotifyError("not_found", "Unknown artist");
      const uris: string[] = [];
      for (const offset of [0, SEARCH_LIMIT, SEARCH_LIMIT * 2]) {
        const params = new URLSearchParams({ q: `artist:"${name}"`, type: "track", limit: String(SEARCH_LIMIT), offset: String(offset) });
        const page = await session.request("GET", `/search?${params}`);
        const list = items((page as { tracks?: unknown } | null)?.tracks);
        for (const raw of list) {
          const track = raw as { artists?: unknown } | null;
          const byThem = Array.isArray(track?.artists) && track.artists.some(entry => (entry as { id?: unknown } | null)?.id === item.id);
          if (!byThem) continue;
          const uri = cleanTrackUri(raw, allowExplicit, stats);
          if (uri) uris.push(uri);
        }
        if (list.length < SEARCH_LIMIT) break;
      }
      return cleanOrRefuse(uris, stats);
    }
    case "playlist": {
      if (allowExplicit) return { context_uri: `spotify:playlist:${item.id}` };
      // Only the account's own playlists show their songs; others can't be checked.
      const uris: string[] = [];
      for (let offset = 0; offset < MAX_URIS; offset += 50) {
        let page: unknown;
        try {
          page = await session.request("GET", `/playlists/${item.id}/items?limit=50&offset=${offset}`);
        } catch (error) {
          const hidden = error instanceof SpotifyError
            && (error.problem === "restricted" || (error.problem === "unavailable" && /404|not found/i.test(error.message)));
          if (hidden) {
            throw new SpotifyError("cant_filter", error.message);
          }
          throw error;
        }
        const raw = (page as { items?: unknown } | null)?.items;
        if (!Array.isArray(raw)) throw new SpotifyError("cant_filter", "Spotify didn't show the playlist's songs");
        for (const entry of raw) {
          const wrapper = entry as { item?: unknown; track?: unknown } | null;
          const uri = cleanTrackUri(wrapper?.item ?? wrapper?.track, false, stats);
          if (uri) uris.push(uri);
        }
        const total = (page as { total?: unknown } | null)?.total;
        if (raw.length < 50 || typeof total !== "number" || offset + 50 >= total) break;
      }
      return cleanOrRefuse(uris, stats);
    }
  }
}

// ── voice: picking the best result ─────────────────────────────────────────────

function plain(value: string): string {
  return value.toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "")
    .replace(/&/g, " and ").replace(/[^a-z0-9 ]+/g, " ").replace(/\s+/g, " ").trim();
}

function noThe(value: string): string {
  return value.replace(/^the /, "");
}

/** The name without "(Taylor's Version)", "[Remastered]" or " - Live". */
function core(value: string): string {
  return plain(value.replace(/\([^)]*\)|\[[^\]]*\]|\s-\s.*$/g, " "));
}

/**
 * Picks what to play for something said out loud. With a kind asked for
 * ("the album…", "songs by…"), the top result of that kind. Otherwise an
 * exact name wins (artist, then song, album, playlist), then the top song.
 */
export function pickBestResult(query: string, results: MusicSearchResults, prefer: MusicItemType | null = null): MusicSearchResult | null {
  const byType: Record<MusicItemType, MusicSearchResult[]> = {
    track: results.tracks, artist: results.artists, album: results.albums, playlist: results.playlists,
  };
  if (prefer) return byType[prefer][0] ?? null;
  const said = plain(query);
  const order: MusicItemType[] = ["artist", "track", "album", "playlist"];
  for (const type of order) {
    // "the beatles" or "beatles" for The Beatles (a leading "the" is often dropped when said).
    const exact = byType[type].find(result => plain(result.name) === said || core(result.name) === said || noThe(plain(result.name)) === noThe(said));
    if (exact) return exact;
  }
  // "Shake It Off Taylor Swift": a song whose name and artist were both said.
  const songAndArtist = results.tracks.find(track => {
    const name = core(track.name);
    return name && said.includes(name) && plain(track.subtitle).split(" ").some(word => word.length > 2 && said.includes(word));
  });
  if (songAndArtist) return songAndArtist;
  // "Moana soundtrack" → "Moana (Original Motion Picture Soundtrack)": every word said is in the name.
  const words = said.split(" ").filter(Boolean);
  for (const type of ["album", "artist", "playlist"] as const) {
    const covers = byType[type].find(result => {
      const name = plain(result.name);
      return name.startsWith(said) || (words.length > 1 && words.every(word => name.split(" ").includes(word)));
    });
    if (covers) return covers;
  }
  return results.tracks[0] ?? results.albums[0] ?? results.artists[0] ?? results.playlists[0] ?? null;
}
