// What the wall screen's Music tab can see and do, on top of spotifyClient.
// Only playback: nothing here follows, saves, edits playlists or changes the
// Spotify account, because /api/kiosk/* has no sign-in.

import { rememberSpotifySpeakers } from "./spotifySpeakerMemory";
import {
  SpotifyError,
  parsePlayer,
  parsePlaylists,
  parseSpeakers,
  spotifySession,
  type MusicNowPlaying,
  type MusicPlaylist,
  type MusicSpeaker,
  type SpotifyAppConfig,
  type SpotifyTokenStore,
} from "./spotifyClient";
import { noteVoiceNames } from "./voiceVocabulary";
import { getHouseholdPlaylists, mergeHouseholdPlaylists } from "./householdPlaylists";
import { getPlaylistPeople } from "./playlistTags";
import { ITEM_ID, MUSIC_ITEM_TYPES, playBodyFor, type MusicItemRef, type MusicItemType, type PlayBody } from "./musicSearch";

const PLAYER_FRESH_MS = 2_500;
const PLAYLISTS_FRESH_MS = 10 * 60_000;
const PLAYLIST_LIMIT = 12;
const COMMAND_WINDOW_MS = 60_000;
const MAX_COMMANDS_PER_WINDOW = 40;

export type MusicCommand =
  | { kind: "play"; playlistId: string | null; deviceId: string | null }
  // A search result: any song, album, artist or playlist (lib/musicSearch.ts).
  | { kind: "play_item"; item: MusicItemRef; deviceId: string | null }
  | { kind: "pause" }
  | { kind: "next" }
  | { kind: "previous" }
  | { kind: "volume"; percent: number }
  // Voice only ("shuffle"): Spotify's shuffle for what's playing. Playback state, not the account.
  | { kind: "shuffle"; on: boolean }
  | { kind: "transfer"; deviceId: string };

const ID = /^[A-Za-z0-9_-]{1,128}$/;
const PLAYLIST_ID = /^[A-Za-z0-9]{1,64}$/;

function optionalId(value: unknown, pattern: RegExp): string | null | undefined {
  if (value === undefined || value === null || value === "") return null;
  return typeof value === "string" && pattern.test(value) ? value : undefined;
}

/** Validates a command from the screen. Null means "bad request". */
export function parseMusicCommand(action: string, body: unknown): MusicCommand | null {
  const input = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
  switch (action) {
    case "play": {
      const playlistId = optionalId(input.playlistId, PLAYLIST_ID);
      const deviceId = optionalId(input.deviceId, ID);
      if (playlistId === undefined || deviceId === undefined) return null;
      return { kind: "play", playlistId, deviceId };
    }
    case "play-item": {
      const type = input.type;
      const itemId = input.id;
      const deviceId = optionalId(input.deviceId, ID);
      if (!MUSIC_ITEM_TYPES.includes(type as MusicItemType) || typeof itemId !== "string" || !ITEM_ID.test(itemId) || deviceId === undefined) return null;
      return { kind: "play_item", item: { type: type as MusicItemType, id: itemId }, deviceId };
    }
    case "pause":
    case "next":
    case "previous":
      return { kind: action };
    case "volume": {
      const percent = input.percent;
      if (typeof percent !== "number" || !Number.isFinite(percent)) return null;
      return { kind: "volume", percent: Math.max(0, Math.min(100, Math.round(percent))) };
    }
    case "transfer": {
      const deviceId = optionalId(input.deviceId, ID);
      return deviceId ? { kind: "transfer", deviceId } : null;
    }
    default:
      return null;
  }
}

/** Most Sonos rooms one "play here" may name (lib/kioskSonos.ts's MAX_PLACE_ROOMS). */
const MAX_ROOM_IDS = 32;
/** Sonos player ids, as lib/sonosClient.ts's SONOS_ID. */
const ROOM_ID = /^(?!\.+$)[A-Za-z0-9_:.\-]{1,64}$/;

/**
 * Optional `roomIds` on play and play-item: Sonos rooms to play on (Spotify
 * is started on them first). Null when there are none, undefined when malformed.
 */
