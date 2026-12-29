import { forgetPlayerCache, getMusicState, runMusicCommand, spotifyPausedHere, type LastLook, type MusicCommand, type MusicState } from "./kioskMusic";
import { lastSonosPlace, rememberSonosPlace } from "./lastSonosPlace";
import { forgetSonosStateCache, getSonosState, runSonosCommand, type SonosCommand, type SonosGroupState, type SonosState } from "./kioskSonos";
import { SonosError, type PlayModes, type SonosAppConfig, type SonosRoom, type SonosTokenStore } from "./sonosClient";
import { relayGroups } from "./sonosRelayNowPlaying";
import { SpotifyError, type SpotifyAppConfig, type SpotifyTokenStore } from "./spotifyClient";

// Pause, play (resume), next, previous and volume go to whatever is really
// playing. Music started from the Sonos app (Spotify inside Sonos, radio, a
// favorite) plays on a Sonos group that Spotify Connect can't control: Spotify
// may still report the song, but on a speaker it marks as restricted (so the
// Music tab sees no speaker), or on a session its own pause doesn't reach.
// Sending Spotify's pause there "worked" for a second on the screen and the
// music carried on. Sonos's own playback control reaches any source on the
// group, so a playing Sonos group gets the command through Sonos, unless
// Spotify is clearly playing on a speaker that isn't a Sonos room (a phone,
// a TV, this computer). One path for the Music tab and voice.

export type PlaybackControl =
  | { kind: "pause" }
  | { kind: "play" }
  | { kind: "next" }
  | { kind: "previous" }
  | { kind: "volume"; percent: number }
  // Shuffle and repeat for what's playing: playback state only, never the account.
  | { kind: "shuffle"; on: boolean }
  | { kind: "repeat"; mode: PlayModes["repeat"] };

export type PlaybackSource =
  | { via: "spotify" }
  | { via: "sonos"; roomId: string; groupId: string };

/** Where a control went, and for shuffle/repeat the modes now in force (the screen shows them only then). */
export type ControlResult = PlaybackSource & { playModes?: PlayModes };

const NO_MODES: PlayModes = { shuffle: false, repeat: "off" };

/**
 * `lastLook` set: Spotify couldn't be asked (its limit is on), so whether it plays, and where, isn't known.
 * `pausedHere`: HomeHub paused Spotify itself, and nothing else was played or controlled since.
 */
type SpotifyView = (Pick<MusicState, "nowPlaying" | "speakers"> & { lastLook?: LastLook | null; pausedHere?: boolean }) | null;
type SonosView = Pick<SonosState, "rooms" | "groups"> | null;

/** "Kitchen + 1" is Spotify's name for the Kitchen leading a Sonos group. */
function placeName(name: string): string {
  return name.replace(/\s*\+\s*\d+\s*$/, "").trim().toLowerCase();
}

function isSonosRoom(name: string, rooms: SonosRoom[]): boolean {
  const wanted = placeName(name);
  return rooms.some(room => placeName(room.name) === wanted);
}

/** Why a control went where it did: a short code for the logs (no names). */
export type PickReason =
  | "spotify_playing_elsewhere" // Spotify playing on a phone, TV or computer: never taken over
  | "playing_group" // a Sonos group playing
  | "last_group" // the Sonos group that last played or was last controlled here, paused
  | "paused_group" // a Sonos group paused with music on it
  | "spotify_paused_elsewhere" // Spotify paused on another device, no Sonos group of ours to resume
  | "spotify"; // nothing on Sonos: Spotify, as it always was

/**
 * Where a control should go. `spotify` is Spotify's view (null when Spotify
 * isn't set up or didn't answer), `sonos` the Sonos groups (null likewise),
 * `lastRoomIds` the rooms that last played or were last controlled from here
 * (lib/lastSonosPlace.ts). The same rule as the screen's
 * (home-hub-web components/kiosk/musicNow.ts whatsPlaying).
 */
