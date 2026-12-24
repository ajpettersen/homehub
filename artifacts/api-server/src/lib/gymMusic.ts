import type { MusicCommand, MusicState } from "./kioskMusic";
import { parseMusicCommand } from "./kioskMusic";
import type { SonosState } from "./kioskSonos";
import { placeNow, type PlaybackControl, type PlaybackPlace } from "./musicControl";
import type { MusicNowPlaying, MusicSpeaker } from "./spotifyClient";

// The gym screen's music (routes/kioskGym.ts): a remote for ONE place, the
// Sonos rooms a parent ticked for that screen in Settings (lib/gymScreen.ts),
// played together as one group. What it shows is only what plays there; what
// it sends is only for there. Nothing in a request can name another room or
// speaker: the request's own room ids and device ids are never read.
//
// The answer has the kitchen Music tab's shape (GET /api/kiosk/music), so the
// gym screen draws the same tab (components/kiosk/KioskMusic.tsx, its fixed
// place mode): what plays here, as one speaker named for the place. No Sonos
// room list, no other speaker, and never a real Spotify device or Sonos player
// id (the speaker's id is HERE_ID).

/** The one speaker the gym screen is told about: its own place. Not a real id; nothing sends it back. */
export const HERE_ID = "here";

/**
 * The place's name, as the kitchen's Music tab names rooms played together (roomsLabel in
 * components/kiosk/KioskMusic.tsx): "Sport Court", "Sport Court and Sport Court 2", "Sport Court + 2 more".
 */
export function placeLabel(names: string[]): string {
  const shown = names.filter(name => !!name);
  if (shown.length <= 2) return shown.join(" and ");
  return `${shown[0]} + ${shown.length - 1} more`;
}

export interface GymMusicView {
  /** The place's name now (Sonos's names for its rooms), else the names saved with it. */
  name: string;
  /** What plays (or is paused) here, as the kitchen's now-playing; its speaker is this place. */
  nowPlaying: MusicNowPlaying | null;
  /** This place as the only speaker, while something plays or is paused here; else none. */
  speakers: MusicSpeaker[];
}

type SpotifyView = Pick<MusicState, "nowPlaying" | "speakers"> | null;
type SonosView = Pick<SonosState, "rooms" | "groups"> | null;

function hereSpeaker(name: string, type: string, volume: number | null): MusicSpeaker {
  return { id: HERE_ID, name, type, isActive: true, volumePercent: volume, supportsVolume: volume !== null };
}

/** The place's name from Sonos's current names for its rooms, else the saved ones. */
export function gymPlaceName(place: PlaybackPlace, sonos: SonosView): string {
  const rooms = sonos?.rooms ?? [];
  const names = place.roomIds.map((id, index) => rooms.find(room => room.id === id)?.name ?? place.roomNames[index] ?? "");
  return placeLabel(names) || "the gym";
}

/**
 * What plays in the screen's rooms: their group's music (the group the controls reach, lib/musicControl.ts
 * placeNow), with Spotify's (richer) view when Spotify's session is on that group, and the group's own
 * playing/paused, volume and shuffle/repeat (what the controls change). Music anywhere else is never shown.
 */
export function gymMusicView(place: PlaybackPlace, spotify: SpotifyView, sonos: SonosView): GymMusicView {
  const now = spotify?.nowPlaying ?? null;
  const name = gymPlaceName(place, sonos);
  const { group: found, spotify: spotifySpeaker, spotifyGroup } = placeNow(place, spotify, sonos);
  const group = found ?? null;
  // Spotify's view only for the group the controls reach (two of the rooms playing apart: that group's own).
  const spotifyHere = !!now && !!spotifySpeaker && (!group || !spotifyGroup || spotifyGroup === group);
  const groupOn = !!group && group.playback !== "idle";
  // The group's volume (Spotify often can't set a Sonos speaker's); Spotify's only without Sonos.
  const volume = group ? group.volume : spotifyHere ? (now?.speaker?.supportsVolume === false ? null : now?.speaker?.volumePercent ?? null) : null;
  const here = hereSpeaker(name, "Speaker", volume);
  // The group's own word on playing or paused wins (Sonos holds a Pause that just worked, lib/playbackHold.ts).
  if (spotifyHere && now && (!group || groupOn || now.isPlaying)) {
    const isPlaying = group && groupOn ? group.playback === "playing" : now.isPlaying;
    // The controls go to the Sonos group while it has music on it, so its shuffle/repeat are the ones shown.
    const playModes = groupOn ? group?.playModes ?? now.playModes : now.playModes;
    return { name, nowPlaying: { ...now, isPlaying, speaker: here, ...(playModes ? { playModes } : {}) }, speakers: [here] };
  }
  if (group && groupOn) {
    const isPlaying = group.playback === "playing";
    const track = group.nowPlaying;
    // A paused group with nothing on it isn't shown (the kitchen's rule, components/kiosk/musicNow.ts).
    if (!track && !isPlaying) return { name, nowPlaying: null, speakers: [] };
    const nowPlaying: MusicNowPlaying = {
      isPlaying,
      title: track?.title || "Playing",
      subtitle: track ? track.subtitle : name,
      imageUrl: track?.imageUrl ?? null,
      durationMs: track?.durationMs ?? null,
      progressMs: track?.progressMs ?? null,
      speaker: here,
      canSkip: true,
      ...(group.playModes ? { playModes: group.playModes } : {}),
    };
    return { name, nowPlaying, speakers: [here] };
  }
  return { name, nowPlaying: null, speakers: [] };
}

export type GymMusicAction =
  | { kind: "control"; control: PlaybackControl }
  | { kind: "play"; command: Extract<MusicCommand, { kind: "play" | "play_item" }> };

/**
 * The gym screen's music commands: Play (a household playlist, or resume),
 * play a search result, Pause, Next, Previous, Volume, Shuffle and Repeat
 * (playback state only). Only those fields are read; a room, speaker or
 * device in the request is ignored, so the stored place is the only place
 * anything can go. Null: a bad request.
 */
export function parseGymMusicAction(action: string, body: unknown): GymMusicAction | null {
  const input = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
  switch (action) {
    case "play": {
      const command = parseMusicCommand("play", { playlistId: input.playlistId, shuffle: input.shuffle });
      if (!command || command.kind !== "play") return null;
      return command.playlistId ? { kind: "play", command: { ...command, deviceId: null } } : { kind: "control", control: { kind: "play" } };
    }
    case "play-item": {
      const command = parseMusicCommand("play-item", { type: input.type, id: input.id, shuffle: input.shuffle });
      return command && command.kind === "play_item" ? { kind: "play", command: { ...command, deviceId: null } } : null;
    }
    case "pause":
    case "next":
    case "previous":
      return { kind: "control", control: { kind: action } };
    case "volume": {
      const command = parseMusicCommand("volume", { percent: input.percent });
      return command && command.kind === "volume" ? { kind: "control", control: { kind: "volume", percent: command.percent } } : null;
    }
    case "shuffle": {
      const command = parseMusicCommand("shuffle", { on: input.on });
      return command && command.kind === "shuffle" ? { kind: "control", control: { kind: "shuffle", on: command.on } } : null;
    }
    case "repeat": {
      const command = parseMusicCommand("repeat", { mode: input.mode });
      return command && command.kind === "repeat" ? { kind: "control", control: { kind: "repeat", mode: command.mode } } : null;
    }
    default:
      return null;
  }
}
