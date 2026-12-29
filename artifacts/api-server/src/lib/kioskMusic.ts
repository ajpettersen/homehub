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
  type SpotifySession,
  type SpotifyTokenStore,
} from "./spotifyClient";
import { forgetMusicChanges, lastMusicChange, noteMusicChanged } from "./musicChanged";
import { relayGroups } from "./sonosRelayNowPlaying";
import { noteVoiceNames } from "./voiceVocabulary";
import { heldSpotifyNow, holdSpotifyPlayback } from "./playbackHold";
import { getHouseholdPlaylists, mergeHouseholdPlaylists } from "./householdPlaylists";
import { getPlaylistPeople } from "./playlistTags";
import { spotifyEasingIn, type SpotifyLane } from "./spotifyLimit";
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

/** What was on when Spotify last answered. Only ever to show: it may be wrong by now, so nothing is decided by it. */
export interface LastLook { nowPlaying: MusicNowPlaying | null; speakers: MusicSpeaker[] }
/**
 * `lastLook` is set exactly when Spotify's limit is on: then `nowPlaying` and `speakers` are empty (nobody
 * knows what's on now), and the last look is kept apart so no caller can take it for the truth.
 */
export type MusicAnswer = MusicState & { error: SpotifyError | null; lastLook: LastLook | null };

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
  playlistFailures.delete(householdId);
  playlistLoads.delete(householdId);
}

/** Drops only what's-playing's short cache, so the next look asks Spotify. */
export function forgetPlayerCache(householdId: number): void {
  playerLooks.delete(householdId);
}

export function forgetMusicCache(householdId: number): void {
  bumpPlaylists(householdId);
  playlistCache.delete(householdId);
  playlistFailures.delete(householdId);
  playlistLoads.delete(householdId);
  for (const kept of [playerLooks, speakerLooks, lastPlayer, lastSpeakers, pausedAtChange]) kept.delete(householdId);
  connections.set(householdId, connectionOf(householdId) + 1);
  forgetMusicChanges(householdId);
  commandTimes.delete(householdId);
  for (const key of playBodyCache.keys()) if (key.startsWith(`${householdId}|`)) playBodyCache.delete(key);
}

async function loadPlaylists(householdId: number, config: SpotifyAppConfig, store: SpotifyTokenStore, lane: SpotifyLane = "background"): Promise<MusicPlaylist[]> {
  const cached = playlistCache.get(householdId);
  if (cached && Date.now() - cached.at < PLAYLISTS_FRESH_MS) return cached.playlists;
  const generation = playlistGeneration.get(householdId) ?? 0;
  try {
    const body = await spotifySession(householdId, config, store, lane).request("GET", `/me/playlists?limit=${PLAYLIST_LIMIT * 2}`);
    // Plus the ones a parent added by link, with spoken names and whose each is (Settings → Music → Playlists).
    const [rows, people] = await Promise.all([getHouseholdPlaylists(householdId), getPlaylistPeople(householdId)]);
    const playlists = mergeHouseholdPlaylists(parsePlaylists(body, PLAYLIST_LIMIT), rows, people);
    if ((playlistGeneration.get(householdId) ?? 0) === generation) {
      playlistCache.set(householdId, { at: Date.now(), playlists });
      playlistFailures.delete(householdId);
    }
    return playlists;
  } catch (error) {
    if ((playlistGeneration.get(householdId) ?? 0) === generation) playlistFailures.set(householdId, { at: Date.now(), error });
    // Playlists are a nice-to-have; keep showing the last list we had.
    if (cached) return cached.playlists;
    throw error;
  }
}

/** A failed read of the list isn't tried again by a screen's polling for this long. */
const PLAYLISTS_RETRY_MS = 60_000;
const playlistFailures = new Map<number, { at: number; error: unknown }>();
const playlistLoads = new Map<number, Promise<MusicPlaylist[]>>();

/** The list for showing: one read at a time per household, and a failure is left alone for a minute. */
function playlistsToShow(householdId: number, config: SpotifyAppConfig, store: SpotifyTokenStore): Promise<MusicPlaylist[]> {
  const failed = playlistFailures.get(householdId);
  if (failed && Date.now() - failed.at < PLAYLISTS_RETRY_MS) {
    const known = playlistCache.get(householdId)?.playlists;
    return known ? Promise.resolve(known) : Promise.reject(failed.error);
  }
  const running = playlistLoads.get(householdId);
  if (running) return running;
  const load = loadPlaylists(householdId, config, store).finally(() => { if (playlistLoads.get(householdId) === load) playlistLoads.delete(householdId); });
  playlistLoads.set(householdId, load);
  return load;
}