export function pickPlaybackSourceWhy(control: PlaybackControl, spotify: SpotifyView, sonos: SonosView, lastRoomIds: string[] = []): { source: PlaybackSource; why: PickReason } {
  const groups = sonos?.groups ?? [];
  const rooms = sonos?.rooms ?? [];
  const now = spotify?.nowPlaying ?? null;
  // A speaker Spotify can control (restricted ones are left out when Spotify's answer is read).
  const spotifySpeaker = now?.speaker ?? null;
  const spotifyElsewhere = !!spotifySpeaker && !isSonosRoom(spotifySpeaker.name, rooms);
  const playingElsewhere = spotifyElsewhere && !!now?.isPlaying;
  const pausedElsewhere = spotifyElsewhere && !now?.isPlaying;
  const toSonos = (group: SonosGroupState, why: PickReason) => ({ source: { via: "sonos" as const, roomId: group.coordinatorId, groupId: group.id }, why });
  const toSpotify = (why: PickReason) => ({ source: { via: "spotify" as const }, why });
  const spotifyRoom = spotifySpeaker ? rooms.find(room => placeName(room.name) === placeName(spotifySpeaker.name)) : null;
  const last = lastRoomIds.length ? groups.find(group => group.playback !== "idle" && group.roomIds.some(id => lastRoomIds.includes(id))) : undefined;

  if (playingElsewhere) return toSpotify("spotify_playing_elsewhere");

  const playing = groups.filter(group => group.playback === "playing");
  if (playing.length > 0) {
    // Spotify's playing room's group, else the one last played here, else the first playing group.
    const group = (spotifyRoom && playing.find(item => item.roomIds.includes(spotifyRoom.id)))
      ?? (last?.playback === "playing" ? last : undefined) ?? playing[0];
    return toSonos(group, "playing_group");
  }

  // Nothing playing on Sonos, and Spotify can't be asked: if anything plays, it's Spotify, so a Pause goes there. And after
  // HomeHub's own Pause there, so does what follows: not to some group on Sonos that was paused before it.
  if (spotify?.lastLook && (control.kind === "pause" || spotify.pausedHere)) return toSpotify("spotify");

  // Nothing playing on Sonos. The group last played or paused here wins over a paused Spotify session on another
  // device (that session is often hours old); with no such group, a session paused elsewhere is resumed there.
  if (last?.playback === "paused") return toSonos(last, "last_group");
  if (pausedElsewhere) return toSpotify("spotify_paused_elsewhere");
  if (control.kind === "play" || control.kind === "shuffle" || control.kind === "repeat") {
    const pausedGroups = groups.filter(group => group.playback === "paused" && group.nowPlaying);
    const paused = (spotifyRoom && pausedGroups.find(group => group.roomIds.includes(spotifyRoom.id))) ?? pausedGroups[0];
    if (paused) return toSonos(paused, "paused_group");
  }
  return toSpotify("spotify");
}

export function pickPlaybackSource(control: PlaybackControl, spotify: SpotifyView, sonos: SonosView, lastRoomIds: string[] = []): PlaybackSource {
  return pickPlaybackSourceWhy(control, spotify, sonos, lastRoomIds).source;
}

export interface ControlDeps {
  spotify: { config: SpotifyAppConfig; store: SpotifyTokenStore } | null;
  sonos: { config: SonosAppConfig; store: SonosTokenStore } | null;
}

/** What a control did, for the one log line per control (codes only). */
export interface ControlTrace {
  via?: "sonos" | "spotify"; why?: PickReason | "fallback"; outcome?: "ok" | "already_paused";
  /** The group had a fresh report from the wall screen app's relay (most likely music the relay started). */
  relay?: boolean;
}

const RECHECK_GAP_MS = 2_000;
/** When a "paused already" Pause last re-read the speakers, per household (one number each). */
const recheckedAt = new Map<number, number>();

/** Sonos is busy (429) or down for a moment, but its last answer or the relay's rooms still say what's on where. */
function standsIn(state: SonosState & { error: SonosError | null }): boolean {
  return isPassing(state.error) && state.rooms.length > 0;
}
function isPassing(error: unknown): boolean {
  return error instanceof SonosError && (error.problem === "rate_limited" || error.problem === "unavailable");
}