export function parsePlaceRooms(body: unknown): string[] | null | undefined {
  const value = (body && typeof body === "object" ? body as Record<string, unknown> : {}).roomIds;
  if (value === undefined || value === null) return null;
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_ROOM_IDS) return undefined;
  if (!value.every(id => typeof id === "string" && ROOM_ID.test(id))) return undefined;
  return [...new Set(value as string[])];
}

export interface MusicState {
  nowPlaying: MusicNowPlaying | null;
  speakers: MusicSpeaker[];
  playlists: MusicPlaylist[];
}

const playerCache = new Map<number, { at: number; value: Promise<Pick<MusicState, "nowPlaying" | "speakers">> }>();
const playlistCache = new Map<number, { at: number; playlists: MusicPlaylist[] }>();
const commandTimes = new Map<number, number[]>();
/** What a picked result plays, remembered briefly so tapping it again doesn't re-read it from Spotify. */
const playBodyCache = new Map<string, { at: number; body: PlayBody }>();
const PLAY_BODY_FRESH_MS = 2 * 60_000;

async function cachedPlayBody(householdId: number, item: MusicItemRef, allowExplicit: boolean, session: ReturnType<typeof spotifySession>, artistAsTracks = false): Promise<PlayBody> {
  const key = `${householdId}|${allowExplicit ? 1 : 0}${artistAsTracks ? "t" : ""}|${item.type}:${item.id}`;
  const now = Date.now();
  const cached = playBodyCache.get(key);
  if (cached && now - cached.at < PLAY_BODY_FRESH_MS) return cached.body;
  const body = await playBodyFor(item, allowExplicit, session, { artistAsTracks });
  playBodyCache.set(key, { at: now, body });
  if (playBodyCache.size > 300) {
    for (const [k, entry] of playBodyCache) if (now - entry.at >= PLAY_BODY_FRESH_MS) playBodyCache.delete(k);
    if (playBodyCache.size > 300) playBodyCache.delete(playBodyCache.keys().next().value!);
  }
  return body;
}

/** Bumped whenever the list is forgotten, so a read already under way can't put the old list back. */
const playlistGeneration = new Map<number, number>();
const bumpPlaylists = (householdId: number) => playlistGeneration.set(householdId, (playlistGeneration.get(householdId) ?? 0) + 1);

/** Settings changed the household's playlists (added, named, tagged): the next look reads them again. */
export function forgetPlaylistList(householdId: number): void {
  bumpPlaylists(householdId);
  playlistCache.delete(householdId);
}

export function forgetMusicCache(householdId: number): void {
  bumpPlaylists(householdId);
  playerCache.delete(householdId);
  playlistCache.delete(householdId);
  commandTimes.delete(householdId);
  for (const key of playBodyCache.keys()) if (key.startsWith(`${householdId}|`)) playBodyCache.delete(key);
}

async function loadPlaylists(householdId: number, config: SpotifyAppConfig, store: SpotifyTokenStore): Promise<MusicPlaylist[]> {
  const cached = playlistCache.get(householdId);
  if (cached && Date.now() - cached.at < PLAYLISTS_FRESH_MS) return cached.playlists;
  const generation = playlistGeneration.get(householdId) ?? 0;
  try {
    const body = await spotifySession(householdId, config, store).request("GET", `/me/playlists?limit=${PLAYLIST_LIMIT * 2}`);
    // Plus the ones a parent added by link, with spoken names and whose each is (Settings → Music → Playlists).
    const [rows, people] = await Promise.all([getHouseholdPlaylists(householdId), getPlaylistPeople(householdId)]);
    const playlists = mergeHouseholdPlaylists(parsePlaylists(body, PLAYLIST_LIMIT), rows, people);
    if ((playlistGeneration.get(householdId) ?? 0) === generation) playlistCache.set(householdId, { at: Date.now(), playlists });
    return playlists;
  } catch (error) {
    // Playlists are a nice-to-have; keep showing the last list we had.
    if (cached) return cached.playlists;
    throw error;
  }
}

/**
 * What the Music tab shows. Never throws: a Spotify problem comes back as
 * `error`, alongside whatever is still worth showing (the last playlists).
 */
