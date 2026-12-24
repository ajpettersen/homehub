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
import { heldSpotifyNow, holdSpotifyPlayback } from "./playbackHold";
import { getHouseholdPlaylists, mergeHouseholdPlaylists } from "./householdPlaylists";
import { getPlaylistPeople } from "./playlistTags";
import { ITEM_ID, MUSIC_ITEM_TYPES, playBodyFor, type MusicItemRef, type MusicItemType, type PlayBody } from "./musicSearch";

const PLAYER_FRESH_MS = 2_500;
const PLAYLISTS_FRESH_MS = 10 * 60_000;
const PLAYLIST_LIMIT = 12;
const COMMAND_WINDOW_MS = 60_000;
const MAX_COMMANDS_PER_WINDOW = 40;

export type MusicCommand =
  // `shuffle`: "shuffle play", the songs in a random order and shuffle left on.
  | { kind: "play"; playlistId: string | null; deviceId: string | null; shuffle?: boolean }
  // A search result: any song, album, artist or playlist (lib/musicSearch.ts).
  | { kind: "play_item"; item: MusicItemRef; deviceId: string | null; shuffle?: boolean }
  // `onDevice`: only on that speaker (Spotify's device_id), for a screen that may control only its own place
  // (the gym screen, lib/gymMusic.ts). Without it, whatever Spotify is playing on.
  | { kind: "pause"; onDevice?: string }
  | { kind: "next"; onDevice?: string }
  | { kind: "previous"; onDevice?: string }
  | { kind: "volume"; percent: number; onDevice?: string }
  // Spotify's shuffle and repeat for what's playing. Playback state, not the account.
  | { kind: "shuffle"; on: boolean; onDevice?: string }
  | { kind: "repeat"; mode: "off" | "all" | "one"; onDevice?: string }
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
      return input.shuffle === true && playlistId ? { kind: "play", playlistId, deviceId, shuffle: true } : { kind: "play", playlistId, deviceId };
    }
    case "play-item": {
      const type = input.type;
      const itemId = input.id;
      const deviceId = optionalId(input.deviceId, ID);
      if (!MUSIC_ITEM_TYPES.includes(type as MusicItemType) || typeof itemId !== "string" || !ITEM_ID.test(itemId) || deviceId === undefined) return null;
      const item = { type: type as MusicItemType, id: itemId };
      return input.shuffle === true && type !== "track" ? { kind: "play_item", item, deviceId, shuffle: true } : { kind: "play_item", item, deviceId };
    }
    case "pause":
    case "next":
    case "previous":
      return { kind: action };
    case "shuffle":
      return typeof input.on === "boolean" ? { kind: "shuffle", on: input.on } : null;
    case "repeat":
      return input.mode === "off" || input.mode === "all" || input.mode === "one" ? { kind: "repeat", mode: input.mode } : null;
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

/** Drops only what's-playing's short cache, so the next look asks Spotify. */
export function forgetPlayerCache(householdId: number): void {
  playerCache.delete(householdId);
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
    // A Pause or Play that just worked here stays shown for a few seconds: Spotify takes a moment to notice its own
    // pause, and its answer from before would flip the Music tab back (lib/playbackHold.ts).
    return { nowPlaying: heldSpotifyNow(householdId, nowPlaying), speakers, playlists, error: null };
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
  return "uris" in body ? (command.shuffle ? shuffled(body.uris) : body.uris) : [body.context_uri];
}