/**
 * Whether Spotify's own control may be tried after Sonos and the relay both failed: only a control that's safe
 * to repeat (never a skip: a lost answer may have skipped already), and never past HomeHub's own limit.
 */
function spotifyMayTry(control: PlaybackControl, error: unknown): boolean {
  return control.kind !== "next" && control.kind !== "previous" && isPassing(error) && !(error as SonosError).ownLimit;
}

/** A control goes by what's playing and where; the speaker list may be a little old. */
const SPEAKERS_OK_MS = 60_000;

async function readStates(householdId: number, deps: ControlDeps) {
  return Promise.all([
    deps.spotify ? getMusicState(householdId, deps.spotify.config, deps.spotify.store, { speakersMs: SPEAKERS_OK_MS })
      // Spotify asked for a break: what's on isn't known (`lastLook`), and the control itself may still try.
      .then(state => (state.error && state.error.problem !== "rate_limited" ? null : { ...state, pausedHere: spotifyPausedHere(householdId) }), () => null) : null,
    deps.sonos ? getSonosState(householdId, deps.sonos.config, deps.sonos.store).then(state => (state.error && !standsIn(state) ? null : state), () => null) : null,
  ] as const);
}

function nothingPlaying(spotify: SpotifyView, sonos: SonosView): boolean {
  return !spotify?.nowPlaying?.isPlaying && !(sonos?.groups ?? []).some(group => group.playback === "playing");
}

/**
 * Sends a control to what's really playing. Resolves with where it went;
 * throws SpotifyError or SonosError (with a problem the screen can explain).
 */
