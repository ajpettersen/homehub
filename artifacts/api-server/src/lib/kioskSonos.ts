// What the wall screen's Rooms view can see and do, on top of sonosClient.
// Only playback and grouping: nothing here changes the Sonos account, its
// settings, favorites or playlists, because /api/kiosk/* has no sign-in.
//
// The screen names rooms by Sonos player id; group ids change whenever
// someone regroups, so the server looks up each room's current group itself
// right before every command, and retries once if Sonos says it just changed.

import {
  SONOS_ID,
  SonosError,
  parseSonosFavorites,
  parseSonosPlaylists,
  type SonosFavorite,
  parseSonosGroups,
  parseSonosMetadata,
  parseSonosPlayback,
  parseSonosVolume,
  type PlayModes,
  sonosSession,
  type SonosAppConfig,
  type SonosGroup,
  type SonosNowPlaying,
  type SonosPlayback,
  type SonosRoom,
  type SonosSession,
  type SonosTokenStore,
  sonosRequestsToday,
} from "./sonosClient";
import { SpotifyError, parseSpeakers, spotifySession, type SpotifyAppConfig, type SpotifyTokenStore } from "./spotifyClient";
import { noteMusicChanged } from "./musicChanged";
import { spotifySpeakerForRoom } from "./musicPlaces";
import { forgetSpotifySpeakers, rememberSpotifySpeakers, rememberedSpeakerFor } from "./spotifySpeakerMemory";
import { noteVoiceNames } from "./voiceVocabulary";
import { mergeRelayGroups, noteRelayPlayModes, noteRelayPlayback, relayGroups } from "./sonosRelayNowPlaying";
import { heldSonosGroups, holdSonosPlayback } from "./playbackHold";
import { forgetSonosPlace, rememberSonosPlace } from "./lastSonosPlace";
import { forgetSonosRooms, rememberSonosRooms } from "./voiceSonosRooms";
import { forgetHouseholdPick, pickHouseholdWithRooms } from "./sonosHouseholdPick";
import { relayPlayMode, relayRooms, sendToRelay, type RelayCommand } from "./sonosRelay";

/**
 * How long one look at Sonos serves every screen and voice in a household. The screens poll every 4 s;
 * at 3 s nearly every poll was a fresh read (groups, then volume/track/playback per group), and on
 * 2026-12-14 Sonos answered 429 to HomeHub's calls, connecting included. A command still clears it.
 */
export const STATE_FRESH_MS = 12_000;
/**
 * How long a look serves the screens' polling (`{ poll: true }`). Every day from 2026-12-21 to 28 Sonos answered
 * HomeHub normally until 9 or 10 AM (5 AM by the 28th), then 429 to everything until about 6 PM Central: it seems to
 * count requests per day, and looking at every group every 12 s, day and night, used them up. So polling looks
 * rarely: the relay reports what the speakers play from the home network, and what it can't is asked for sooner.
 * Voice and commands still look afresh (STATE_FRESH_MS), and a command clears it all.
 */
export const POLL_IDLE_MS = 60_000;
export const POLL_PLAYING_MS = 30_000;
/** Something plays and the relay isn't reporting it (another app or no relay): the song and Pause come from the cloud. */
export const POLL_UNREPORTED_MS = 15_000;
/** An idle or paused group's volume and track are kept this long between polls; a playing group's volume a minute. */
export const DETAIL_IDLE_MS = 30 * 60_000;
export const DETAIL_PLAYING_MS = 60_000;
/** Past this many requests in one UTC day, polling looks every five minutes, so taps and voice still get through. */
export const DAILY_POLL_BUDGET = 12_000;
export const POLL_OVER_BUDGET_MS = 5 * 60_000;
/** How long a failed look at Sonos (outage) is reused before trying again. */
const OUTAGE_HOLD_MS = 20_000;
/**
 * Sonos still refusing (429) after its own pause: the polling waits twice as long each time, up to this. On
 * 2026-12-24 it answered 429 to every look for at least 15 minutes, one a minute. Only the screens' polling
 * waits; a command goes as soon as Sonos's own pause is over.
 */
export const RATE_HOLD_MAX_MS = 10 * 60_000;
export function rateHoldMs(retryAfterMs: number | undefined, refusalsInARow: number): number {
  const base = Math.max(OUTAGE_HOLD_MS, retryAfterMs ?? 0);
  return Math.max(base, Math.min(RATE_HOLD_MAX_MS, base * 2 ** Math.min(10, Math.max(0, refusalsInARow - 1))));
}
const refusals = new Map<number, number>();
const COMMAND_WINDOW_MS = 60_000;
const MAX_COMMANDS_PER_WINDOW = 40;
/** A household with more groups than this is unusual; don't fan out further per poll. */
const MAX_GROUP_DETAILS = 16;

export type SonosCommand =
  | { kind: "play"; roomId: string }
  | { kind: "pause"; roomId: string }
  | { kind: "next"; roomId: string }
  | { kind: "previous"; roomId: string }
  /** `withRooms`: the rooms meant, for when only the relay can be asked (it sets each room's own volume). */
  | { kind: "volume"; roomId: string; percent: number; withRooms?: string[] }
  | { kind: "volumeBy"; roomId: string; delta: number }
  /** Make `roomId` play along with `toRoomId`'s group (or whatever is playing). */
  | { kind: "add"; roomId: string; toRoomId: string | null }
  /** Stop `roomId` playing with its group (pauses it if it's on its own). */
  | { kind: "remove"; roomId: string }
  /** Every room plays what `roomId` (or whatever is playing) plays. */
  | { kind: "everywhere"; roomId: string | null }
  /** What's playing (in `fromRoomId`'s group, or wherever) moves to `toRoomId` only. */
  | { kind: "move"; toRoomId: string; fromRoomId: string | null }
  /** Start the household's Spotify on `roomId`'s group (Spotify Connect). */
  | { kind: "spotify"; roomId: string }
  /** Shuffle and repeat for what `roomId`'s group plays (playback state only). */
  | { kind: "playMode"; roomId: string; playModes: PlayModes };

export type SonosCommandKind = SonosCommand["kind"];

function roomId(value: unknown): string | null | undefined {
  if (value === undefined || value === null || value === "") return null;
  return typeof value === "string" && SONOS_ID.test(value) ? value : undefined;
}

/** Validates a command from the screen (or a voice action). Null means "bad request". */
export function parseSonosCommand(action: string, body: unknown): SonosCommand | null {
  const input = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
  const room = roomId(input.roomId);
  if (room === undefined) return null;
  switch (action) {
    case "play":
    case "pause":
    case "next":
    case "previous":
    case "remove":
    case "spotify":
      return room ? { kind: action, roomId: room } : null;
    case "volume": {
      const percent = input.percent;
      if (!room || typeof percent !== "number" || !Number.isFinite(percent)) return null;
      return { kind: "volume", roomId: room, percent: Math.max(0, Math.min(100, Math.round(percent))) };
    }
    case "volumeBy": {
      const delta = input.delta;
      if (!room || typeof delta !== "number" || !Number.isFinite(delta)) return null;
      return { kind: "volumeBy", roomId: room, delta: Math.max(-50, Math.min(50, Math.round(delta))) };
    }
    case "add": {
      const to = roomId(input.toRoomId);
      if (!room || to === undefined) return null;
      return { kind: "add", roomId: room, toRoomId: to };
    }
    case "everywhere":
      return { kind: "everywhere", roomId: room };
    case "move": {
      const to = roomId(input.toRoomId);
      if (!to) return null;
      return { kind: "move", toRoomId: to, fromRoomId: room };
    }
    default:
      return null;
  }
}

