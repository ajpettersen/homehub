// Searching Spotify and turning a picked result into what to play, for the
// wall screen, the desktop player and voice. Read-only on the account: search
// and reading tracks need no extra scopes, and nothing here saves, follows or
// edits anything.
//
// Kid-safe by default: unless a household admin allows explicit music
// (lib/kioskMusicSettings.ts), songs Spotify marks explicit never show up, and
// albums, artists and playlists start as a list of their non-explicit songs
// instead of the whole thing. That can't cover everything: see
// `EXPLICIT_LIMITS` (Settings shows it). A song asked for by name that's
// explicit plays as Spotify's clean version of it, or not at all (findMusic),
// never a karaoke track, a cover or some other song in its place.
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
  /** The clean version of an explicit song that was asked for (findMusic), shown as "Clean". */
  clean?: boolean;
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

/**
 * One song in a search answer, explicit or not, in Spotify's order, with what
 * it takes to tell versions of a song apart. Server only: it holds the
 * explicit songs search leaves out, so it never goes to a screen.
 */
export interface SongEntry {
  result: MusicSearchResult;
  /** Spotify's flag; a song without it counts as explicit. */
  explicit: boolean;
  artistIds: string[];
  artistNames: string[];
  album: string;
}

/** Every playable song in a search answer, explicit ones included, in Spotify's order. */
export function parseSongs(body: unknown): SongEntry[] {
  const songs: SongEntry[] = [];
  for (const entry of items((body as { tracks?: unknown } | null)?.tracks)) {
    const raw = entry as Record<string, unknown> | null;
    const trackId = raw && id(raw);
    if (!raw || !trackId || raw.is_playable === false) continue;
    const explicit = raw.explicit !== false;
    const album = (raw.album ?? {}) as Record<string, unknown>;
    const artists = Array.isArray(raw.artists) ? raw.artists as Array<{ id?: unknown; name?: unknown } | null> : [];
    songs.push({
      result: { type: "track", id: trackId, name: text(raw.name) || "Untitled", subtitle: names(raw.artists), imageUrl: pickImage(album.images, 64), explicit },
      explicit,
      artistIds: artists.map(artist => (typeof artist?.id === "string" ? artist.id : "")),
      artistNames: artists.map(artist => text(artist?.name)),
      album: text(album.name),
    });
  }
  return songs;
}

interface SearchFound { results: MusicSearchResults; songs: SongEntry[] }
type SearchKinds = "all" | "track";

const searchCache = new Map<string, { at: number; found: SearchFound }>();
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
  return (await searchFound(householdId, query, "all", allowExplicit, config, store)).results;
}