export async function getMusicState(householdId: number, config: SpotifyAppConfig, store: SpotifyTokenStore): Promise<MusicState & { error: SpotifyError | null }> {
  let cached = playerCache.get(householdId);
  if (!cached || Date.now() - cached.at > PLAYER_FRESH_MS) {
    const session = spotifySession(householdId, config, store);
    const value = (async () => {
      // Sequential, not parallel: the first call may refresh the token, and the second then reuses it.
      const player = parsePlayer(await session.request("GET", "/me/player?additional_types=episode"));
      const speakers = parseSpeakers(await session.request("GET", "/me/player/devices"));
      // Each speaker's Spotify id, for when a Sonos room later drops out of this list (lib/spotifySpeakerMemory.ts).
      rememberSpotifySpeakers(householdId, speakers);
      return { nowPlaying: player, speakers };
    })();
    cached = { at: Date.now(), value };
    playerCache.set(householdId, cached);
    value.catch(() => { if (playerCache.get(householdId) === cached) playerCache.delete(householdId); });
  }
  try {
    const { nowPlaying, speakers } = await cached.value;
    const playlists = await loadPlaylists(householdId, config, store).catch(() => []);
    // Words for the next voice transcription to expect (lib/voiceVocabulary.ts).
    noteVoiceNames(householdId, "speakers", speakers.map(speaker => speaker.name));
    if (playlists.length) noteVoiceNames(householdId, "playlists", playlists.flatMap(playlist => [playlist.name, ...(playlist.aliases ?? [])]));
    return { nowPlaying, speakers, playlists, error: null };
  } catch (err) {
    const error = err instanceof SpotifyError ? err : new SpotifyError("unavailable", err instanceof Error ? err.message : "Spotify request failed");
    // Don't call Spotify again while it's failing; the last list we had is still useful.
    return { nowPlaying: null, speakers: [], playlists: playlistCache.get(householdId)?.playlists ?? [], error };
  }
}

/**
 * Checks a play command without playing it: the command limit has room, the
 * playlist is one of the household's, and the item may play under the
 * explicit setting (its play body is then cached for runMusicCommand). Run
 * before anything else changes for it, like regrouping Sonos rooms.
 */
export async function precheckMusicCommand(householdId: number, command: MusicCommand, config: SpotifyAppConfig, store: SpotifyTokenStore, allowExplicit = false): Promise<void> {
  const now = Date.now();
  const recent = (commandTimes.get(householdId) ?? []).filter(at => now - at < COMMAND_WINDOW_MS);
  if (recent.length >= MAX_COMMANDS_PER_WINDOW) {
    throw new SpotifyError("rate_limited", "Too many music commands from the wall screen", COMMAND_WINDOW_MS - (now - recent[0]));
  }
  const session = spotifySession(householdId, config, store);
  if (command.kind === "play" && command.playlistId) {
    const playlists = await loadPlaylists(householdId, config, store);
    if (!playlists.some(playlist => playlist.id === command.playlistId)) {
      throw new SpotifyError("unknown_playlist", "That playlist isn't one of the household's");
    }
    if (!allowExplicit) await cachedPlayBody(householdId, { type: "playlist", id: command.playlistId }, false, session);
  }
  if (command.kind === "play_item") await cachedPlayBody(householdId, command.item, allowExplicit, session);
}

/**
 * What a play means as Spotify links, for the wall screen's Sonos relay, which
 * hands them to the speaker itself (lib/sonosRelay.ts) instead of asking
 * Spotify to play: the same command limit, household playlist allow-list and
 * explicit filter as runMusicCommand. An artist becomes a list of their songs.
 */