export async function controlPlayback(householdId: number, control: PlaybackControl, deps: ControlDeps, trace: ControlTrace = {}): Promise<ControlResult> {
  let [spotify, sonos] = await readStates(householdId, deps);
  if (control.kind === "pause" && nothingPlaying(spotify, sonos) && Date.now() - (recheckedAt.get(householdId) ?? 0) >= RECHECK_GAP_MS) {
    // Looks paused already: look again without the short caches (music may have started a moment ago).
    // At most once every 2 s per household, so repeated Pause taps can't hammer Spotify or Sonos.
    recheckedAt.set(householdId, Date.now());
    forgetPlayerCache(householdId);
    if (deps.sonos) forgetSonosStateCache(householdId);
    [spotify, sonos] = await readStates(householdId, deps);
  }
  const { source, why } = pickPlaybackSourceWhy(control, spotify, sonos, lastSonosPlace(householdId));
  trace.via = source.via;
  trace.why = why;
  // Pause with nothing playing anywhere: it's paused already. Saying so beats sending a pause that
  // Sonos or Spotify refuses ("Pick some music first" for a pause was the old answer).
  // Unless Spotify couldn't be asked: then the Pause is always sent to it, whatever its last look said.
  const cantTell = source.via === "spotify" && !!spotify?.lastLook;
  if (control.kind === "pause" && nothingPlaying(spotify, sonos) && !cantTell) {
    trace.outcome = "already_paused";
    return source;
  }
  if (source.via === "sonos" && deps.sonos) {
    const group = sonos?.groups.find(item => item.id === source.groupId);
    trace.relay = relayGroups(householdId).has(source.roomId);
    const playModes = modesAfter(control, group?.playModes ?? NO_MODES);
    try {
      await runSonosCommand(householdId, sonosCommand(control, source.roomId, playModes), deps.sonos.config, deps.sonos.store);
    } catch (error) {
      // Neither Sonos nor the relay could: Spotify's own control, when its speaker is a room in this group (an
      // old session elsewhere, or on a restricted speaker, takes a pause and changes nothing).
      const speaker = spotify?.nowPlaying?.isPlaying ? spotify.nowPlaying.speaker : null;
      const room = speaker && sonos?.rooms.find(item => placeName(item.name) === placeName(speaker.name));
      if (!spotifyMayTry(control, error) || !deps.spotify || !speaker || !room || !group?.roomIds.includes(room.id)) throw error;
      await runMusicCommand(householdId, spotifyCommand(control, speaker.id), deps.spotify.config, deps.spotify.store).catch(() => { throw error; });
      trace.via = "spotify";
      trace.why = "fallback";
      trace.outcome = "ok";
      return playModes ? { via: "spotify", playModes } : { via: "spotify" };
    }
    if (group) rememberSonosPlace(householdId, group.roomIds);
    trace.outcome = "ok";
    return playModes ? { ...source, playModes } : source;
  }
  if (!deps.spotify) throw new SpotifyError("not_connected", "Spotify isn't set up");
  try {
    await runMusicCommand(householdId, spotifyCommand(control), deps.spotify.config, deps.spotify.store);
    const playModes = modesAfter(control, (spotify?.nowPlaying ?? spotify?.lastLook?.nowPlaying)?.playModes ?? NO_MODES);
    trace.outcome = "ok";
    return playModes ? { via: "spotify", playModes } : { via: "spotify" };
  } catch (error) {
    // A Pause sent without knowing what's on, and Spotify has no speaker on at all: paused already.
    if (control.kind === "pause" && cantTell && error instanceof SpotifyError && error.problem === "no_device") {
      trace.outcome = "already_paused";
      return source;
    }
    // Spotify can't control it (a restricted speaker, or no speaker of its own): a Sonos group with music on it can.
    const fallback = deps.sonos && error instanceof SpotifyError && (error.problem === "restricted" || error.problem === "no_device")
      ? (sonos?.groups ?? []).find(group => (control.kind === "play" ? group.playback === "paused" && group.nowPlaying : group.playback === "playing"))
      : undefined;
    if (!fallback || !deps.sonos) throw error;
    trace.via = "sonos";
    trace.why = "fallback";
    const playModes = modesAfter(control, fallback.playModes ?? NO_MODES);
    await runSonosCommand(householdId, sonosCommand(control, fallback.coordinatorId, playModes), deps.sonos.config, deps.sonos.store);
    rememberSonosPlace(householdId, fallback.roomIds);
    trace.outcome = "ok";
    const went: PlaybackSource = { via: "sonos", roomId: fallback.coordinatorId, groupId: fallback.id };
    return playModes ? { ...went, playModes } : went;
  }
}

/**
 * What to tell the family when the speakers refused a control: what really went wrong for that
 * control, not "pick some music first" for a pause. Null: the problem's usual message fits.
 */
export function controlFailedMessage(control: PlaybackControl, error: unknown): string | null {
  const refused = (error instanceof SonosError && error.problem === "failed") || (error instanceof SpotifyError && error.problem === "restricted");
  if (!refused) return null;
  switch (control.kind) {
    case "pause": return "The speakers wouldn't pause what's on. Some sources, like a TV or line-in, can't be paused from here. Try the Sonos app.";
    case "play": return "There's nothing paused to resume. Pick some music first.";
    case "next": case "previous": return "What's on can't skip from here, like radio or a TV.";
    case "volume": return "That speaker's volume is fixed, so it can't change from here.";
    default: return "What's on doesn't allow that from here.";
  }
}

/** The modes after a shuffle or repeat control (the other mode is kept); null for every other control. */
export function modesAfter(control: PlaybackControl, before: PlayModes): PlayModes | null {
  if (control.kind === "shuffle") return { ...before, shuffle: control.on };
  if (control.kind === "repeat") return { ...before, repeat: control.mode };
  return null;
}

function sonosCommand(control: PlaybackControl, roomId: string, playModes: PlayModes | null, withRooms?: string[]): SonosCommand {
  if (control.kind === "volume") return { kind: "volume", roomId, percent: Math.max(0, Math.min(100, Math.round(control.percent))), ...(withRooms ? { withRooms } : {}) };
  if (control.kind === "shuffle" || control.kind === "repeat") return { kind: "playMode", roomId, playModes: playModes ?? NO_MODES };
  return { kind: control.kind, roomId };
}

