import { forgetPlayerCache, getMusicState, runMusicCommand, type MusicCommand, type MusicState } from "./kioskMusic";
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

type SpotifyView = Pick<MusicState, "nowPlaying" | "speakers"> | null;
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

async function readStates(householdId: number, deps: ControlDeps) {
  return Promise.all([
    deps.spotify ? getMusicState(householdId, deps.spotify.config, deps.spotify.store).then(state => (state.error ? null : state), () => null) : null,
    deps.sonos ? getSonosState(householdId, deps.sonos.config, deps.sonos.store).then(state => (state.error ? null : state), () => null) : null,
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
  if (control.kind === "pause" && nothingPlaying(spotify, sonos)) {
    trace.outcome = "already_paused";
    return source;
  }
  if (source.via === "sonos" && deps.sonos) {
    const group = sonos?.groups.find(item => item.id === source.groupId);
    trace.relay = relayGroups(householdId).has(source.roomId);
    const playModes = modesAfter(control, group?.playModes ?? NO_MODES);
    await runSonosCommand(householdId, sonosCommand(control, source.roomId, playModes), deps.sonos.config, deps.sonos.store);
    if (group) rememberSonosPlace(householdId, group.roomIds);
    trace.outcome = "ok";
    return playModes ? { ...source, playModes } : source;
  }
  if (!deps.spotify) throw new SpotifyError("not_connected", "Spotify isn't set up");
  try {
    await runMusicCommand(householdId, spotifyCommand(control), deps.spotify.config, deps.spotify.store);
    const playModes = modesAfter(control, spotify?.nowPlaying?.playModes ?? NO_MODES);
    trace.outcome = "ok";
    return playModes ? { via: "spotify", playModes } : { via: "spotify" };
  } catch (error) {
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

function sonosCommand(control: PlaybackControl, roomId: string, playModes: PlayModes | null): SonosCommand {
  if (control.kind === "volume") return { kind: "volume", roomId, percent: Math.max(0, Math.min(100, Math.round(control.percent))) };
  if (control.kind === "shuffle" || control.kind === "repeat") return { kind: "playMode", roomId, playModes: playModes ?? NO_MODES };
  return { kind: control.kind, roomId };
}

function spotifyCommand(control: PlaybackControl): MusicCommand {
  switch (control.kind) {
    case "play": return { kind: "play", playlistId: null, deviceId: null };
    case "volume": return { kind: "volume", percent: control.percent };
    case "shuffle": return { kind: "shuffle", on: control.on };
    case "repeat": return { kind: "repeat", mode: control.mode };
    default: return { kind: control.kind };
  }
}

/** A short, data-free code for logs: which side refused and why. */
export function controlProblem(error: unknown): string {
  if (error instanceof SpotifyError) return `spotify:${error.problem}`;
  if (error instanceof SonosError) return `sonos:${error.problem}`;
  return "unknown";
}