export interface SonosGroupState extends SonosGroup {
  /** 0–100, or null when the group's volume is fixed or unknown. */
  volume: number | null;
  nowPlaying: SonosNowPlaying | null;
  /** Shuffle and repeat, when Sonos (or the relay) says. */
  playModes: PlayModes | null;
}

export interface SonosState {
  rooms: SonosRoom[];
  groups: SonosGroupState[];
}

interface CachedState { at: number; value: Promise<SonosState>; state?: SonosState; /** A volume or track in it is from an earlier look: good enough for polling only. */ reused?: boolean; failedAt?: number; holdMs?: number }
const stateCache = new Map<number, CachedState>();
const lastGood = new Map<number, SonosState>();
const commandTimes = new Map<number, number[]>();
interface GroupDetail { at: number; playback: SonosPlayback; volume: number | null; nowPlaying: SonosNowPlaying | null; playModes: PlayModes | null }
/** Each group's volume and track from an earlier look, by group id (a regroup makes a new id). */
const detailCache = new Map<number, Map<string, GroupDetail>>();
/** Bumped by forgetLook, so a look already on its way when a command ran can't put the old volume back. */
const lookGeneration = new Map<number, number>();

/** Drops only the short state cache, so the next look asks Sonos (an outage's hold stays). */
export function forgetSonosStateCache(householdId: number): void {
  const cached = stateCache.get(householdId);
  if (cached && cached.failedAt === undefined) forgetLook(householdId);
}

/** A command just changed something: the next look asks for everything again. */
function forgetLook(householdId: number): void {
  lookGeneration.set(householdId, (lookGeneration.get(householdId) ?? 0) + 1);
  stateCache.delete(householdId);
  detailCache.delete(householdId);
}

/** How long polling may go on with this look (see POLL_IDLE_MS). */
function pollFreshMs(householdId: number, state: SonosState | undefined): number {
  if (sonosRequestsToday(householdId) >= DAILY_POLL_BUDGET) return POLL_OVER_BUDGET_MS;
  if (!state) return STATE_FRESH_MS;
  const reported = relayGroups(householdId);
  // The relay sees something the last look didn't (music started, stopped or moved): look now.
  for (const [leader, seen] of reported) {
    const group = state.groups.find(item => item.coordinatorId === leader);
    if (!group || (group.playback === "playing") !== (seen.playback === "playing")) return STATE_FRESH_MS;
  }
  const playing = state.groups.filter(group => group.playback === "playing");
  if (playing.length === 0) return reported.size > 0 ? POLL_IDLE_MS : POLL_PLAYING_MS;
  return playing.every(group => reported.get(group.coordinatorId)?.track) ? POLL_PLAYING_MS : POLL_UNREPORTED_MS;
}

export function forgetSonosCache(householdId: number): void {
  forgetLook(householdId);
  forgetHouseholdPick(householdId);
  lastGood.delete(householdId);
  refusals.delete(householdId);
  commandTimes.delete(householdId);
}

async function loadGroups(session: SonosSession): Promise<{ rooms: SonosRoom[]; groups: SonosGroup[] }> {
  const household = await session.sonosHouseholdId();
  return parseSonosGroups(await session.request("GET", `/households/${encodeURIComponent(household)}/groups`));
}

/**
 * The stored Sonos system's groups; when it shows no rooms at all, the account's other systems are
 * looked at (lib/sonosHouseholdPick.ts) and one with rooms is kept from then on.
 */
async function loadGroupsOrRepick(householdId: number, session: SonosSession, store: SonosTokenStore): Promise<{ rooms: SonosRoom[]; groups: SonosGroup[] }> {
  let found: { rooms: SonosRoom[]; groups: SonosGroup[] } | null = null;
  let failure: unknown = null;
  try {
    found = await loadGroups(session);
  } catch (error) {
    // A stored system that's gone answers every read with an error Sonos files like an outage: look too.
    if (!(error instanceof SonosError) || error.problem !== "unavailable") throw error;
    failure = error;
  }
  if ((found && found.rooms.length > 0) || !store.saveSonosHouseholdId) {
    if (found) return found;
    throw failure;
  }
  const current = await session.sonosHouseholdId();
  const better = await pickHouseholdWithRooms(householdId, session, current, relayRooms(householdId).map(room => room.uuid), Date.now(), reportSpeakerEvent);
  if (!better) {
    if (found) return found;
    throw failure;
  }
  await store.saveSonosHouseholdId(householdId, better.sonosHouseholdId, current);
  return { rooms: better.rooms, groups: better.groups };
}

async function loadState(householdId: number, session: SonosSession, store: SonosTokenStore, poll: boolean): Promise<SonosState & { reused: boolean }> {
  const generation = lookGeneration.get(householdId) ?? 0;
  let reused = false;
  // The groups call goes first: it may refresh the token, which the rest then reuse.
  const { rooms, groups } = await loadGroupsOrRepick(householdId, session, store);
  const now = Date.now();
  const earlier = detailCache.get(householdId);
  const details = new Map<string, GroupDetail>();
  const reported = relayGroups(householdId);
  const detailed = await Promise.all(groups.map(async (group, index): Promise<SonosGroupState> => {
    if (index >= MAX_GROUP_DETAILS) return { ...group, volume: null, nowPlaying: null, playModes: null };
    const path = `/groups/${encodeURIComponent(group.id)}`;
    const kept = earlier?.get(group.id);
    const playing = group.playback === "playing";
    // Only for polling: voice lowers and restores music by these volumes, so it always reads them afresh.
    if (kept && kept.playback === group.playback && poll && now - kept.at < (playing ? DETAIL_PLAYING_MS : DETAIL_IDLE_MS)) {
      // A playing group the relay reports has its song, place and play modes from there; without it only the volume is kept.
      if (!playing || reported.get(group.coordinatorId)?.track) {
        details.set(group.id, kept);
        reused = true;
        return { ...group, volume: kept.volume, nowPlaying: kept.nowPlaying, playModes: kept.playModes };
      }
    }
    const keptVolume = poll && kept && kept.playback === group.playback && kept.volume !== null && now - kept.at < DETAIL_PLAYING_MS ? kept : null;
    if (keptVolume) reused = true;
    // A failed detail (group changed mid-poll) only blanks that detail.
    const idle = group.playback === "idle";
    let failed = false;
    const blank = () => { failed = true; return null; };
    const [volume, metadata, playback] = await Promise.all([
      keptVolume ? keptVolume.volume : session.request("GET", `${path}/groupVolume`).then(parseSonosVolume, blank),
      idle ? null : session.request("GET", `${path}/playbackMetadata`).then(parseSonosMetadata, blank),
      idle ? null : session.request("GET", `${path}/playback`).then(parseSonosPlayback, blank),
    ]);
    const nowPlaying = metadata && playback?.positionMs != null ? { ...metadata, progressMs: playback.positionMs } : metadata;
    const detail = { volume, nowPlaying, playModes: playback?.playModes ?? null };
    if (!failed) details.set(group.id, { at: keptVolume?.at ?? now, playback: group.playback, ...detail });
    return { ...group, ...detail };
  }));
  if ((lookGeneration.get(householdId) ?? 0) === generation) detailCache.set(householdId, details);
  return { rooms, groups: detailed, reused };
}