/** Spotify's command for a control; `onDevice` keeps it to that one speaker (a play then resumes there). */
function spotifyCommand(control: PlaybackControl, onDevice?: string): MusicCommand {
  const only = onDevice ? { onDevice } : {};
  switch (control.kind) {
    case "play": return { kind: "play", playlistId: null, deviceId: onDevice ?? null };
    case "volume": return { kind: "volume", percent: control.percent, ...only };
    case "shuffle": return { kind: "shuffle", on: control.on, ...only };
    case "repeat": return { kind: "repeat", mode: control.mode, ...only };
    default: return { kind: control.kind, ...only };
  }
}

// ── One place only (the gym screen, lib/gymMusic.ts) ─────────────────────────
//
// A screen that may only play in and control its own rooms: the same controls,
// sent the same way (Sonos for a Sonos group with music on it, else Spotify,
// with the same pause hold), but only when the music is in those rooms. Music
// playing anywhere else is never touched: with nothing there, Pause is
// "paused already" and the rest are refused. The place is the screen's stored
// one (lib/gymScreen.ts), never anything in the request.

/**
 * A screen's own place: one or more Sonos rooms (player ids, "Sport Court" and "Sport Court 2"), which a
 * play groups together (lib/playInRooms.ts) and the controls reach as the group they're in. `roomNames`
 * are the names saved with them, for when Sonos doesn't answer.
 */
export interface PlaybackPlace {
  roomIds: string[];
  roomNames: string[];
}

/** Why a control in one place went where it did (log codes, no names). */
export type PlacePickReason = "room_group" | "spotify_on_room" | "nothing_here";

/** The Sonos groups the place's rooms are in now, each once, in the place's room order. */
export function placeGroups(place: PlaybackPlace, sonos: SonosView): SonosGroupState[] {
  const found: SonosGroupState[] = [];
  for (const id of place.roomIds) {
    const group = (sonos?.groups ?? []).find(item => item.roomIds.includes(id));
    if (group && !found.includes(group)) found.push(group);
  }
  return found;
}

/** The Spotify speaker that is this place right now, if Spotify's playing (or paused) session is on it. */
function spotifyHere(place: PlaybackPlace, spotify: SpotifyView, rooms: SonosRoom[], groups: SonosGroupState[]) {
  const speaker = spotify?.nowPlaying?.speaker ?? null;
  if (!speaker) return null;
  // Spotify names a Sonos group by its leading room ("Kitchen + 1"): ours if that room is one of ours or
  // leads a group one of ours is in.
  const room = rooms.find(item => placeName(item.name) === placeName(speaker.name));
  if (room) return place.roomIds.includes(room.id) || groups.some(group => group.roomIds.includes(room.id)) ? speaker : null;
  // Sonos didn't answer: Spotify's speaker by one of our rooms' saved names.
  return rooms.length === 0 && place.roomNames.some(name => placeName(name) === placeName(speaker.name)) ? speaker : null;
}

/**
 * What a place has on now: its groups, Spotify's speaker (and its group) when Spotify's session is on one
 * of them, and the group its controls go to: the one playing (Spotify's first), else one paused on
 * something, else one paused, else the first room's. After the screen plays, its rooms are one group.
 */
export function placeNow(place: PlaybackPlace, spotify: SpotifyView, sonos: SonosView) {
  const rooms = sonos?.rooms ?? [];
  const groups = placeGroups(place, sonos);
  const here = spotifyHere(place, spotify, rooms, groups);
  const spotifyRoom = here ? rooms.find(item => placeName(item.name) === placeName(here.name)) : undefined;
  const spotifyGroup = spotifyRoom ? groups.find(group => group.roomIds.includes(spotifyRoom.id)) : undefined;
  const rank = (group: SonosGroupState) => group.playback === "playing" ? (group === spotifyGroup ? 0 : 1)
    : group.playback === "paused" ? (group.nowPlaying ? 2 : 3) : 4;
  const group = groups.length ? [...groups].sort((a, b) => rank(a) - rank(b))[0] : undefined;
  return { groups, group, spotify: here, spotifyGroup };
}

