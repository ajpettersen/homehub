import { getMusicState, runMusicCommand, type MusicState } from "./kioskMusic";
import { getSonosState, runSonosCommand, type SonosGroupState, type SonosState } from "./kioskSonos";
import { SonosError, type SonosAppConfig, type SonosRoom, type SonosTokenStore } from "./sonosClient";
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
  | { kind: "volume"; percent: number };

export type PlaybackSource =
  | { via: "spotify" }
  | { via: "sonos"; roomId: string; groupId: string };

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
export async function controlPlayback(householdId: number, control: PlaybackControl, deps: ControlDeps): Promise<PlaybackSource> {
  const [spotify, sonos] = await Promise.all([
    deps.spotify ? getMusicState(householdId, deps.spotify.config, deps.spotify.store).then(state => (state.error ? null : state), () => null) : null,
    deps.sonos ? getSonosState(householdId, deps.sonos.config, deps.sonos.store).then(state => (state.error ? null : state), () => null) : null,
  ]);
  const source = pickPlaybackSource(control, spotify, sonos);
  if (source.via === "sonos" && deps.sonos) {
    await runSonosCommand(householdId, sonosCommand(control, source.roomId), deps.sonos.config, deps.sonos.store);
    return source;
  }
  if (!deps.spotify) throw new SpotifyError("not_connected", "Spotify isn't set up");
  try {
    await runMusicCommand(householdId, spotifyCommand(control), deps.spotify.config, deps.spotify.store);
    return { via: "spotify" };
  } catch (error) {
    // Spotify can't control it (a restricted speaker, or no speaker of its own): a Sonos group with music on it can.
    const fallback = deps.sonos && error instanceof SpotifyError && (error.problem === "restricted" || error.problem === "no_device")
      ? (sonos?.groups ?? []).find(group => (control.kind === "play" ? group.playback === "paused" && group.nowPlaying : group.playback === "playing"))
      : undefined;
    if (!fallback || !deps.sonos) throw error;
    await runSonosCommand(householdId, sonosCommand(control, fallback.coordinatorId), deps.sonos.config, deps.sonos.store);
    return { via: "sonos", roomId: fallback.coordinatorId, groupId: fallback.id };
  }
}

function sonosCommand(control: PlaybackControl, roomId: string) {
  return control.kind === "volume"
    ? { kind: "volume" as const, roomId, percent: Math.max(0, Math.min(100, Math.round(control.percent))) }
    : { kind: control.kind, roomId };
}

function spotifyCommand(control: PlaybackControl) {
  switch (control.kind) {
    case "play": return { kind: "play" as const, playlistId: null, deviceId: null };
    case "volume": return { kind: "volume" as const, percent: control.percent };
    default: return { kind: control.kind };
  }
}

/** A short, data-free code for logs: which side refused and why. */
export function controlProblem(error: unknown): string {
  if (error instanceof SpotifyError) return `spotify:${error.problem}`;
  if (error instanceof SonosError) return `sonos:${error.problem}`;
  return "unknown";
}
