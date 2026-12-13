// What's playing, and what Play/Pause controls, for the wall screen: the Music
// tab's now-playing bar and Home's Music tile use this one rule, the same one
// the server uses to pick where a pause or play goes (api-server
// lib/musicControl.ts): a Sonos group that's playing (music started from the
// Sonos app included), unless Spotify is playing on a speaker that isn't a
// Sonos room (a phone, a TV); with nothing playing, the paused group that has
// music on it. Spotify can still report an old or other session while Sonos plays.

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
}): { spotifyGroup: G | null; sourceGroup: G | null; sonosOwn: G | null; shown: Shown | null } {
  const { spotifyNow, activeSpeaker, rooms, groups, groupName } = input;
  const roomOfSpeaker = (speaker: NowSpeaker) => rooms.find(room => musicPlaceName(room.name) === musicPlaceName(speaker.name));
  const groupOfSpeaker = (speaker: NowSpeaker) => { const room = roomOfSpeaker(speaker); return room ? groups.find(group => group.roomIds.includes(room.id)) ?? null : null; };
  const spotifyGroup = activeSpeaker ? groupOfSpeaker(activeSpeaker) : null;
  const spotifyOutside = !!spotifyNow?.speaker && !roomOfSpeaker(spotifyNow.speaker);
  const sourceGroup: G | null = spotifyOutside && spotifyNow?.isPlaying ? null
    : (spotifyGroup?.playback === "playing" ? spotifyGroup : null)
      ?? groups.find(group => group.playback === "playing")
      ?? (spotifyOutside ? null
        : (spotifyGroup?.playback === "paused" && spotifyGroup.nowPlaying ? spotifyGroup : null)
          ?? groups.find(group => group.playback === "paused" && group.nowPlaying) ?? null);
  // What shows: what the Sonos group plays by itself, else Spotify's view.
  // Playing or paused comes from the group the buttons control, if any.
  const spotifyOnSource = !!sourceGroup && !!spotifyNow && spotifyGroup?.id === sourceGroup.id;
  // A group playing with no title yet (Sonos hasn't said what) still shows, by where it plays.
  const sonosOwn = sourceGroup && !spotifyOnSource && (sourceGroup.nowPlaying || sourceGroup.playback === "playing") ? sourceGroup : null;
  const shown: Shown | null = sonosOwn?.nowPlaying
    ? { title: sonosOwn.nowPlaying.title, subtitle: sonosOwn.nowPlaying.subtitle, imageUrl: sonosOwn.nowPlaying.imageUrl, isPlaying: sonosOwn.playback === "playing" }
    : sonosOwn
      ? { title: "Playing", subtitle: groupName(sonosOwn), imageUrl: null, isPlaying: true }
    : spotifyNow
      ? { title: spotifyNow.title, subtitle: spotifyNow.subtitle, imageUrl: spotifyNow.imageUrl, isPlaying: spotifyOnSource ? sourceGroup!.playback === "playing" : spotifyNow.isPlaying }
      : null;
  return { spotifyGroup, sourceGroup, sonosOwn, shown };
}

/** Play/Pause shown at once: the controlled group's playback, else Spotify's. The undo puts it back. */
export function flipPlayback<G extends NowGroup>(groups: G[], sourceGroupId: string | null, playing: boolean): G[] {
  return groups.map(group => (group.id === sourceGroupId ? { ...group, playback: playing ? "playing" : "paused" } : group));
}