/** One search (all kinds, or songs only), with every song kept for findMusic. Same limit and memory as searchMusic. */
async function searchFound(householdId: number, query: string, kinds: SearchKinds, allowExplicit: boolean, config: SpotifyAppConfig, store: SpotifyTokenStore): Promise<SearchFound> {
  const key = `${householdId}|${allowExplicit ? 1 : 0}|${kinds === "all" ? "a" : "t"}|${query.toLowerCase()}`;
  const now = Date.now();
  const cached = searchCache.get(key);
  if (cached && now - cached.at < SEARCH_FRESH_MS) return cached.found;

  const recent = (searchTimes.get(householdId) ?? []).filter(at => now - at < SEARCH_WINDOW_MS);
  if (recent.length >= MAX_SEARCHES_PER_WINDOW) {
    throw new SpotifyError("rate_limited", "Too many music searches", SEARCH_WINDOW_MS - (now - recent[0]));
  }
  searchTimes.set(householdId, [...recent, now]);

  const params = new URLSearchParams({ q: query, type: kinds === "all" ? "track,artist,album,playlist" : "track", limit: String(SEARCH_LIMIT) });
  const body = await spotifySession(householdId, config, store, "search").request("GET", `/search?${params}`);
  const accountId = allowExplicit || kinds !== "all" ? null : (await store.load(householdId).catch(() => null))?.spotifyUserId ?? null;
  const found = { results: parseSearchResults(body, allowExplicit, accountId), songs: parseSongs(body) };
  searchCache.set(key, { at: now, found });
  if (searchCache.size > 200) {
    for (const [k, entry] of searchCache) if (now - entry.at >= SEARCH_FRESH_MS) searchCache.delete(k);
    if (searchCache.size > 200) searchCache.delete(searchCache.keys().next().value!);
  }
  return found;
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

// ── a song asked for that's explicit: its clean version ────────────────────────
//
// Explicit music is off, so "play WAP" used to play whatever clean song ranked
// best: often a karaoke track or a cover, or nothing. Now, when the song asked
// for is explicit, Spotify's clean version of that same song is found and
// played (the owner's ask, 2026-12-22), and with none, nothing plays.

/** Version tags that don't make a different recording: "(Clean)", "- Radio Edit", "(feat. …)", "[Remastered 2011]". */
const SAME_SONG_TAG = /^(?:(?:super )?clean(?: version| edit| mix)?|explicit(?: version)?|(?:radio|single|album|main|original)(?: edit| version| mix)?|edit(?:ed)?(?: version)?|(?:feat|ft|featuring|with)\b.*|(?:\d{4} )?(?:digital(?:ly)? )?remaster(?:ed)?(?: \d{4})?(?: version)?)$/;

/**
 * Signs of a version that isn't the artist's own recording of the song:
 * karaoke, instrumentals, covers, tributes, live albums. Read in a name's
 * tags, the album's name and the artists' names, never a title's own words
 * (a song called "Tribute" is still that song).
 */
const LOOKALIKE = /\b(?:karaoke|instrumentals?|a ?cappella|acapella|originally performed|made famous|in the style of|as performed by|tributes?|covers?|backing tracks?|sing ?along|lullaby|lullabies|piano versions?|music box|8 bit|nightcore|remixes|unplugged|live (?:at|from|in|on))\b|\blive$/g;

/** Words that may surround a song's name when it's asked for ("bad guy by billie eilish", "the song wap"). */
const SAID_AROUND = new Set(["by", "from", "the", "a", "song", "track", "feat", "featuring", "ft", "and", "with", "clean", "version", "of", "radio", "edit", "please"]);

/** A song name's tags: what's in brackets and after " - ". */
function nameParts(name: string): { base: string; tags: string[] } {
  const tags: string[] = [];
  let base = name.replace(/\(([^)]*)\)|\[([^\]]*)\]/g, (_whole, round: string | undefined, square: string | undefined) => {
    tags.push(round ?? square ?? "");
    return " ";
  });
  const parts = base.split(/\s[-–—]\s/);
  base = parts[0];
  tags.push(...parts.slice(1));
  return { base, tags };
}

/**
 * What two names of the same song share: the name without case, punctuation
 * or tags that don't change the recording. Any other tag ("(Live)",
 * "(Acoustic)", "- Remix") stays, so those never pass for the song. Null
 * for a name with nothing left.
 */
export function songKey(name: string): string | null {
  const { base, tags } = nameParts(name);
  const title = plain(base);
  if (!title) return null;
  const kept = tags.map(plain).filter(tag => tag && !SAME_SONG_TAG.test(tag)).sort();
  return [title, ...kept].join(" | ");
}

/** A song's name to say: without "(Clean)", "(feat. …)", "- Radio Edit" and the like. */
export function songTitle(name: string): string {
  const parts = name
    .replace(/\s*\(([^)]*)\)|\s*\[([^\]]*)\]/g, (whole, round: string | undefined, square: string | undefined) => (SAME_SONG_TAG.test(plain(round ?? square ?? "")) ? "" : whole))
    .split(/\s[-–—]\s/);
  const title = [parts[0], ...parts.slice(1).filter(part => !SAME_SONG_TAG.test(plain(part)))].join(" - ").replace(/\s+/g, " ").trim();
  return title || name.trim();
}

function lookalikeWords(song: SongEntry): string[] {
  const where = [...nameParts(song.result.name).tags, song.album, ...song.artistNames].map(plain);
  return where.flatMap(part => part.match(LOOKALIKE) ?? []);
}

function sameMainArtist(a: SongEntry, b: SongEntry): boolean {
  if (a.artistIds[0] && b.artistIds[0]) return a.artistIds[0] === b.artistIds[0];
  const first = plain(a.artistNames[0] ?? "");
  return !!first && first === plain(b.artistNames[0] ?? "");
}

/**
 * Whether `candidate` is Spotify's clean version of the explicit song
 * `asked`: not explicit, the same song name once tags like "(Clean)" or
 * "(feat. …)" are set aside, the same main artist, and nothing that marks a
 * karaoke, instrumental, cover, tribute or live version that the asked-for
 * song doesn't have itself. When unsure, it isn't.
 */
export function isCleanVersionOf(candidate: SongEntry, asked: SongEntry): boolean {
  if (candidate.explicit || candidate.result.id === asked.result.id) return false;
  const key = songKey(candidate.result.name);
  if (!key || key !== songKey(asked.result.name)) return false;
  if (!sameMainArtist(candidate, asked)) return false;
  const theirs = lookalikeWords(asked);
  return lookalikeWords(candidate).every(word => theirs.includes(word));
}