/** The household's name for a playlist it already read; never asks Spotify. */
export function knownPlaylistName(householdId: number, playlistId: string): string | null {
  return playlistCache.get(householdId)?.playlists.find(item => item.id === playlistId)?.name ?? null;
}

// ── One shared look at the player ────────────────────────────────────────────
// Every screen, voice and Settings read the same look, one request at a time
// per household. Until 2026-12-29 the screens asked every 4 s, day and night,
// and each time cost two Spotify calls (the player and the speaker list):
// about 1,800 an hour for the kitchen alone, and Spotify answered 429. How old
// a look may be now depends on who asks and what's going on; anything HomeHub
// itself changes, and anything the wall screen app's relay sees change on the
// speakers, is looked at again right away.

export const MUSIC_POLL = {
  /** A person or voice is about to act on it. */
  freshMs: PLAYER_FRESH_MS,
  /** A screen in use, while Spotify plays / while it doesn't. */
  playingMs: 10_000,
  stoppedMs: 20_000,
  /** A screen nobody has touched for a while. */
  playingIdleMs: 30_000,
  stoppedIdleMs: 60_000,
  /** Just after something changed: Spotify takes a moment to notice, so look again soon, for this long. */
  settleMs: 3_000,
  settleForMs: 12_000,
  /** The speaker list changes far less often than the song. */
  speakersMs: 3 * 60_000,
  speakersIdleMs: 15 * 60_000,
  /** The Music tab was just opened, or its places are being picked. */
  speakersLookMs: 15_000,
  /** A failed read isn't repeated by polling for this long (a rate limit: for as long as Spotify said). */
  failedMs: 15_000,
};
/** While Spotify can't be asked, the last look stands in: a paused or silent player this long, speakers an hour. */
const STAND_IN_MS = 15 * 60_000;
const STAND_IN_SPEAKERS_MS = 60 * 60_000;
/** A playing song stands in until it would have ended, and this long after. */
const STAND_IN_AFTER_SONG_MS = 60_000;

export interface MusicLook {
  /** A screen refreshing by itself: an older look will do. */
  poll?: boolean;
  /** With `poll`: nobody has touched that screen for a while. */
  idle?: boolean;
  /** With `poll`: someone is choosing a speaker, so the list should be recent. */
  choosing?: boolean;
  /** How old the speaker list may be, when it isn't what's asked about (a Pause, lowering the music). */
  speakersMs?: number;
}

/** Bumped when the household connects or removes a Spotify account: a look already under way was at the old one. */
const connections = new Map<number, number>();
const connectionOf = (householdId: number) => connections.get(householdId) ?? 0;

interface PlayerLook { at: number; value: Promise<MusicNowPlaying | null>; done: boolean; failedAt?: number; settling: boolean; relay: string; change: number }
interface SpeakersLook { at: number; change: number; value: Promise<MusicSpeaker[]>; failedAt?: number }
const playerLooks = new Map<number, PlayerLook>();
const speakerLooks = new Map<number, SpeakersLook>();
/** `change`: the music change it was read after. Anything changed since, and it no longer stands in (noteCommandShown). */
const lastPlayer = new Map<number, { at: number; change: number; nowPlaying: MusicNowPlaying | null }>();
const lastSpeakers = new Map<number, { at: number; speakers: MusicSpeaker[] }>();

/** What the relay sees playing, in short: when it differs from when the player was last looked at, look again. */
function relaySees(householdId: number): string {
  return [...relayGroups(householdId)].filter(([, group]) => group.playback === "playing")
    .map(([leader, group]) => `${leader}=${group.spotifyTrackId ?? ""}`).sort().join("|");
}

function playerMaxAge(householdId: number, look: PlayerLook, options: MusicLook): number {
  if (!options.poll) return MUSIC_POLL.freshMs;
  if (!spotifyEasingIn() && (look.settling || look.relay !== relaySees(householdId))) return MUSIC_POLL.settleMs;
  const now = lastPlayer.get(householdId)?.nowPlaying;
  if (!now?.isPlaying) return options.idle ? MUSIC_POLL.stoppedIdleMs : MUSIC_POLL.stoppedMs;
  if (options.idle) return MUSIC_POLL.playingIdleMs;
  // The next song shows about when it starts, not up to ten seconds in.
  const left = now.durationMs !== null && now.progressMs !== null ? now.durationMs - now.progressMs : Infinity;
  return Math.max(MUSIC_POLL.settleMs, Math.min(MUSIC_POLL.playingMs, left + 500));
}