/**
 * Where a control for one place goes: its rooms' Sonos group when that has music on it (playing or
 * paused), else Spotify when its session is on that place (sent to that speaker only), else nowhere.
 */
export function pickPlaceSourceWhy(control: PlaybackControl, spotify: SpotifyView, sonos: SonosView, place: PlaybackPlace): { source: PlaybackSource | null; onDevice: string | null; why: PlacePickReason } {
  const { group, spotify: here } = placeNow(place, spotify, sonos);
  const nothing = { source: null, onDevice: null, why: "nothing_here" as const };
  if (group && group.playback !== "idle") {
    // A paused group plays again only when it has something on it (as the household's rule).
    if (control.kind === "play" && group.playback === "paused" && !group.nowPlaying && !here) return nothing;
    return { source: { via: "sonos", roomId: group.coordinatorId, groupId: group.id }, onDevice: null, why: "room_group" };
  }
  if (here) return { source: { via: "spotify" }, onDevice: here.id, why: "spotify_on_room" };
  // An idle place's own volume can still be set (its first room's group; nothing else changes).
  if (group && control.kind === "volume") return { source: { via: "sonos", roomId: group.coordinatorId, groupId: group.id }, onDevice: null, why: "room_group" };
  return nothing;
}

function playingIn(place: PlaybackPlace, spotify: SpotifyView, sonos: SonosView): boolean {
  const { groups, spotify: here } = placeNow(place, spotify, sonos);
  if (groups.some(group => group.playback === "playing")) return true;
  return !spotify?.lastLook && !!spotify?.nowPlaying?.isPlaying && !!here;
}

/**
 * The place's own room to name in a command, never the group's leader: the grouping may be old while Sonos is
 * busy, and Sonos and the relay both find the room's current group themselves.
 */
function ownRoomIn(place: PlaybackPlace, group: SonosGroupState | undefined): string | undefined {
  return place.roomIds.find(id => group?.roomIds.includes(id));
}

/**
 * readStates for one place. While Spotify can't be asked, its last look only says which speaker a command is for:
 * it's sent to that one speaker, so it can't reach music anywhere else. While the groups may be old, Spotify counts only on one of the
 * place's own rooms by name.
 */
async function readPlaceStates(householdId: number, place: PlaybackPlace, deps: ControlDeps) {
  const [read, sonos] = await readStates(householdId, deps);
  const spotify: SpotifyView = read?.lastLook ? { ...read, ...read.lastLook } : read;
  const speaker = spotify?.nowPlaying?.speaker;
  if (!sonos?.error || !speaker) return [spotify, sonos] as const;
  const names = [...place.roomNames, ...sonos.rooms.filter(room => place.roomIds.includes(room.id)).map(room => room.name)];
  return [names.some(name => placeName(name) === placeName(speaker.name)) ? spotify : null, sonos] as const;
}

/** What a control in one place did, for its one log line (codes only). */
export interface PlaceControlTrace {
  via?: "sonos" | "spotify"; why?: PlacePickReason | "fallback"; outcome?: "ok" | "already_paused" | "nothing_here";
}

/**
 * Sends a control to the music in one place only. Resolves with where it went, or null when nothing is
 * there to control (trace.outcome says whether a Pause found it paused already). Throws SpotifyError or
 * SonosError like controlPlayback.
 */