/** A shuffled copy (Fisher–Yates); the cached play body itself is never reordered. */
export function shuffled<T>(items: readonly T[]): T[] {
  const copy = [...items];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

/** A play body for "shuffle play": a list in random order, or a playlist starting at a random song. */
function shuffledBody(body: PlayBody | undefined, trackCount: number | null): PlayBody | undefined {
  if (!body) return body;
  if ("uris" in body) return { ...body, uris: shuffled(body.uris) };
  if (trackCount && trackCount > 1) return { ...body, offset: { position: Math.floor(Math.random() * Math.min(trackCount, 10_000)) } };
  return body;
}

type RoomPlay = Extract<MusicCommand, { kind: "play" | "play_item" }>;

/** After a shuffle play: Spotify's shuffle on too, so what comes next stays random. Best effort: the music already plays. */
async function shuffleOn(session: ReturnType<typeof spotifySession>, deviceId: string | null): Promise<void> {
  const device = deviceId ? `&device_id=${encodeURIComponent(deviceId)}` : "";
  await session.request("PUT", `/me/player/shuffle?state=true${device}`).catch(() => undefined);
}

/**
 * Sends one command to Spotify. Throws SpotifyError with a problem the screen
 * can explain. `allowExplicit` is the household's setting (off unless an admin
 * turned it on); it matters for search results (`play_item`) and playlists.
 */
/** How long a speaker gets to take over before the play is sent again. */
export const PLAY_RETRY = { gapMs: 700 };

/**
 * Starts music on a speaker. Spotify answers 404 "no active device" when the speaker has dropped off its
 * active list (idle a while, or just woken): make it the active one, wait a moment, and play once more.
 * A speaker Spotify can't reach at all stays a "speaker_asleep" refusal, said plainly.
 */
async function playOn(householdId: number, session: { request: (method: string, path: string, body?: unknown) => Promise<unknown> }, deviceId: string | null | undefined, body: unknown): Promise<void> {
  const query = deviceId ? `?device_id=${encodeURIComponent(deviceId)}` : "";
  try {
    await session.request("PUT", `/me/player/play${query}`, body);
  } catch (error) {
    if (!(error instanceof SpotifyError) || error.problem !== "no_device") throw error;
    // No speaker named (the screen's current speaker, or a plain Play): the one Spotify last showed, paused.
    const target = deviceId ?? (await playerCache.get(householdId)?.value.catch(() => null))?.nowPlaying?.speaker?.id ?? null;
    if (!target) throw error;
    // The wake and second play cost a command of their own, so a made-up speaker can't double the calls.
    takeCommandSlot(householdId);
    const again = `?device_id=${encodeURIComponent(target)}`;
    try {
      await session.request("PUT", "/me/player", { device_ids: [target], play: false });
      await new Promise(resolve => setTimeout(resolve, PLAY_RETRY.gapMs));
      await session.request("PUT", `/me/player/play${again}`, body);
    } catch (again) {
      if (again instanceof SpotifyError && again.problem === "no_device") throw new SpotifyError("speaker_asleep", again.message);
      throw again;
    }
  }
}

/** One of the wall screen's music commands a minute; throws rate_limited past the limit. */
function takeCommandSlot(householdId: number): void {
  const now = Date.now();
  const recent = (commandTimes.get(householdId) ?? []).filter(at => now - at < COMMAND_WINDOW_MS);
  if (recent.length >= MAX_COMMANDS_PER_WINDOW) {
    throw new SpotifyError("rate_limited", "Too many music commands from the wall screen", COMMAND_WINDOW_MS - (now - recent[0]));
  }
  commandTimes.set(householdId, [...recent, now]);
}

/** Spotify's `device_id` for a command aimed at one speaker only, or nothing. */
function onDevice(deviceId: string | undefined, separator: "?" | "&"): string {
  return deviceId ? `${separator}device_id=${encodeURIComponent(deviceId)}` : "";
}

export async function runMusicCommand(householdId: number, command: MusicCommand, config: SpotifyAppConfig, store: SpotifyTokenStore, allowExplicit = false): Promise<void> {
  takeCommandSlot(householdId);
  const now = Date.now();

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
        if (command.shuffle) body = shuffledBody(body, playlists.find(playlist => playlist.id === command.playlistId)?.trackCount ?? null);
      }
      await playOn(householdId, session, command.deviceId, body);
      if (command.shuffle) await shuffleOn(session, command.deviceId);
      break;
    }
    case "play_item": {
      // Filtering an artist reads several pages of their songs: count those too.
      if (!allowExplicit && command.item.type === "artist") commandTimes.set(householdId, [...(commandTimes.get(householdId) ?? []), now, now, now]);
      const cached = await cachedPlayBody(householdId, command.item, allowExplicit, session);
      const body = command.shuffle ? shuffledBody(cached, null) ?? cached : cached;
      await playOn(householdId, session, command.deviceId, body);
      if (command.shuffle) await shuffleOn(session, command.deviceId);
      break;
    }
    case "pause":
      await session.request("PUT", `/me/player/pause${onDevice(command.onDevice, "?")}`);
      break;
    case "next":
      await session.request("POST", `/me/player/next${onDevice(command.onDevice, "?")}`);
      break;
    case "previous":
      await session.request("POST", `/me/player/previous${onDevice(command.onDevice, "?")}`);
      break;
    case "volume":
      await session.request("PUT", `/me/player/volume?volume_percent=${command.percent}${onDevice(command.onDevice, "&")}`);
      break;
    case "transfer":
      await session.request("PUT", "/me/player", { device_ids: [command.deviceId], play: true });
      break;
    case "shuffle":
      await session.request("PUT", `/me/player/shuffle?state=${command.on ? "true" : "false"}${onDevice(command.onDevice, "&")}`);
      break;
    case "repeat":
      await session.request("PUT", `/me/player/repeat?state=${command.mode === "one" ? "track" : command.mode === "all" ? "context" : "off"}${onDevice(command.onDevice, "&")}`);
      break;
  }
  // It worked: show that for a few seconds even if Spotify's next answer is from before it (lib/playbackHold.ts).
  if (command.kind === "pause") holdSpotifyPlayback(householdId, false);
  else if (command.kind === "play" || command.kind === "play_item" || command.kind === "transfer") holdSpotifyPlayback(householdId, true);
  // The next look at the player should show the change, not a cached copy.
  playerCache.delete(householdId);
}