/**
 * Whether this song's name was what was said: the name itself ("wap",
 * "shake it off"), or the name with its artists and words like "by" or "the
 * song" around it ("bad guy by billie eilish"). Not a mood or a few words
 * that happen to be in a title ("kids party hits").
 */
export function songNameSaid(query: string, song: SongEntry): boolean {
  const said = plain(query);
  const title = core(song.result.name);
  if (!said || !title) return false;
  if (said === title || said === plain(song.result.name) || noThe(said) === noThe(title)) return true;
  const padded = ` ${said} `;
  const at = padded.indexOf(` ${title} `);
  if (at < 0) return false;
  const rest = `${padded.slice(0, at)} ${padded.slice(at + title.length + 2)}`.split(" ").filter(Boolean);
  const artists = new Set(song.artistNames.flatMap(artist => plain(artist).split(" ")));
  return rest.every(word => SAID_AROUND.has(word) || artists.has(word));
}

/**
 * The explicit song that was asked for, if that's what happened: the best
 * match with explicit songs counted would be a song, and the first song
 * whose name was said (karaoke and covers aside) is explicit. Anything else
 * (an artist, album or playlist, a clean song, a mood) is left as before.
 */
export function askedExplicitSong(query: string, results: MusicSearchResults, songs: SongEntry[], prefer: MusicItemType | null = null): SongEntry | null {
  const pick = pickBestResult(query, { ...results, tracks: songs.map(song => song.result) }, prefer);
  if (pick?.type !== "track") return null;
  const asked = songs.find(song => songNameSaid(query, song) && lookalikeWords(song).length === 0);
  return asked?.explicit ? asked : null;
}

/** The one more search for a clean version: `track:"…" artist:"…"`. Null without a name and an artist. */
export function cleanVersionQuery(asked: SongEntry): string | null {
  const title = nameParts(asked.result.name).base.replace(/"/g, "").replace(/\s+/g, " ").trim().slice(0, 60);
  const artist = (asked.artistNames[0] ?? "").replace(/"/g, "").replace(/\s+/g, " ").trim().slice(0, 40);
  return title && artist ? `track:"${title}" artist:"${artist}"` : null;
}

/** found / none: an explicit song was asked for, and its clean version was or wasn't there. failed: couldn't look. */
export type CleanVersion = "found" | "none" | "failed" | "n/a";

export interface MusicFind {
  results: MusicSearchResults;
  /** What to play: the best match, or the asked-for song's clean version. Null with nothing that should play. */
  best: MusicSearchResult | null;
  cleanVersion: CleanVersion;
  /** With "found": the song's name and main artist, for "Playing the clean version of …". */
  song?: { title: string; artist: string };
  /** With "failed": why the clean version couldn't be looked for. */
  error?: SpotifyError;
}

/**
 * Search, then what to play, for voice and the Music tab's Top result. Like
 * pickBestResult, except when the song asked for is explicit and explicit
 * music is off: then its clean version, looked for in these results and
 * then with one more search (same limit and memory), or nothing. Never an
 * unrelated song, a karaoke track or a cover in its place.
 */
export async function findMusic(householdId: number, query: string, prefer: MusicItemType | null, allowExplicit: boolean, config: SpotifyAppConfig, store: SpotifyTokenStore): Promise<MusicFind> {
  const found = await searchFound(householdId, query, "all", allowExplicit, config, store);
  const { results } = found;
  const asked = allowExplicit ? null : askedExplicitSong(query, results, found.songs, prefer);
  if (!asked) return { results, best: pickBestResult(query, results, prefer), cleanVersion: "n/a" };
  let clean = found.songs.find(song => isCleanVersionOf(song, asked));
  const more = clean ? null : cleanVersionQuery(asked);
  if (more) {
    try {
      clean = (await searchFound(householdId, more, "track", false, config, store)).songs.find(song => isCleanVersionOf(song, asked));
    } catch (error) {
      return { results, best: null, cleanVersion: "failed", error: error instanceof SpotifyError ? error : new SpotifyError("unavailable", "Spotify search failed") };
    }
  }
  if (!clean) return { results, best: null, cleanVersion: "none" };
  return {
    results,
    best: { ...clean.result, clean: true },
    cleanVersion: "found",
    song: { title: songTitle(clean.result.name), artist: clean.artistNames[0] ?? "" },
  };
}