function lookAtPlayer(householdId: number, session: SpotifySession, options: MusicLook): Promise<MusicNowPlaying | null> {
  const now = Date.now();
  const change = lastMusicChange(householdId);
  const kept = playerLooks.get(householdId);
  if (kept && kept.change === change.count) {
    if (kept.failedAt !== undefined ? !!options.poll && now - kept.failedAt < MUSIC_POLL.failedMs : !kept.done || now - kept.at <= playerMaxAge(householdId, kept, options)) return kept.value;
  }
  const look: PlayerLook = {
    at: now, done: false, change: change.count, settling: now - change.at < MUSIC_POLL.settleForMs, relay: relaySees(householdId),
    value: session.request("GET", "/me/player?additional_types=episode").then(parsePlayer),
  };
  playerLooks.set(householdId, look);
  const connection = connectionOf(householdId);
  look.value.then(nowPlaying => {
    look.done = true;
    // A command since, or another account: what this look saw is from before it.
    if (connectionOf(householdId) !== connection || lastMusicChange(householdId).count !== look.change) return;
    if ((lastPlayer.get(householdId)?.at ?? 0) <= look.at) lastPlayer.set(householdId, { at: look.at, change: look.change, nowPlaying });
  }, error => {
    look.done = true;
    if (error instanceof SpotifyError && error.problem === "unavailable") look.failedAt = Date.now();
    // Anything else asks nothing of Spotify until it's sorted out (not connected, reconnect), or waits by itself (a limit).
    else if (playerLooks.get(householdId) === look) playerLooks.delete(householdId);
  });
  return look.value;
}

function lookAtSpeakers(householdId: number, session: SpotifySession, options: MusicLook, playingOn: string | null): Promise<MusicSpeaker[]> {
  const now = Date.now();
  const change = lastMusicChange(householdId).speakers;
  const kept = speakerLooks.get(householdId);
  if (kept && kept.change === change) {
    // Playing on a speaker the list doesn't have: something new appeared.
    const missing = !!playingOn && !!lastSpeakers.get(householdId) && !lastSpeakers.get(householdId)!.speakers.some(speaker => speaker.id === playingOn);
    const maxAge = !options.poll ? options.speakersMs ?? MUSIC_POLL.freshMs
      : options.choosing ? MUSIC_POLL.speakersLookMs
      : missing ? MUSIC_POLL.playingIdleMs
      : options.idle ? MUSIC_POLL.speakersIdleMs : MUSIC_POLL.speakersMs;
    if (kept.failedAt !== undefined ? !!options.poll && now - kept.failedAt < MUSIC_POLL.failedMs : now - kept.at <= maxAge) return kept.value;
  }
  const look: SpeakersLook = { at: now, change, value: session.request("GET", "/me/player/devices").then(parseSpeakers) };
  speakerLooks.set(householdId, look);
  const connection = connectionOf(householdId);
  look.value.then(speakers => {
    if (connectionOf(householdId) !== connection) return;
    // Each speaker's Spotify id, for when a Sonos room later drops out of this list (lib/spotifySpeakerMemory.ts).
    rememberSpotifySpeakers(householdId, speakers);
    lastSpeakers.set(householdId, { at: look.at, speakers });
  }, error => {
    if (error instanceof SpotifyError && error.problem === "unavailable") look.failedAt = Date.now();
    else if (speakerLooks.get(householdId) === look) speakerLooks.delete(householdId);
  });
  return look.value;
}

/** The song as it stands now: how far in it is moves on while a look is reused. */
function movedOn(nowPlaying: MusicNowPlaying | null, at: number): MusicNowPlaying | null {
  const age = Date.now() - at;
  if (!nowPlaying?.isPlaying || nowPlaying.progressMs === null || age < 1_000) return nowPlaying;
  return { ...nowPlaying, progressMs: Math.min(nowPlaying.progressMs + age, nowPlaying.durationMs ?? Infinity) };
}

