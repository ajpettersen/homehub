import { spotifySpeakerForRoom } from "./musicPlaces";

// The Spotify Connect ids of the household's speakers, from every Spotify
// device list the server reads (the Music tab's poll, a play in a room). An
// idle Sonos room drops out of that list, but Spotify may still take a
// transfer to the id it gave the room before. Memory only, per household:
// a restart starts empty and fills in again as soon as Spotify lists a room.

const MAX_PER_HOUSEHOLD = 50;
const seen = new Map<number, Map<string, { id: string; name: string; type: string; at: number }>>();

export function rememberSpotifySpeakers(householdId: number, speakers: Array<{ id: string; name: string; type?: string }>): void {
  if (speakers.length === 0) return;
  let known = seen.get(householdId);
  if (!known) seen.set(householdId, known = new Map());
  const now = Date.now();
  for (const speaker of speakers) {
    if (!speaker.id || !speaker.name) continue;
    known.delete(speaker.id);
    known.set(speaker.id, { id: speaker.id, name: speaker.name.slice(0, 100), type: speaker.type ?? "", at: now });
  }
  // Oldest first in a Map: drop those beyond the cap.
  for (const id of known.keys()) {
    if (known.size <= MAX_PER_HOUSEHOLD) break;
    known.delete(id);
  }
}

/** The Spotify id this Sonos room had the last time Spotify listed it. */
export function rememberedSpeakerFor(householdId: number, roomName: string): { id: string; name: string } | null {
  const known = seen.get(householdId);
  if (!known) return null;
  return spotifySpeakerForRoom(roomName, [...known.values()]);
}

export function forgetSpotifySpeakers(householdId: number): void {
  seen.delete(householdId);
}
