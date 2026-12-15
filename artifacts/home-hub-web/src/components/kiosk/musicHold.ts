// A Pause or Play that the server said worked stays shown for a few seconds.
//
// The Music tab, Home's Music tile and the Rooms view each poll what's playing.
// A poll that left before the Pause can land after it, and the speakers'
// reports lag (the server holds them too: api-server lib/playbackHold.ts), so
// the button used to flip back to Pause a moment after showing Play (AJ,
// 2026-12-15: "pressed pause, and it started playing again"). Every answer that
// lands within MUSIC_HOLD_MS of a confirmed Pause or Play is shown with that
// state. Shared by every music view on the screen (one module, one hold).
//
// It also remembers when someone paused here, so nothing automatic (voice
// putting the music back after it paused it to listen) presses Play over them.

export const MUSIC_HOLD_MS = 6_000;

interface Hold { at: number; playing: boolean; roomIds: string[]; spotify: boolean }
let hold: Hold | null = null;
let personPausedAt = 0;

/**
 * The server said a Pause or Play worked. `roomIds`: the Sonos group it went to (the screen's own pick, the
 * same rule as the server's); `spotify`: it went to Spotify (no Sonos group was controlled).
 */
export function holdPlayback(input: { playing: boolean; roomIds: string[] | null; spotify: boolean }, now = Date.now()): void {
  hold = { at: now, playing: input.playing, roomIds: input.roomIds ?? [], spotify: input.spotify };
  if (!input.playing) personPausedAt = now;
}

function live(now: number): Hold | null {
  return hold && now - hold.at < MUSIC_HOLD_MS ? hold : null;
}

/** Sonos groups as shown: the group just paused or played here keeps that state for a few seconds. */
export function heldGroups<G extends { roomIds: string[]; playback: "playing" | "paused" | "idle" }>(groups: G[], now = Date.now()): G[] {
  const current = live(now);
  if (!current || current.roomIds.length === 0) return groups;
  const want = current.playing ? "playing" : "paused";
  return groups.map(group => (
    group.playback !== want && group.playback !== "idle" && group.roomIds.some(id => current.roomIds.includes(id))
      ? { ...group, playback: want }
      : group
  ));
}

/** Spotify's now playing as shown, held the same way when the Pause or Play went to Spotify. */
export function heldSpotify<N extends { isPlaying: boolean }>(nowPlaying: N | null, now = Date.now()): N | null {
  const current = live(now);
  if (!current?.spotify || !nowPlaying || nowPlaying.isPlaying === current.playing) return nowPlaying;
  return { ...nowPlaying, isPlaying: current.playing };
}

/** Someone pressed Pause on this screen at or after `since` (ms): automatic things then leave the music alone. */
export function pausedHereSince(since: number): boolean {
  return personPausedAt >= since;
}

/** Tests only. */
export function resetMusicHold(): void {
  hold = null;
  personPausedAt = 0;
}