/** The list with the player's own word on which speaker is active and how loud (it's the newer of the two). */
function withActive(speakers: MusicSpeaker[], nowPlaying: MusicNowPlaying | null, playerIsNewer: boolean): MusicSpeaker[] {
  const active = nowPlaying?.speaker;
  if (!playerIsNewer || !active || !speakers.some(speaker => speaker.id === active.id)) return speakers;
  return speakers.map(speaker => (speaker.id === active.id ? { ...speaker, isActive: true, volumePercent: active.volumePercent ?? speaker.volumePercent }
    : speaker.isActive ? { ...speaker, isActive: false } : speaker));
}

/** The last look at the player, unless something changed the music since. */
function currentPlayer(householdId: number) {
  const player = lastPlayer.get(householdId);
  return player && player.change === lastMusicChange(householdId).count ? player : undefined;
}

/**
 * A command worked: the last look follows it when what's on now is known for sure (paused, playing again, a new
 * volume, shuffle or repeat), so it still fits while Spotify can't be asked. After anything else (another song, a
 * play, another speaker) it isn't known, and noteMusicChanged has made the last look void, as it does for every
 * Sonos and relay command. `before` is the last look from just before the command.
 */
function noteCommandShown(householdId: number, command: MusicCommand, before: ReturnType<typeof currentPlayer>): void {
  const song = before?.nowPlaying;
  if (!before || !song) return;
  const target = "onDevice" in command ? command.onDevice : command.kind === "play" ? command.deviceId : null;
  if (target && target !== song.speaker?.id) return;
  const at = Date.now();
  const show = (change: Partial<MusicNowPlaying>) => lastPlayer.set(householdId, { at, change: lastMusicChange(householdId).count, nowPlaying: { ...movedOn(song, before.at)!, ...change } });
  switch (command.kind) {
    case "pause": return void show({ isPlaying: false });
    case "play": return void (command.playlistId ? undefined : show({ isPlaying: true }));
    case "volume": return void show(song.speaker ? { speaker: { ...song.speaker, volumePercent: command.percent } } : {});
    case "shuffle": return void show(song.playModes ? { playModes: { ...song.playModes, shuffle: command.on } } : {});
    case "repeat": return void show(song.playModes ? { playModes: { ...song.playModes, repeat: command.mode } } : {});
  }
}

/** The music change of a Pause HomeHub sent Spotify, moved along by Spotify controls since (noteSpotifyPaused). */
const pausedAtChange = new Map<number, number>();

/**
 * Whether the music last touched here is Spotify's, paused by HomeHub: nothing played, moved or was controlled
 * elsewhere since. While Spotify can't be asked, that's where the next control belongs (lib/musicControl.ts).
 */
export function spotifyPausedHere(householdId: number): boolean {
  return pausedAtChange.get(householdId) === lastMusicChange(householdId).count;
}

/** After noteMusicChanged for `command`; `was`: spotifyPausedHere from just before it. */
function noteSpotifyPaused(householdId: number, command: MusicCommand, was: boolean): void {
  const elsewhere = "onDevice" in command && !!command.onDevice; // one place's own speaker (the gym's)
  const starts = command.kind === "play_item" || command.kind === "transfer" || (command.kind === "play" && (!!command.playlistId || !!command.deviceId));
  if (elsewhere ? was : command.kind === "pause" || (was && !starts)) pausedAtChange.set(householdId, lastMusicChange(householdId).count);
}

/** The last look, while Spotify asked for a break and it's still worth showing. */
function standIn(householdId: number): LastLook {
  const now = Date.now();
  const player = currentPlayer(householdId);
  const listed = lastSpeakers.get(householdId);
  const song = player?.nowPlaying;
  const keep = !song?.isPlaying ? STAND_IN_MS
    : song.durationMs !== null && song.progressMs !== null ? song.durationMs - song.progressMs + STAND_IN_AFTER_SONG_MS : STAND_IN_AFTER_SONG_MS * 3;
  return {
    nowPlaying: player && song && now - player.at < keep ? heldSpotifyNow(householdId, movedOn(song, player.at)) : null,
    // Which one is active and how loud goes with the player's look; without one, none is said to be.
    speakers: !listed || now - listed.at >= STAND_IN_SPEAKERS_MS ? []
      : player ? withActive(listed.speakers, song ?? null, true) : listed.speakers.map(speaker => ({ ...speaker, isActive: false })),
  };
}

/**
 * What the Music tab shows. Never throws: a Spotify problem comes back as
 * `error`, with the last playlists, and while Spotify's limit is on, the last
 * look as `lastLook` (to show, never to act on). See MusicLook for how recent.
 */