export async function controlPlaybackIn(householdId: number, place: PlaybackPlace, control: PlaybackControl, deps: ControlDeps, trace: PlaceControlTrace = {}): Promise<ControlResult | null> {
  let [spotify, sonos] = await readPlaceStates(householdId, place, deps);
  if (control.kind === "pause" && !playingIn(place, spotify, sonos) && Date.now() - (recheckedAt.get(householdId) ?? 0) >= RECHECK_GAP_MS) {
    // Looks paused already: look again without the short caches, as controlPlayback does (same 2 s gap).
    recheckedAt.set(householdId, Date.now());
    forgetPlayerCache(householdId);
    if (deps.sonos) forgetSonosStateCache(householdId);
    [spotify, sonos] = await readPlaceStates(householdId, place, deps);
  }
  const { source, onDevice, why } = pickPlaceSourceWhy(control, spotify, sonos, place);
  // Spotify's to pause here, but it couldn't be asked: sent, as controlPlayback does.
  if (control.kind === "pause" && !playingIn(place, spotify, sonos) && !(source?.via === "spotify" && spotify?.lastLook)) {
    trace.outcome = "already_paused";
    return null;
  }
  trace.why = why;
  if (!source) {
    trace.outcome = "nothing_here";
    return null;
  }
  trace.via = source.via;
  if (source.via === "sonos") {
    if (!deps.sonos) throw new SonosError("not_connected", "Sonos isn't set up");
    const group = sonos?.groups.find(item => item.id === source.groupId);
    const playModes = modesAfter(control, group?.playModes ?? NO_MODES);
    try {
      await runSonosCommand(householdId, sonosCommand(control, ownRoomIn(place, group) ?? source.roomId, playModes, place.roomIds), deps.sonos.config, deps.sonos.store);
    } catch (error) {
      // As controlPlayback, but only for Spotify playing in this place, on its speaker.
      const here = placeNow(place, spotify, sonos).spotify;
      if (!spotifyMayTry(control, error) || !deps.spotify || !here || spotify?.lastLook || !spotify?.nowPlaying?.isPlaying) throw error;
      await runMusicCommand(householdId, spotifyCommand(control, here.id), deps.spotify.config, deps.spotify.store).catch(() => { throw error; });
      trace.via = "spotify";
      trace.why = "fallback";
      trace.outcome = "ok";
      return playModes ? { via: "spotify", playModes } : { via: "spotify" };
    }
    trace.outcome = "ok";
    return playModes ? { ...source, playModes } : source;
  }
  if (!deps.spotify) throw new SpotifyError("not_connected", "Spotify isn't set up");
  try {
    await runMusicCommand(householdId, spotifyCommand(control, onDevice ?? undefined), deps.spotify.config, deps.spotify.store);
    const playModes = modesAfter(control, (spotify?.nowPlaying ?? spotify?.lastLook?.nowPlaying)?.playModes ?? NO_MODES);
    trace.outcome = "ok";
    return playModes ? { via: "spotify", playModes } : { via: "spotify" };
  } catch (error) {
    // As controlPlayback: no speaker on at all is paused already.
    if (control.kind === "pause" && spotify?.lastLook && error instanceof SpotifyError && error.problem === "no_device") {
      trace.outcome = "already_paused";
      return null;
    }
    // Spotify can't control it (a restricted speaker): the place's Sonos group can, if it has music on it.
    const { group } = placeNow(place, spotify, sonos);
    const fallback = deps.sonos && group && error instanceof SpotifyError && (error.problem === "restricted" || error.problem === "no_device")
      && (control.kind === "play" ? group.playback === "paused" && group.nowPlaying : group.playback === "playing")
      ? group : undefined;
    if (!fallback || !deps.sonos) throw error;
    trace.via = "sonos";
    trace.why = "fallback";
    const playModes = modesAfter(control, fallback.playModes ?? NO_MODES);
    await runSonosCommand(householdId, sonosCommand(control, ownRoomIn(place, fallback) ?? fallback.coordinatorId, playModes, place.roomIds), deps.sonos.config, deps.sonos.store);
    trace.outcome = "ok";
    const went: PlaybackSource = { via: "sonos", roomId: fallback.coordinatorId, groupId: fallback.id };
    return playModes ? { ...went, playModes } : went;
  }
}

/** A short, data-free code for logs: which side refused and why. */
export function controlProblem(error: unknown): string {
  if (error instanceof SpotifyError) return `spotify:${error.problem}`;
  if (error instanceof SonosError) return `sonos:${error.problem}`;
  return "unknown";
}