/**
 * What the Rooms view shows. Never throws: a Sonos problem comes back as
 * `error`, alongside the last rooms we saw (so the screen doesn't blank).
 * `poll`: a screen refreshing by itself, which may get an older look (POLL_IDLE_MS).
 */
export async function getSonosState(householdId: number, config: SonosAppConfig, store: SonosTokenStore, { poll = false }: { poll?: boolean } = {}): Promise<SonosState & { error: SonosError | null }> {
  let cached = stateCache.get(householdId);
  const stale = !cached || (!poll && cached.reused === true)
    || (cached.failedAt === undefined ? Date.now() - cached.at > (poll ? pollFreshMs(householdId, cached.state) : STATE_FRESH_MS) : Date.now() - cached.failedAt > (cached.holdMs ?? OUTAGE_HOLD_MS));
  if (stale) {
    const load = loadState(householdId, sonosSession(householdId, config, store), store, poll);
    const value: Promise<SonosState> = load.then(({ rooms, groups }) => ({ rooms, groups }));
    // Until a polling look is in, it counts as reused: voice asks for its own rather than wait and act on it.
    const entry: CachedState = cached = { at: Date.now(), value, reused: poll };
    load.then(look => { entry.reused = look.reused; }, () => { entry.reused = false; });
    stateCache.set(householdId, entry);
    // A Sonos outage keeps its failure for a while, so polling screens don't retry every few seconds.
    // Anything else (not connected, reconnect) is looked at again on the next poll.
    value.catch(error => {
      if (stateCache.get(householdId) !== entry) return;
      if (error instanceof SonosError && error.problem === "unavailable") entry.failedAt = Date.now();
      // Rate limited: nobody asks again until Sonos's own pause (Retry-After) is over.
      else if (error instanceof SonosError && error.problem === "rate_limited") {
        entry.failedAt = Date.now();
        const inARow = (refusals.get(householdId) ?? 0) + 1;
        refusals.set(householdId, inARow);
        entry.holdMs = rateHoldMs(error.retryAfterMs, inARow);
      } else stateCache.delete(householdId);
    });
  }
  try {
    const state = await cached!.value;
    cached!.state = state;
    lastGood.set(householdId, state);
    refusals.delete(householdId);
    if (poll) noteRequests(householdId);
    noteVoiceNames(householdId, "rooms", state.rooms.map(room => room.name));
    rememberSonosRooms(householdId, state.rooms.map(room => room.name));
    // What the wall screen app's relay sees on the speakers: music it started over the home network included.
    // Then a Pause or Play that just worked keeps its state for a few seconds, whatever a late report says
    // (lib/playbackHold.ts): the relay's last look can be from before it.
    const groups = heldSonosGroups(householdId, mergeRelayGroups(state.groups, relayGroups(householdId)), cloudPlayback(state.groups));
    // The group playing now is where Play goes back to after a Pause (lib/lastSonosPlace.ts).
    const playing = groups.filter(group => group.playback === "playing");
    if (playing.length === 1) rememberSonosPlace(householdId, playing[0].roomIds);
    return { ...state, groups, error: null };
  } catch (err) {
    const error = err instanceof SonosError ? err : new SonosError("unavailable", err instanceof Error ? err.message : "Sonos request failed");
    const passing = error.problem === "unavailable" || error.problem === "rate_limited";
    const keep = passing ? lastGood.get(householdId) : undefined;
    // Nothing kept (the server just restarted): the rooms the wall screen app's relay found at home, so
    // places never vanish while Sonos is busy. Their ids are the same Sonos player ids the cloud uses.
    const fallback = !keep && passing ? relayRoomsAsState(householdId) : null;
    noteStateFailure(householdId, error.problem, keep ? "last" : fallback?.rooms.length ? "relay" : "none");
    const base = keep ?? fallback ?? { rooms: [], groups: [] };
    return { rooms: base.rooms, groups: heldSonosGroups(householdId, mergeRelayGroups(base.groups, relayGroups(householdId)), null), error };
  }
}

/** What the Sonos cloud itself said each group was doing, for the hold's log line. */
function cloudPlayback(groups: SonosGroupState[]): Map<string, SonosPlayback> {
  return new Map(groups.map(group => [group.coordinatorId, group.playback]));
}

/** The relay's rooms as Sonos rooms, each on its own and idle (all that is known); shared with voice. */
export function relayRoomsAsState(householdId: number): SonosState {
  const rooms = relayRooms(householdId);
  return {
    rooms: rooms.map(room => ({ id: room.uuid, name: room.name, groupId: room.uuid })),
    groups: rooms.map(room => ({ id: room.uuid, name: room.name, coordinatorId: room.uuid, roomIds: [room.uuid], playback: "idle" as const, volume: null, nowPlaying: null, playModes: null })),
  };
}

/**
 * One log line a minute per household and problem when Sonos can't be read, plus one at once whenever what
 * stands in changes: right after a restart it's "none" until the relay's next poll (within seconds) brings
 * its rooms, and that change must show in the logs rather than wait out the minute. Codes only.
 */
const failureNoted = new Map<string, { at: number; kept: string }>();
function noteStateFailure(householdId: number, problem: string, kept: "last" | "relay" | "none"): void {
  const key = `${householdId}:${problem}`;
  const now = Date.now();
  const last = failureNoted.get(key);
  if (last && last.kept === kept && now - last.at < 60_000) return;
  failureNoted.set(key, { at: now, kept });
  reportSpeakerEvent({ event: "sonos_state", householdId, outcome: problem, kept, requestsToday: sonosRequestsToday(householdId) });
}

/** How many requests Sonos has had today, once an hour: what a day really costs shows in the logs. */
const requestsNoted = new Map<number, number>();
function noteRequests(householdId: number): void {
  const now = Date.now();
  if (now - (requestsNoted.get(householdId) ?? 0) < 60 * 60_000) return;
  requestsNoted.set(householdId, now);
  reportSpeakerEvent({ event: "sonos_requests", householdId, requestsToday: sonosRequestsToday(householdId) });
}