export async function getMusicState(householdId: number, config: SpotifyAppConfig, store: SpotifyTokenStore, options: MusicLook = {}): Promise<MusicAnswer> {
  // Polling again before Spotify's own wait was over (lib/spotifyLimit.ts): at the slowest pace.
  if (options.poll && spotifyEasingIn()) options = { poll: true, idle: true };
  const session = spotifySession(householdId, config, store);
  try {
    // One after the other: the first call may refresh the token, and the second then reuses it.
    const nowPlaying = await lookAtPlayer(householdId, session, options);
    const playerAt = lastPlayer.get(householdId)?.at ?? Date.now();
    const listed = await lookAtSpeakers(householdId, session, options, nowPlaying?.speaker?.id ?? null);
    const speakers = withActive(listed, nowPlaying, playerAt > (lastSpeakers.get(householdId)?.at ?? 0));
    const playlists = await playlistsToShow(householdId, config, store).catch(() => []);
    // Words for the next voice transcription to expect (lib/voiceVocabulary.ts).
    noteVoiceNames(householdId, "speakers", speakers.map(speaker => speaker.name));
    if (playlists.length) noteVoiceNames(householdId, "playlists", playlists.flatMap(playlist => [playlist.name, ...(playlist.aliases ?? [])]));
    // A Pause or Play that just worked here stays shown for a few seconds: Spotify takes a moment to notice its own
    // pause, and its answer from before would flip the Music tab back (lib/playbackHold.ts).
    return { nowPlaying: heldSpotifyNow(householdId, movedOn(nowPlaying, playerAt)), speakers, playlists, error: null, lastLook: null };
  } catch (err) {
    const error = err instanceof SpotifyError ? err : new SpotifyError("unavailable", err instanceof Error ? err.message : "Spotify request failed");
    // Don't call Spotify again while it's failing; the last list we had is still useful.
    return { nowPlaying: null, speakers: [], playlists: playlistCache.get(householdId)?.playlists ?? [], error, lastLook: error.problem === "rate_limited" ? standIn(householdId) : null };
  }
}

/**
 * For a screen: Spotify asking for a break is no problem to show while there's something to show meanwhile.
 * `limited` says it's on; `problem` stays for everything a person has to know or do.
 */
export function calmForScreen({ lastLook, ...answer }: MusicAnswer): MusicState & { error: SpotifyError | null; limited: boolean } {
  const limited = answer.error?.problem === "rate_limited";
  const state = lastLook ? { ...answer, ...lastLook } : answer;
  const enough = limited && (!!state.nowPlaying || state.speakers.length > 0 || state.playlists.length > 0);
  return { ...state, error: enough ? null : state.error, limited };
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
  const session = spotifySession(householdId, config, store, "command");
  if (command.kind === "play" && command.playlistId) {
    const playlists = await loadPlaylists(householdId, config, store, "command");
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
  const session = spotifySession(householdId, config, store, "command");
  let body: PlayBody;
  if (command.kind === "play") {
    // Resume isn't a thing a speaker's queue can do from nothing: a play here always names a playlist.
    if (!command.playlistId) throw new SpotifyError("not_found", "Nothing to play");
    const playlists = await loadPlaylists(householdId, config, store, "command");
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
    const target = deviceId ?? currentPlayer(householdId)?.nowPlaying?.speaker?.id ?? null;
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
  const connection = connectionOf(householdId);

  const session = spotifySession(householdId, config, store, "command");
  switch (command.kind) {
    case "play": {
      let body: PlayBody | undefined;
      if (command.playlistId) {
        // Only the household's own playlists, as listed on the screen.
        const playlists = await loadPlaylists(householdId, config, store, "command");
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
  // Another account was connected meanwhile: this was the old one's.
  if (connectionOf(householdId) !== connection) return;
  // What's known now, not when the command left: something newer may have changed the music while it was under way.
  const before = currentPlayer(householdId);
  const wasPausedHere = spotifyPausedHere(householdId);
  // It worked: show that for a few seconds even if Spotify's next answer is from before it (lib/playbackHold.ts).
  if (command.kind === "pause") holdSpotifyPlayback(householdId, false);
  else if (command.kind === "play" || command.kind === "play_item" || command.kind === "transfer") holdSpotifyPlayback(householdId, true);
  // The next look at the player should show the change, not a cached copy.
  noteMusicChanged(householdId, { speakers: command.kind === "play" || command.kind === "play_item" || command.kind === "transfer" });
  noteCommandShown(householdId, command, before);
  noteSpotifyPaused(householdId, command, wasPausedHere);
}
