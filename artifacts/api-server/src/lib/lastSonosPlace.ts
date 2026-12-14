// The Sonos rooms that last played, or were last played or paused from this
// household's wall screen or voice. Play/Pause on the screen uses it so that
// after a Pause, Play goes back to that Sonos group, even while Spotify still
// reports an old, paused session on a phone (which used to win: Play then went
// to the phone, and the Sonos group stayed paused). Spotify actually playing
// elsewhere still wins (never interrupt music playing elsewhere).
// Room ids only, in memory: nothing about what played.

const KEEP_MS = 12 * 60 * 60_000;
const MAX_ROOMS = 32;
const last = new Map<number, { roomIds: string[]; at: number }>();

export function rememberSonosPlace(householdId: number, roomIds: string[], now = Date.now()): void {
  const ids = [...new Set(roomIds.filter(id => typeof id === "string" && id.length > 0 && id.length <= 128))].slice(0, MAX_ROOMS);
  if (ids.length) last.set(householdId, { roomIds: ids, at: now });
}

export function lastSonosPlace(householdId: number, now = Date.now()): string[] {
  const entry = last.get(householdId);
  if (!entry) return [];
  if (now - entry.at > KEEP_MS) {
    last.delete(householdId);
    return [];
  }
  return entry.roomIds;
}

export function forgetSonosPlace(householdId: number): void {
  last.delete(householdId);
}
