// What's playing, and what Play/Pause controls, for the wall screen: the Music
// tab's now-playing bar and Home's Music tile use this one rule, the same one
// the server uses to pick where a pause or play goes (api-server
// lib/musicControl.ts): a Sonos group that's playing (music started from the
// Sonos app included), unless Spotify is playing on a speaker that isn't a
// Sonos room (a phone, a TV); with nothing playing, the group that last played
// or was last controlled here (the server's lastRoomIds), even over a paused
// Spotify session on another device, which is often hours old; else the paused
// group that has music on it. Spotify can still report an old or other session
// while Sonos plays.

export interface NowSpeaker { id: string; name: string }
export interface NowSpotify { isPlaying: boolean; title: string; subtitle: string; imageUrl: string | null; speaker: NowSpeaker | null }
export interface NowRoom { id: string; name: string }
export interface NowGroup {
  id: string; roomIds: string[]; playback: "playing" | "paused" | "idle";
  nowPlaying: { title: string; subtitle: string; imageUrl: string | null } | null;
}
export interface Shown { title: string; subtitle: string; imageUrl: string | null; isPlaying: boolean }

/** "Sport Court + 2" and "sport court" are the same place. */
export function musicPlaceName(name: string): string {
  return name.replace(/\s*\+\s*\d+\s*$/, "").trim().toLowerCase();
}

export function whatsPlaying<G extends NowGroup>(input: {
  spotifyNow: NowSpotify | null;
  /** Spotify's active speaker (spotifyNow.speaker, else the one marked active). */
  activeSpeaker: NowSpeaker | null;
  rooms: NowRoom[];
  groups: G[];
  /** Where a group plays, for a group playing with no title yet. */
  groupName: (group: G) => string;
  /** The rooms that last played or were last controlled here (GET /api/kiosk/sonos lastRoomIds). */
  lastRoomIds?: string[];
}): { spotifyGroup: G | null; sourceGroup: G | null; sonosOwn: G | null; shown: Shown | null } {
  const { spotifyNow, activeSpeaker, rooms, groups, groupName, lastRoomIds = [] } = input;
  const roomOfSpeaker = (speaker: NowSpeaker) => rooms.find(room => musicPlaceName(room.name) === musicPlaceName(speaker.name));
  const groupOfSpeaker = (speaker: NowSpeaker) => { const room = roomOfSpeaker(speaker); return room ? groups.find(group => group.roomIds.includes(room.id)) ?? null : null; };
  const spotifyGroup = activeSpeaker ? groupOfSpeaker(activeSpeaker) : null;
  const spotifyOutside = !!spotifyNow?.speaker && !roomOfSpeaker(spotifyNow.speaker);
  const last = lastRoomIds.length ? groups.find(group => group.playback !== "idle" && group.roomIds.some(id => lastRoomIds.includes(id))) ?? null : null;
  const anyPlaying = groups.some(group => group.playback === "playing");
  const sourceGroup: G | null = spotifyOutside && spotifyNow?.isPlaying ? null
    : anyPlaying
      ? (spotifyGroup?.playback === "playing" ? spotifyGroup : null)
        ?? (last?.playback === "playing" ? last : null)
        ?? groups.find(group => group.playback === "playing") ?? null
    : last?.playback === "paused" ? last
    : spotifyOutside ? null
    : (spotifyGroup?.playback === "paused" && spotifyGroup.nowPlaying ? spotifyGroup : null)
      ?? groups.find(group => group.playback === "paused" && group.nowPlaying) ?? null;
  // What shows: what the Sonos group plays by itself, else Spotify's view.
  // Playing or paused comes from the group the buttons control, if any.
  const spotifyOnSource = !!sourceGroup && !!spotifyNow && spotifyGroup?.id === sourceGroup.id;
  // A group playing with no title yet (Sonos hasn't said what) still shows, by where it plays.
  // So does the group while Spotify's own view is of another device (a phone's old, paused session).
  const sonosOwn = sourceGroup && !spotifyOnSource && (sourceGroup.nowPlaying || sourceGroup.playback === "playing" || spotifyOutside) ? sourceGroup : null;
  const shown: Shown | null = sonosOwn?.nowPlaying
    ? { title: sonosOwn.nowPlaying.title, subtitle: sonosOwn.nowPlaying.subtitle, imageUrl: sonosOwn.nowPlaying.imageUrl, isPlaying: sonosOwn.playback === "playing" }
    : sonosOwn
      ? { title: sonosOwn.playback === "playing" ? "Playing" : "Paused", subtitle: groupName(sonosOwn), imageUrl: null, isPlaying: sonosOwn.playback === "playing" }
    : spotifyNow
      ? { title: spotifyNow.title, subtitle: spotifyNow.subtitle, imageUrl: spotifyNow.imageUrl, isPlaying: spotifyOnSource ? sourceGroup!.playback === "playing" : spotifyNow.isPlaying }
      : null;
  return { spotifyGroup, sourceGroup, sonosOwn, shown };
}

/** Play/Pause shown at once: the controlled group's playback, else Spotify's. The undo puts it back. */
export function flipPlayback<G extends NowGroup>(groups: G[], sourceGroupId: string | null, playing: boolean): G[] {
  return groups.map(group => (group.id === sourceGroupId ? { ...group, playback: playing ? "playing" : "paused" } : group));
}

const LAST_ROOMS_KEY = "homehub.kiosk.lastSonosRooms";
const LAST_ROOMS_KEEP_MS = 12 * 60 * 60_000;
let lastWritten = { key: "", at: 0 };

/**
 * The rooms Play goes back to: the server's lastRoomIds, kept on this screen too, because the server
 * holds them only in memory and a deploy or restart while the music is paused forgets them. The copy
 * goes back to the server with Play and Pause (it uses it only when its own memory is empty).
 */
export function lastRoomsFor(fromServer: string[] | undefined, now = Date.now()): string[] {
  try {
    if (typeof localStorage === "undefined") return fromServer ?? [];
    if (fromServer?.length) {
      // Written when it changes, or once a minute to keep it fresh: this runs on every render.
      const key = fromServer.slice(0, 32).join(",");
      if (key !== lastWritten.key || now - lastWritten.at > 60_000) {
        localStorage.setItem(LAST_ROOMS_KEY, JSON.stringify({ at: now, roomIds: fromServer.slice(0, 32) }));
        lastWritten = { key, at: now };
      }
      return fromServer;
    }
    const kept = JSON.parse(localStorage.getItem(LAST_ROOMS_KEY) ?? "null") as { at?: number; roomIds?: unknown } | null;
    if (!kept || typeof kept.at !== "number" || now - kept.at > LAST_ROOMS_KEEP_MS || !Array.isArray(kept.roomIds)) return [];
    return kept.roomIds.filter((id): id is string => typeof id === "string").slice(0, 32);
  } catch {
    return fromServer ?? [];
  }
}
