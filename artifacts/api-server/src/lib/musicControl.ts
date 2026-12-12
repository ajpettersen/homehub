import { getMusicState, runMusicCommand, type MusicCommand, type MusicState } from "./kioskMusic";
import { getSonosState, runSonosCommand, type SonosCommand, type SonosGroupState, type SonosState } from "./kioskSonos";
import { SonosError, type PlayModes, type SonosAppConfig, type SonosRoom, type SonosTokenStore } from "./sonosClient";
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

/**
 * Where a control should go. `spotify` is Spotify's view (null when Spotify
 * isn't set up or didn't answer), `sonos` the Sonos groups (null likewise).
 */
export function pickPlaybackSource(control: PlaybackControl, spotify: SpotifyView, sonos: SonosView): PlaybackSource {
  const groups = sonos?.groups ?? [];
  const rooms = sonos?.rooms ?? [];
  const now = spotify?.nowPlaying ?? null;
  // A speaker Spotify can control (restricted ones are left out when Spotify's answer is read).
  const spotifySpeaker = now?.speaker ?? null;
  const spotifyElsewhere = !!spotifySpeaker && !isSonosRoom(spotifySpeaker.name, rooms);
  const toSonos = (group: SonosGroupState | undefined): PlaybackSource | null =>
    group ? { via: "sonos", roomId: group.coordinatorId, groupId: group.id } : null;

  if (control.kind === "play") {
    // Resume: Spotify paused on a speaker it controls, else a Sonos group paused with something on it.
    if (spotifySpeaker && now && !now.isPlaying && spotifyElsewhere) return { via: "spotify" };
    const pausedGroups = groups.filter(group => group.playback === "paused" && group.nowPlaying);
    const spotifyRoom = spotifySpeaker ? rooms.find(room => placeName(room.name) === placeName(spotifySpeaker.name)) : null;
    const paused = (spotifyRoom && pausedGroups.find(group => group.roomIds.includes(spotifyRoom.id))) ?? pausedGroups[0];
    if (paused && !(spotifySpeaker && spotifyElsewhere)) return toSonos(paused)!;
    return { via: "spotify" };
  }

  const playing = groups.filter(group => group.playback === "playing");
  if (playing.length === 0 && (control.kind === "shuffle" || control.kind === "repeat") && !(spotifySpeaker && spotifyElsewhere)) {
    // Shuffle or repeat while paused: the paused group with music on it (Spotify's room's first).
    const spotifyRoom = spotifySpeaker ? rooms.find(room => placeName(room.name) === placeName(spotifySpeaker.name)) : null;
    const pausedGroups = groups.filter(group => group.playback === "paused" && group.nowPlaying);
    const paused = (spotifyRoom && pausedGroups.find(group => group.roomIds.includes(spotifyRoom.id))) ?? pausedGroups[0];
    if (paused) return toSonos(paused)!;
  }
  if (playing.length > 0) {
    // Spotify playing on a phone, TV or computer: that's what the screen shows and controls.
    if (spotifyElsewhere && now?.isPlaying) return { via: "spotify" };
    // Spotify's playing speaker is a Sonos room: that room's group, else the first playing group.
    const speakerRoom = spotifySpeaker ? rooms.find(room => placeName(room.name) === placeName(spotifySpeaker.name)) : null;
    const group = (speakerRoom && playing.find(item => item.roomIds.includes(speakerRoom.id))) ?? playing[0];
    return toSonos(group)!;
  }
  return { via: "spotify" };
}

export interface ControlDeps {
  spotify: { config: SpotifyAppConfig; store: SpotifyTokenStore } | null;
  sonos: { config: SonosAppConfig; store: SonosTokenStore } | null;
}

/**
 * Sends a control to what's really playing. Resolves with where it went;
 * throws SpotifyError or SonosError (with a problem the screen can explain).
 */
export async function controlPlayback(householdId: number, control: PlaybackControl, deps: ControlDeps): Promise<ControlResult> {
  const [spotify, sonos] = await Promise.all([
    deps.spotify ? getMusicState(householdId, deps.spotify.config, deps.spotify.store).then(state => (state.error ? null : state), () => null) : null,
    deps.sonos ? getSonosState(householdId, deps.sonos.config, deps.sonos.store).then(state => (state.error ? null : state), () => null) : null,
  ]);
  const source = pickPlaybackSource(control, spotify, sonos);
  if (source.via === "sonos" && deps.sonos) {
    const before = sonos?.groups.find(group => group.id === source.groupId)?.playModes ?? NO_MODES;
    const playModes = modesAfter(control, before);
    await runSonosCommand(householdId, sonosCommand(control, source.roomId, playModes), deps.sonos.config, deps.sonos.store);
    return playModes ? { ...source, playModes } : source;
  }
  if (!deps.spotify) throw new SpotifyError("not_connected", "Spotify isn't set up");
  try {
    await runMusicCommand(householdId, spotifyCommand(control), deps.spotify.config, deps.spotify.store);
    const playModes = modesAfter(control, spotify?.nowPlaying?.playModes ?? NO_MODES);
    return playModes ? { via: "spotify", playModes } : { via: "spotify" };
  } catch (error) {
    // Spotify can't control it (a restricted speaker, or no speaker of its own): a Sonos group with music on it can.
    const fallback = deps.sonos && error instanceof SpotifyError && (error.problem === "restricted" || error.problem === "no_device")
      ? (sonos?.groups ?? []).find(group => (control.kind === "play" ? group.playback === "paused" && group.nowPlaying : group.playback === "playing"))
      : undefined;
    if (!fallback || !deps.sonos) throw error;
    const playModes = modesAfter(control, fallback.playModes ?? NO_MODES);
    await runSonosCommand(householdId, sonosCommand(control, fallback.coordinatorId, playModes), deps.sonos.config, deps.sonos.store);
    const went: PlaybackSource = { via: "sonos", roomId: fallback.coordinatorId, groupId: fallback.id };
    return playModes ? { ...went, playModes } : went;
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
