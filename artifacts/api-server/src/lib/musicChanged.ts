// "HomeHub just changed the music": told by whatever sent the command (Spotify,
// the Sonos cloud or the wall screen app's relay), read by the shared look at
// Spotify's player (lib/kioskMusic.ts), which then looks again right away and a
// few more times while the speakers catch up. Memory only, one server.

interface MusicChange { count: number; at: number; /** The count when the speaker list last had to be read again. */ speakers: number }
const changes = new Map<number, MusicChange>();
const NONE: MusicChange = { count: 0, at: -Infinity, speakers: 0 };

export function lastMusicChange(householdId: number): MusicChange {
  return changes.get(householdId) ?? NONE;
}

/** `speakers`: it may play somewhere else now, or on a speaker that just woke. */
export function noteMusicChanged(householdId: number, { speakers = false }: { speakers?: boolean } = {}): void {
  const last = lastMusicChange(householdId);
  const count = last.count + 1;
  changes.set(householdId, { count, at: Date.now(), speakers: speakers ? count : last.speakers });
}

/** Tests, and a new or removed Spotify connection. */
export function forgetMusicChanges(householdId: number): void {
  changes.delete(householdId);
}