/** Rooms whose names appear in `text` (e.g. "the kitchen and the basement"), longest names first. */
export function findRoomsInText(rooms: Pick<SonosRoom, "id" | "name">[], text: string): Pick<SonosRoom, "id" | "name">[] {
  const normalized = ` ${text.toLowerCase().replace(/[^a-z0-9' ]+/g, " ").replace(/\s+/g, " ")} `;
  const found: Pick<SonosRoom, "id" | "name">[] = [];
  let remaining = normalized;
  for (const room of [...rooms].sort((a, b) => b.name.length - a.name.length)) {
    const name = room.name.toLowerCase().replace(/[^a-z0-9' ]+/g, " ").replace(/\s+/g, " ").trim();
    if (!name) continue;
    const variants = [name, name.endsWith("s") ? name.slice(0, -1) : `${name}s`, name.replace(/ room$/, "")].filter(v => v.length >= 3);
    const hit = variants.find(variant => remaining.includes(` ${variant} `));
    if (hit) {
      found.push(room);
      remaining = remaining.replace(` ${hit} `, " ");
    }
  }
  return found;
}

export interface SpotifyLink {
  config: SpotifyAppConfig;
  store: SpotifyTokenStore;
}

function groupOf(groups: SonosGroup[], room: string): SonosGroup {
  const group = groups.find(g => g.roomIds.includes(room));
  if (!group) throw new SonosError("unknown_room", "That room isn't in this Sonos system");
  return group;
}

/** The group that's playing (or, failing that, paused with something on it), to join or spread. */
function activeGroup(groups: SonosGroup[], exceptRoom: string | null = null): SonosGroup {
  const candidates = groups.filter(g => !exceptRoom || !g.roomIds.includes(exceptRoom));
  const group = candidates.find(g => g.playback === "playing")
    ?? candidates.find(g => g.playback === "paused")
    ?? (exceptRoom ? null : groups.find(g => g.playback === "playing"));
  if (!group) throw new SonosError("failed", "Nothing is playing to join");
  return group;
}

async function startSpotify(group: SonosGroup, rooms: SonosRoom[], spotify: SpotifyLink | null, householdId: number): Promise<void> {
  if (!spotify) throw new SonosError("spotify_problem", "Spotify isn't connected");
  const session = spotifySession(householdId, spotify.config, spotify.store, "command");
  try {
    const speakers = parseSpeakers(await session.request("GET", "/me/player/devices"));
    const coordinator = rooms.find(room => room.id === group.coordinatorId)?.name ?? "";
    const wanted = [coordinator, group.name].map(name => name.trim().toLowerCase()).filter(Boolean);
    const match = speakers.find(speaker => wanted.includes(speaker.name.trim().toLowerCase()) && speaker.type.toLowerCase() === "speaker")
      ?? speakers.find(speaker => wanted.includes(speaker.name.trim().toLowerCase()));
    if (!match) throw new SonosError("spotify_not_found", `Spotify can't see a speaker named ${coordinator}`);
    await session.request("PUT", "/me/player", { device_ids: [match.id], play: true });
  } catch (error) {
    if (error instanceof SonosError) throw error;
    throw new SonosError("spotify_problem", error instanceof SpotifyError ? error.problem : "Spotify request failed");
  }
}

async function runOnce(householdId: number, command: SonosCommand, session: SonosSession, spotify: SpotifyLink | null): Promise<void> {
  const { rooms, groups } = await loadGroups(session);
  const known = (id: string | null) => {
    if (id && !rooms.some(room => room.id === id)) throw new SonosError("unknown_room", "That room isn't in this Sonos system");
  };
  const at = (group: SonosGroup, action: string) => `/groups/${encodeURIComponent(group.id)}/${action}`;
  switch (command.kind) {
    case "play":
    case "pause":
    case "next":
    case "previous": {
      known(command.roomId);
      const action = command.kind === "next" ? "skipToNextTrack" : command.kind === "previous" ? "skipToPreviousTrack" : command.kind;
      const group = groupOf(groups, command.roomId);
      await session.request("POST", at(group, `playback/${action}`));
      if (command.kind === "play" || command.kind === "pause") {
        // It worked: that's what this group is doing now, until the speakers say otherwise a few seconds on
        // (lib/playbackHold.ts). The relay's last report is corrected too, since it didn't see this.
        const playback = command.kind === "play" ? "playing" : "paused";
        holdSonosPlayback(householdId, group.roomIds.length ? group.roomIds : [group.coordinatorId], command.kind === "play");
        noteRelayPlayback(householdId, group.coordinatorId, playback);
      }
      return;
    }
    case "volume":
      known(command.roomId);
      await session.request("POST", at(groupOf(groups, command.roomId), "groupVolume"), { volume: command.percent });
      return;
    case "playMode": {
      known(command.roomId);
      const group = groupOf(groups, command.roomId);
      const { shuffle, repeat } = command.playModes;
      await session.request("POST", at(group, "playback/playMode"), { playModes: { shuffle, repeat: repeat !== "off", repeatOne: repeat === "one" } });
      noteRelayPlayModes(householdId, group.coordinatorId, command.playModes);
      return;
    }
    case "volumeBy":
      known(command.roomId);
      await session.request("POST", at(groupOf(groups, command.roomId), "groupVolume/relative"), { volumeDelta: command.delta });
      return;
    case "add": {
      known(command.roomId);
      known(command.toRoomId);
      const target = command.toRoomId ? groupOf(groups, command.toRoomId) : activeGroup(groups, command.roomId);
      if (target.roomIds.includes(command.roomId)) return;
      await session.request("POST", at(target, "groups/modifyGroupMembers"), { playerIdsToAdd: [command.roomId], playerIdsToRemove: [] });
      return;
    }
    case "remove": {
      known(command.roomId);
      const group = groupOf(groups, command.roomId);
      if (group.roomIds.length === 1) {
        if (group.playback === "playing") await session.request("POST", at(group, "playback/pause"));
        return;
      }
      await session.request("POST", at(group, "groups/modifyGroupMembers"), { playerIdsToAdd: [], playerIdsToRemove: [command.roomId] });
      return;
    }
    case "everywhere": {
      known(command.roomId);
      const source = command.roomId ? groupOf(groups, command.roomId) : activeGroup(groups);
      const others = rooms.map(room => room.id).filter(id => !source.roomIds.includes(id));
      if (others.length === 0) return;
      // Adding to the playing group keeps its coordinator, so the music doesn't restart.
      await session.request("POST", at(source, "groups/modifyGroupMembers"), { playerIdsToAdd: others, playerIdsToRemove: [] });
      return;
    }
    case "move": {
      known(command.toRoomId);
      known(command.fromRoomId);
      const source = command.fromRoomId ? groupOf(groups, command.fromRoomId) : activeGroup(groups);
      const leaving = source.roomIds.filter(id => id !== command.toRoomId);
      if (source.roomIds.includes(command.toRoomId) && leaving.length === 0) return;
      // Sonos adds first, then removes, in one call; when the coordinator
      // leaves, Sonos hands the music to a player that stays.
      await session.request("POST", at(source, "groups/modifyGroupMembers"), {
        playerIdsToAdd: source.roomIds.includes(command.toRoomId) ? [] : [command.toRoomId],
        playerIdsToRemove: leaving,
      });
      return;
    }
    case "spotify":
      known(command.roomId);
      await startSpotify(groupOf(groups, command.roomId), rooms, spotify, householdId);
      return;
  }
}

export function takeCommandSlot(householdId: number): void {
  const now = Date.now();
  const recent = (commandTimes.get(householdId) ?? []).filter(at => now - at < COMMAND_WINDOW_MS);
  if (recent.length >= MAX_COMMANDS_PER_WINDOW) {
    throw new SonosError("rate_limited", "Too many speaker commands from the wall screen", COMMAND_WINDOW_MS - (now - recent[0]), true);
  }
  commandTimes.set(householdId, [...recent, now]);
}

/** How long a control waits for the relay when Sonos refused it. */
const RELAY_STAND_IN_MS = 6_000;
/**
 * Sonos's cloud refused (429) or didn't answer: the wall screen app's relay pauses, resumes, skips, sets the
 * volume, shuffle or repeat over the home network instead, as plays already do. True when it did. Never past this file's own
 * command limit (that's checked before Sonos is asked), and never regrouping.
 */
async function relayStandsIn(householdId: number, command: SonosCommand, error: unknown): Promise<boolean> {
  if (!(error instanceof SonosError)) return false;
  const refused = error.problem === "rate_limited";
  if (!refused && error.problem !== "unavailable") return false;
  const relay = ((): RelayCommand | null => {
    switch (command.kind) {
      case "pause": return { kind: "pause", room: command.roomId };
      case "play": return { kind: "resume", room: command.roomId };
      // Only when Sonos surely didn't do it: a skip that timed out may have happened, and would skip two songs.
      case "next": case "previous": return refused ? { kind: command.kind, room: command.roomId } : null;
      case "volume": {
        const known = new Set(relayRooms(householdId).map(room => room.uuid));
        const group = lastGood.get(householdId)?.groups.find(item => item.roomIds.includes(command.roomId));
        const rooms = [...new Set(command.withRooms ?? group?.roomIds ?? [command.roomId])].filter(id => known.has(id));
        return rooms.length ? { kind: "volume", rooms, percent: Math.round(command.percent) } : null;
      }
      // Setting a mode twice changes nothing more, so a timeout is fine here.
      case "playMode": return { kind: "playmode", room: command.roomId, mode: relayPlayMode(command.playModes.shuffle, command.playModes.repeat) };
      default: return null;
    }
  })();
  if (!relay || !(await sendToRelay(householdId, relay, RELAY_STAND_IN_MS)).ok) return false;
  if (command.kind === "playMode") {
    const group = lastGood.get(householdId)?.groups.find(item => item.roomIds.includes(command.roomId));
    noteRelayPlayModes(householdId, group?.coordinatorId ?? command.roomId, command.playModes);
  }
  if (command.kind === "play" || command.kind === "pause") {
    const group = lastGood.get(householdId)?.groups.find(item => item.roomIds.includes(command.roomId));
    holdSonosPlayback(householdId, group?.roomIds ?? [command.roomId], command.kind === "play");
    // The relay's report is kept by the group's leader.
    noteRelayPlayback(householdId, group?.coordinatorId ?? command.roomId, command.kind === "play" ? "playing" : "paused");
  }
  return true;
}

/** Sends one command. Throws SonosError with a problem the screen can explain. */
export async function runSonosCommand(
  householdId: number,
  command: SonosCommand,
  config: SonosAppConfig,
  store: SonosTokenStore,
  spotify: SpotifyLink | null = null,
): Promise<void> {
  takeCommandSlot(householdId);

  const session = sonosSession(householdId, config, store);
  try {
    try {
      await runOnce(householdId, command, session, spotify);
    } catch (error) {
      // Someone regrouped between our look and the command: look again, once.
      if (!(error instanceof SonosError) || error.problem !== "group_changed") throw error;
      await runOnce(householdId, command, session, spotify);
    }
  } catch (error) {
    if (!(await relayStandsIn(householdId, command, error))) throw error;
  } finally {
    // The next look should show the change, not a cached copy.
    forgetLook(householdId);
    // Spotify may be what's playing on it: the shared player look goes too (not for a volume, which is Sonos's own).
    if (command.kind !== "volume") noteMusicChanged(householdId);
  }
}

/** At most this many rooms in one "play here" request (a house rarely has more). */
export const MAX_PLACE_ROOMS = 32;

export interface ReadyRooms {
  /** The Spotify Connect id of the room that leads the group. */
  deviceId: string;
  /** The rooms that will play, lead first. */
  roomNames: string[];
  /** Set when the rooms were woken with a favorite: stops it if the play that follows fails. */
  undoWake?: () => Promise<void>;
  /**
   * How Spotify came to see the room: it already did, through the room leading its group, a transfer to its
   * old id, or a wake with a favorite.
   */
  how: "ready" | "group" | "helper" | "transfer" | "wake";
  /** Run once the music plays: takes out a room that only led the group so Spotify could reach it. */
  afterPlay?: () => Promise<void>;
}

/**
 * Something that must pass before any speaker changes (the play's own checks:
 * limit, explicit setting). It runs alongside the reads, so a refused play
 * still regroups nothing, and an allowed one doesn't wait for it twice.
 */
export type BeforeChange = Promise<void>;

/**
 * Makes exactly `want` play together, led by `lead`. The lead must run its
 * group (Spotify would pull a member out, and a favorite loads on the group
 * it leads), so it's taken out on its own first when someone else leads.
 */
async function groupExactly(session: SonosSession, lead: SonosRoom, want: Set<string>, groups: SonosGroup[]): Promise<void> {
  const at = (group: SonosGroup) => `/groups/${encodeURIComponent(group.id)}/groups/modifyGroupMembers`;
  let group = groupOf(groups, lead.id);
  if (group.coordinatorId !== lead.id && group.roomIds.length > 1) {
    await session.request("POST", at(group), { playerIdsToAdd: [], playerIdsToRemove: [lead.id] });
    group = groupOf((await loadGroups(session)).groups, lead.id);
  }
  const add = [...want].filter(id => !group.roomIds.includes(id));
  const remove = group.roomIds.filter(id => !want.has(id));
  if (add.length || remove.length) await session.request("POST", at(group), { playerIdsToAdd: add, playerIdsToRemove: remove });
}

/** How long after the helper room leaves to look whether the music stayed. Tests shorten it. */
export const HELPER_HANDOFF = { checkMs: 2_000 };

/** Helper rooms lent to a play right now, per household: never lent to a second play at the same time. */
const lentHelpers = new Map<number, Set<string>>();

/** Whether a player is muted now; null when Sonos didn't say. */
async function isMuted(session: SonosSession, playerId: string): Promise<boolean | null> {
  try {
    const body = await session.request("GET", `/players/${encodeURIComponent(playerId)}/playerVolume`) as { muted?: unknown } | null;
    return typeof body?.muted === "boolean" ? body.muted : null;
  } catch {
    return null;
  }
}

async function setMuted(session: SonosSession, playerId: string, muted: boolean): Promise<void> {
  await session.request("POST", `/players/${encodeURIComponent(playerId)}/playerVolume/mute`, { muted });
}

/**
 * The helper room leaves the group once the music plays (Sonos hands the group to a room that stays) and is
 * unmuted only after it has left, so it never makes a sound. If the music didn't stay, it's left alone (never
 * restarted: someone may have paused it) and reported. No names are logged.
 */
async function releaseHelper(householdId: number, session: SonosSession, helperId: string, roomId: string, how: "group" | "helper", muted: boolean): Promise<void> {
  try {
    const before = await loadGroups(session);
    const current = before.groups.find(item => item.roomIds.includes(helperId));
    if (current && current.roomIds.length > 1) {
      await session.request("POST", `/groups/${encodeURIComponent(current.id)}/groups/modifyGroupMembers`, { playerIdsToAdd: [], playerIdsToRemove: [helperId] });
    }
    if (how === "helper") {
      await new Promise(resolve => setTimeout(resolve, HELPER_HANDOFF.checkMs));
      const after = await loadGroups(session);
      const target = after.groups.find(item => item.roomIds.includes(roomId));
      reportSpeakerEvent({ event: "helper_handoff", householdId, how, outcome: !target || target.playback === "playing" ? "kept_playing" : target.playback === "paused" ? "paused" : "stopped" });
    }
  } catch {
    reportSpeakerEvent({ event: "helper_handoff", householdId, how, outcome: "failed" });
  } finally {
    if (muted) {
      await setMuted(session, helperId, false).catch(() => reportSpeakerEvent({ event: "helper_handoff", householdId, how, outcome: "unmute_failed" }));
    }
    lentHelpers.get(householdId)?.delete(helperId);
    forgetLook(householdId);
  }
}

async function readyOnce(roomIds: string[], session: SonosSession, spotify: SpotifyLink, householdId: number, beforeChange: BeforeChange, options: { wake?: boolean }): Promise<ReadyRooms> {
  // Sonos's groups and Spotify's device list at the same time: neither changes anything.
  const devices = spotifySession(householdId, spotify.config, spotify.store, "command").request("GET", "/me/player/devices")
    .then(parseSpeakers, error => { throw new SonosError("spotify_problem", error instanceof SpotifyError ? error.problem : "Spotify request failed"); });
  devices.catch(() => undefined);
  const { rooms, groups } = await loadGroups(session);
  const wanted = roomIds.map(id => rooms.find(room => room.id === id));
  if (wanted.length === 0 || wanted.some(room => !room)) throw new SonosError("unknown_room", "That room isn't in this Sonos system");
  const named = wanted as SonosRoom[];

  // Spotify first: a room it can't see leaves the speakers as they were.
  const speakers = await devices;
  rememberSpotifySpeakers(householdId, speakers);
  let lead: SonosRoom | null = null;
  let deviceId = "";
  for (const room of named) {
    // A group shows up in Spotify under its lead ("Kitchen + 1"); that lead is checked under its own name.
    const device = spotifySpeakerForRoom(room.name, speakers);
    if (device) {
      lead = room;
      deviceId = device.id;
      break;
    }
  }
  if (!lead) {
    // Spotify lists a Sonos group only under the room leading it ("Sport Court 2 + 1"), and an idle room
    // often not at all. A room Spotify can't see is reached through one it can: the leader of the room's
    // group, else any other Sonos room Spotify lists that isn't playing something. Spotify plays there, the
    // rooms asked for join its group, and the helper room leaves once the music plays.
    const lent = lentHelpers.get(householdId) ?? new Set<string>();
    lentHelpers.set(householdId, lent);
    const candidates: Array<{ room: SonosRoom; how: "group" | "helper" }> = [];
    for (const room of named) {
      const leader = rooms.find(item => item.id === groupOf(groups, room.id).coordinatorId);
      if (leader && leader.id !== room.id && !lent.has(leader.id)) candidates.push({ room: leader, how: "group" });
    }
    // Only a room that's idle: never one playing or paused (someone may come back to what's paused there).
    // Never for a play with `wake: false` (the gym screen's): it stays in its own rooms and the group they're
    // already in, so a hand-over that goes wrong can't leave its music in a room nobody asked for.
    if (options.wake !== false) {
      for (const room of rooms) {
        if (named.some(item => item.id === room.id) || lent.has(room.id) || groupOf(groups, room.id).playback !== "idle") continue;
        candidates.push({ room, how: "helper" });
      }
    }
    for (const candidate of candidates) {
      const helper = candidate.room;
      const device = spotifySpeakerForRoom(helper.name, speakers);
      if (!device) continue;
      const extra = !named.some(item => item.id === helper.id);
      await beforeChange;
      // Checked and taken with no await in between, so two plays at once never borrow the same room.
      if (extra && lent.has(helper.id)) continue;
      if (extra) lent.add(helper.id);
      let muted = false;
      if (extra && candidate.how === "helper") {
        // A room the family muted on purpose isn't borrowed (unmuting it afterwards would surprise them).
        const already = await isMuted(session, helper.id);
        // A borrowed room is muted first, so the room nobody asked for stays silent while it hands over.
        muted = already === false && await setMuted(session, helper.id, true).then(() => true, () => false);
        if (!muted) {
          if (already === false) await setMuted(session, helper.id, false).catch(() => undefined);
          lent.delete(helper.id);
          continue;
        }
      }
      const release = extra ? () => releaseHelper(householdId, session, helper.id, named[0].id, candidate.how, muted) : undefined;
      try {
        await groupExactly(session, helper, new Set([helper.id, ...named.map(item => item.id)]), groups);
      } catch (error) {
        await release?.();
        throw error;
      }
      return {
        deviceId: device.id,
        roomNames: named.map(item => item.name),
        how: candidate.how,
        afterPlay: release,
        undoWake: release,
      };
    }
    throw new SonosError("spotify_not_found", `Spotify can't see a speaker named ${named[0].name}`);
  }

  await beforeChange;
  await groupExactly(session, lead, new Set(named.map(room => room.id)), groups);
  return { deviceId, roomNames: [lead.name, ...named.filter(room => room.id !== lead!.id).map(room => room.name)], how: "ready" };
}

/**
 * Gets Sonos rooms ready to play the household's Spotify: exactly these rooms
 * play together, led by one Spotify can see, and that room's Spotify Connect
 * id comes back for the play command. Counts as one speaker command.
 * `wake: false`: a room Spotify can't see answers spotify_not_found at once,
 * unless the room leading its group can play for it: it's never woken
 * (wakeForSpotify below: no transfer, no favorite) and no other room is
 * borrowed (readyOnce's idle helper), so nothing is added to what the
 * household remembers about failed wakes.
 */
export async function readyRoomsForSpotify(
  householdId: number,
  roomIds: string[],
  config: SonosAppConfig,
  store: SonosTokenStore,
  spotify: SpotifyLink | null,
  beforeChange: BeforeChange = Promise.resolve(),
  options: { wake?: boolean } = {},
): Promise<ReadyRooms> {
  if (!spotify) throw new SonosError("spotify_problem", "Spotify isn't connected");
  const ids = [...new Set(roomIds)].slice(0, MAX_PLACE_ROOMS);
  // Awaited later (or never, when Sonos fails first): don't let a refusal go unhandled meanwhile.
  beforeChange.catch(() => undefined);
  takeCommandSlot(householdId);
  const session = sonosSession(householdId, config, store);
  const ready = async () => {
    try {
      const done = await readyOnce(ids, session, spotify, householdId, beforeChange, options);
      // Spotify sees the room now: an earlier "can't reach it" no longer holds.
      wakeFailed.delete(householdId);
      return done;
    } catch (error) {
      if (!(error instanceof SonosError) || error.problem !== "group_changed") throw error;
      return await readyOnce(ids, session, spotify, householdId, beforeChange, options);
    }
  };
  try {
    try {
      return await ready();
    } catch (error) {
      if (!(error instanceof SonosError) || error.problem !== "spotify_not_found") throw error;
      if (options.wake === false) throw error;
      // Nothing is changed to reach the room unless the play itself is allowed.
      await beforeChange;
      return await wakeForSpotify(householdId, ids, session, ready, config, store, error, spotify);
    }
  } finally {
    forgetLook(householdId);
  }
}

// ── Waking a Sonos room for Spotify ─────────────────────────────────────────
// Sonos can't load Spotify content by id (its Control API only loads Sonos
// Favorites, Sonos playlists, a partner's own cloud queue, or radio URLs), and
// an idle Sonos room often isn't in Spotify's device list. Starting one of the
// household's Spotify favorites on the room makes it a Spotify speaker again;
// once Spotify lists it, the requested music replaces the favorite.

/** How long to wait for Spotify to list a woken room. Tests shorten it. */
export const SPOTIFY_WAKE = { tries: 8, gapMs: 1_000 };
/** A wake that didn't work isn't tried again for this long: it would only start the wrong music again. */
const WAKE_FAILED_KEEP_MS = 60 * 60_000;
const wakeFailed = new Map<number, { at: number; favoriteName: string; outcome: WakeOutcome; spotifyWaker: boolean; stillPlaying: boolean }>();
/** One wake at a time per household: repeated taps would otherwise each start one. */
const wakeRunning = new Set<number>();

/** Set when waking a room didn't make Spotify list it: usually a different Spotify account in the Sonos app. */
export function spotifyWakeFailed(householdId: number): { favoriteName: string; outcome: WakeOutcome; spotifyWaker: boolean; stillPlaying: boolean } | null {
  const failed = wakeFailed.get(householdId);
  return failed && Date.now() - failed.at < WAKE_FAILED_KEEP_MS ? failed : null;
}

export function forgetSpotifyWake(householdId: number): void {
  wakeFailed.delete(householdId);
}

export function forgetRoomSpeakers(householdId: number): void {
  forgetSpotifySpeakers(householdId);
  forgetSonosPlace(householdId);
  forgetSonosRooms(householdId);
}

/** Why the last wake didn't make Spotify see the room (for the reply and the logs; no names). */
export type WakeOutcome = "no_waker" | "favorites_failed" | "not_listed";

async function pollReady(ready: () => Promise<ReadyRooms>, tries: number): Promise<ReadyRooms | null> {
  for (let i = 0; i < tries; i++) {
    await new Promise(resolve => setTimeout(resolve, SPOTIFY_WAKE.gapMs));
    try {
      return await ready();
    } catch (error) {
      if (!(error instanceof SonosError) || error.problem !== "spotify_not_found") throw error;
    }
  }
  return null;
}

async function wakeForSpotify(
  householdId: number,
  ids: string[],
  session: SonosSession,
  ready: () => Promise<ReadyRooms>,
  config: SonosAppConfig,
  store: SonosTokenStore,
  notFound: SonosError,
  spotify: SpotifyLink,
): Promise<ReadyRooms> {
  // A wake that started music and still didn't work isn't repeated for a while; the other outcomes started nothing.
  if (spotifyWakeFailed(householdId)?.outcome === "not_listed") throw notFound;
  if (wakeRunning.has(householdId)) throw new SonosError("rate_limited", "A room is already being woken for Spotify");
  wakeRunning.add(householdId);
  try {
    // 1. A Spotify id this room had before: ask Spotify to move playback there, without playing yet.
    const { rooms } = await loadGroups(session);
    let known: string | undefined;
    for (const id of ids) {
      const room = rooms.find(item => item.id === id);
      known = room ? (await rememberedSpeakerFor(householdId, room.name))?.id : undefined;
      if (known) break;
    }
    if (known) {
      const api = spotifySession(householdId, spotify.config, spotify.store, "command");
      // Never move music someone is listening to on another device (a phone, the car): only when nothing plays.
      const now = await api.request("GET", "/me/player").catch(() => ({ is_playing: true })) as { is_playing?: boolean } | null;
      const moved = !now?.is_playing
        && await api.request("PUT", "/me/player", { device_ids: [known], play: false }).then(() => true, () => false);
      const woken = moved ? await pollReady(ready, 3) : null;
      if (woken) return { ...woken, how: "transfer" };
    }

    // 2. Start one of the household's favorites on the room, so Sonos signs it in to Spotify. A Spotify
    //    favorite does that; a Sonos playlist (which can be paused again) or another favorite is worth a try.
    let favoritesFailed = false;
    const favorites = await getSonosFavorites(householdId, config, store).catch(() => { favoritesFailed = true; return [] as SonosFavorite[]; });
    const isSpotify = (item: SonosFavorite) => /spotify/i.test(item.source ?? "");
    const waker = favorites.find(item => item.kind === "favorite" && isSpotify(item))
      ?? favorites.find(item => item.kind === "playlist")
      ?? favorites.find(item => item.kind === "favorite");
    if (!waker) {
      noteWakeFailed(householdId, favoritesFailed ? "favorites_failed" : "no_waker", null, favorites.length);
      throw notFound;
    }
    // Pauses what the wake started; false when Sonos refused (some live stations can't be paused).
    let stopped = true;
    const stop = async () => {
      try {
        const { rooms, groups } = await loadGroups(session);
        const lead = rooms.find(room => room.id === ids[0]);
        if (lead) await session.request("POST", `/groups/${encodeURIComponent(groupOf(groups, lead.id).id)}/playback/pause`);
      } catch {
        stopped = false;
      }
    };
    let woken: ReadyRooms | null = null;
    try {
      await playFavoriteOnce(ids, waker, session);
      woken = await pollReady(ready, SPOTIFY_WAKE.tries);
    } finally {
      // Whatever went wrong, the favorite we started doesn't keep playing.
      if (!woken) await stop();
    }
    if (!woken) noteWakeFailed(householdId, "not_listed", { name: waker.name, spotify: isSpotify(waker), stillPlaying: !stopped }, favorites.length);
    if (!woken) throw notFound;
    // A room reached through a borrowed helper while waking also lets the helper go if the play fails.
    return { ...woken, undoWake: async () => { await stop(); await woken.undoWake?.(); }, how: "wake" };
  } finally {
    wakeRunning.delete(householdId);
  }
}

function noteWakeFailed(householdId: number, outcome: WakeOutcome, waker: { name: string; spotify: boolean; stillPlaying: boolean } | null, favoriteCount: number): void {
  wakeFailed.set(householdId, { at: Date.now(), favoriteName: waker?.name ?? "", outcome, spotifyWaker: waker?.spotify ?? false, stillPlaying: waker?.stillPlaying ?? false });
  reportSpeakerEvent({ event: "wake_failed", householdId, outcome, favoriteCount, spotifyWaker: waker?.spotify ?? null });
}

/** What the server logs about getting rooms to play (counts, outcomes, times; never names). */
export type SpeakerEvent = Record<string, string | number | boolean | null> & { event: string; householdId: number };
let speakerEventReporter: (info: SpeakerEvent) => void = () => {};
/** Where speaker events go: the server logs them; tests can watch them. */
export function reportSpeakerEventsTo(report: (info: SpeakerEvent) => void): void {
  speakerEventReporter = report;
}
export function reportSpeakerEvent(info: SpeakerEvent): void {
  try {
    speakerEventReporter(info);
  } catch {
    // Reporting never breaks playing.
  }
}

// ── Keeping rooms ready ─────────────────────────────────────────────────────
// The room HomeHub last played in is the one most likely asked for next. When
// the wall screen polls and Spotify has stopped listing that room, and nothing
// at all is active on the household's Spotify, Spotify is asked to make the
// room's old id the current speaker, paused. No sound plays, and nothing that
// someone is listening to (on a phone, in the car, in another room) moves.

/**
 * How often, at most, a household's rooms are checked this way, and for how long after HomeHub last played
 * there: past that, a parent pressing play on their phone shouldn't start music in an empty room. Tests shorten it.
 */
export const KEEP_READY = { everyMs: 5 * 60_000, forMs: 60 * 60_000 };
const lastKeepReady = new Map<number, number>();
const lastPlayedRooms = new Map<number, { roomIds: string[]; at: number; refused: boolean }>();

/** Remembers where HomeHub just played, so that room is kept ready for a while. */
export function notePlayedIn(householdId: number, roomIds: string[]): void {
  if (roomIds.length) lastPlayedRooms.set(householdId, { roomIds: roomIds.slice(0, MAX_PLACE_ROOMS), at: Date.now(), refused: false });
}

export type KeepReadyOutcome = "throttled" | "no_room" | "stale" | "busy" | "in_use" | "listed" | "unknown_id" | "transferred" | "transfer_refused" | "failed";

/** Never throws; at most one look per KEEP_READY.everyMs per household. */
export async function keepRoomsReady(householdId: number, config: SonosAppConfig, store: SonosTokenStore, spotify: SpotifyLink | null): Promise<KeepReadyOutcome> {
  const now = Date.now();
  if (!spotify || now - (lastKeepReady.get(householdId) ?? 0) < KEEP_READY.everyMs) return "throttled";
  lastKeepReady.set(householdId, now);
  const last = lastPlayedRooms.get(householdId);
  const target = last?.roomIds[0];
  if (!last || !target) return "no_room";
  // Only for a while after a play there, and not again once Spotify refused the old id (until the next play).
  if (now - last.at > KEEP_READY.forMs || last.refused) return "stale";
  if (wakeRunning.has(householdId)) return "busy";
  let outcome: KeepReadyOutcome;
  try {
    const api = spotifySession(householdId, spotify.config, spotify.store);
    const [player, speakers, { rooms, groups }] = await Promise.all([
      api.request("GET", "/me/player") as Promise<{ device?: unknown; is_playing?: boolean } | null>,
      api.request("GET", "/me/player/devices").then(parseSpeakers),
      loadGroups(sonosSession(householdId, config, store)),
    ]);
    rememberSpotifySpeakers(householdId, speakers);
    const room = rooms.find(item => item.id === target);
    const group = room ? groups.find(item => item.roomIds.includes(room.id)) : undefined;
    if (!room) outcome = "no_room";
    else if (spotifySpeakerForRoom(room.name, speakers)) outcome = "listed";
    // Something is the current Spotify speaker (even paused), or the room is playing something else: leave it all alone.
    else if (player?.device || player?.is_playing) outcome = "busy";
    // Playing, or paused on something (someone pressed Pause): a transfer would put Spotify in its place, and a
    // Sonos speaker may start playing on a transfer even when asked not to. Only an idle room is kept ready.
    else if (group && group.playback !== "idle") outcome = "in_use";
    else {
      const known = await rememberedSpeakerFor(householdId, room.name);
      if (!known) outcome = "unknown_id";
      else {
        outcome = await api.request("PUT", "/me/player", { device_ids: [known.id], play: false })
          .then(() => "transferred" as const, () => "transfer_refused" as const);
        if (outcome === "transfer_refused") last.refused = true;
      }
    }
  } catch {
    outcome = "failed";
  }
  if (outcome === "transferred" || outcome === "transfer_refused" || outcome === "failed") reportSpeakerEvent({ event: "keep_ready", householdId, outcome });
  return outcome;
}

export function forgetKeepReady(householdId: number): void {
  lastKeepReady.delete(householdId);
  lastPlayedRooms.delete(householdId);
}

// ── Sonos Favorites and Sonos playlists ─────────────────────────────────────
// What a room can play without Spotify Connect: things the family saved in the
// Sonos app. Read and played only; HomeHub never adds, removes or edits them.

const FAVORITES_FRESH_MS = 30 * 60_000;
/** A failed read is remembered this long, so screens polling a failing Sonos don't add to its load. */
const FAVORITES_RETRY_MS = 60_000;
const favoritesCache = new Map<number, { at: number; value: Promise<SonosFavorite[]> }>();

const favoritesFailed = new Map<number, { at: number; error: unknown }>();

export function forgetSonosFavorites(householdId: number): void {
  favoritesCache.delete(householdId);
  favoritesFailed.delete(householdId);
}

/** The household's Sonos Favorites, then its Sonos playlists (cached half an hour). Throws SonosError. */
export async function getSonosFavorites(householdId: number, config: SonosAppConfig, store: SonosTokenStore): Promise<SonosFavorite[]> {
  const cached = favoritesCache.get(householdId);
  if (cached && Date.now() - cached.at < FAVORITES_FRESH_MS) return cached.value;
  const failed = favoritesFailed.get(householdId);
  if (failed && Date.now() - failed.at < FAVORITES_RETRY_MS) throw failed.error;
  const session = sonosSession(householdId, config, store);
  const value = (async () => {
    const household = encodeURIComponent(await session.sonosHouseholdId());
    const rawFavorites = await session.request("GET", `/households/${household}/favorites`);
    const favorites = parseSonosFavorites(rawFavorites);
    // Sonos playlists are a nice-to-have: favorites still work without them.
    const rawPlaylists = await session.request("GET", `/households/${household}/playlists`).catch(() => null);
    const playlists = parseSonosPlaylists(rawPlaylists);
    // Counts only: what Sonos sent against what was kept, to tell an empty list from one HomeHub can't read.
    const listed = (body: unknown, key: string) => { const items = (body as Record<string, unknown> | null)?.[key]; return Array.isArray(items) ? items.length : -1; };
    reportSpeakerEvent({
      event: "sonos_favorites", householdId,
      favoritesSent: listed(rawFavorites, "items"), favoritesKept: favorites.length,
      playlistsSent: listed(rawPlaylists, "playlists"), playlistsKept: playlists.length,
      spotifyFavorites: favorites.filter(item => /spotify/i.test(item.source ?? "")).length,
    });
    const all = [...favorites, ...playlists];
    noteVoiceNames(householdId, "favorites", all.map(item => item.name));
    return all;
  })();
  const entry = { at: Date.now(), value };
  favoritesCache.set(householdId, entry);
  value.catch(error => {
    if (favoritesCache.get(householdId) !== entry) return;
    favoritesCache.delete(householdId);
    favoritesFailed.set(householdId, { at: Date.now(), error });
  });
  return value;
}

async function playFavoriteOnce(roomIds: string[], item: SonosFavorite, session: SonosSession): Promise<string[]> {
  const { rooms, groups } = await loadGroups(session);
  const wanted = roomIds.map(id => rooms.find(room => room.id === id));
  if (wanted.length === 0 || wanted.some(room => !room)) throw new SonosError("unknown_room", "That room isn't in this Sonos system");
  const named = wanted as SonosRoom[];
  const lead = named[0];
  await groupExactly(session, lead, new Set(named.map(room => room.id)), groups);
  const group = groupOf((await loadGroups(session)).groups, lead.id);
  const path = `/groups/${encodeURIComponent(group.id)}/${item.kind === "playlist" ? "playlists" : "favorites"}`;
  await session.request("POST", path, item.kind === "playlist"
    ? { playlistId: item.id, action: "REPLACE", playOnCompletion: true }
    : { favoriteId: item.id, action: "REPLACE", playOnCompletion: true });
  return named.map(room => room.name);
}

/**
 * Plays one of the household's Sonos Favorites (or Sonos playlists) on exactly
 * these rooms, grouped. Only ids in the household's own list are accepted.
 * Counts as one speaker command. Resolves to the rooms' names.
 */
export async function playSonosFavorite(
  householdId: number,
  roomIds: string[],
  favorite: { kind: SonosFavorite["kind"]; id: string },
  config: SonosAppConfig,
  store: SonosTokenStore,
): Promise<{ item: SonosFavorite; roomNames: string[] }> {
  const ids = [...new Set(roomIds)].slice(0, MAX_PLACE_ROOMS);
  const item = (await getSonosFavorites(householdId, config, store)).find(entry => entry.kind === favorite.kind && entry.id === favorite.id);
  if (!item) throw new SonosError("unknown_favorite", "That isn't one of the household's Sonos Favorites");
  takeCommandSlot(householdId);
  const session = sonosSession(householdId, config, store);
  try {
    return { item, roomNames: await playFavoriteOnce(ids, item, session) };
  } catch (error) {
    if (!(error instanceof SonosError) || error.problem !== "group_changed") throw error;
    return { item, roomNames: await playFavoriteOnce(ids, item, session) };
  } finally {
    forgetLook(householdId);
    noteMusicChanged(householdId);
  }
}