export async function spotifyLinksFor(householdId: number, command: RoomPlay, config: SpotifyAppConfig, store: SpotifyTokenStore, allowExplicit = false): Promise<string[]> {
  const now = Date.now();
  const recent = (commandTimes.get(householdId) ?? []).filter(at => now - at < COMMAND_WINDOW_MS);
  if (recent.length >= MAX_COMMANDS_PER_WINDOW) {
    throw new SpotifyError("rate_limited", "Too many music commands from the wall screen", COMMAND_WINDOW_MS - (now - recent[0]));
  }
  commandTimes.set(householdId, [...recent, now]);
  const session = spotifySession(householdId, config, store);
  let body: PlayBody;
  if (command.kind === "play") {
    // Resume isn't a thing a speaker's queue can do from nothing: a play here always names a playlist.
    if (!command.playlistId) throw new SpotifyError("not_found", "Nothing to play");
    const playlists = await loadPlaylists(householdId, config, store);
    if (!playlists.some(playlist => playlist.id === command.playlistId)) {
      throw new SpotifyError("unknown_playlist", "That playlist isn't one of the household's");
    }
    body = allowExplicit ? { context_uri: `spotify:playlist:${command.playlistId}` } : await cachedPlayBody(householdId, { type: "playlist", id: command.playlistId }, false, session);
  } else {
    if (command.item.type === "artist") commandTimes.set(householdId, [...(commandTimes.get(householdId) ?? []), now, now, now]);
    body = await cachedPlayBody(householdId, command.item, allowExplicit, session, true);
  }
  return "uris" in body ? body.uris : [body.context_uri];
}

type RoomPlay = Extract<MusicCommand, { kind: "play" | "play_item" }>;

/**
 * Sends one command to Spotify. Throws SpotifyError with a problem the screen
 * can explain. `allowExplicit` is the household's setting (off unless an admin
 * turned it on); it matters for search results (`play_item`) and playlists.
 */
export async function runMusicCommand(householdId: number, command: MusicCommand, config: SpotifyAppConfig, store: SpotifyTokenStore, allowExplicit = false): Promise<void> {
  const now = Date.now();
  const recent = (commandTimes.get(householdId) ?? []).filter(at => now - at < COMMAND_WINDOW_MS);
  if (recent.length >= MAX_COMMANDS_PER_WINDOW) {
    throw new SpotifyError("rate_limited", "Too many music commands from the wall screen", COMMAND_WINDOW_MS - (now - recent[0]));
  }
  commandTimes.set(householdId, [...recent, now]);

  const session = spotifySession(householdId, config, store);
  switch (command.kind) {
    case "play": {
      let body: PlayBody | undefined;
      if (command.playlistId) {
        // Only the household's own playlists, as listed on the screen.
        const playlists = await loadPlaylists(householdId, config, store);
        if (!playlists.some(playlist => playlist.id === command.playlistId)) {
          throw new SpotifyError("unknown_playlist", "That playlist isn't one of the household's");
        }
        body = { context_uri: `spotify:playlist:${command.playlistId}` };
        // Explicit music off: the household's own playlists play without their explicit songs too.
        if (!allowExplicit) body = await cachedPlayBody(householdId, { type: "playlist", id: command.playlistId }, false, session);
      }
      const query = command.deviceId ? `?device_id=${encodeURIComponent(command.deviceId)}` : "";
      await session.request("PUT", `/me/player/play${query}`, body);
      break;
    }
    case "play_item": {
      // Filtering an artist reads several pages of their songs: count those too.
      if (!allowExplicit && command.item.type === "artist") commandTimes.set(householdId, [...(commandTimes.get(householdId) ?? []), now, now, now]);
      const body = await cachedPlayBody(householdId, command.item, allowExplicit, session);
      const query = command.deviceId ? `?device_id=${encodeURIComponent(command.deviceId)}` : "";
      await session.request("PUT", `/me/player/play${query}`, body);
      break;
    }
    case "pause":
      await session.request("PUT", "/me/player/pause");
      break;
    case "next":
      await session.request("POST", "/me/player/next");
      break;
    case "previous":
      await session.request("POST", "/me/player/previous");
      break;
    case "volume":
      await session.request("PUT", `/me/player/volume?volume_percent=${command.percent}`);
      break;
    case "transfer":
      await session.request("PUT", "/me/player", { device_ids: [command.deviceId], play: true });
      break;
    case "shuffle":
      await session.request("PUT", `/me/player/shuffle?state=${command.on ? "true" : "false"}`);
      break;
  }
  // The next look at the player should show the change, not a cached copy.
  playerCache.delete(householdId);
}
