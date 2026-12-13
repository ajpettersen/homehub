// Which Sonos rooms voice can name, when Sonos's own list isn't there.
//
// Voice used to drop every Sonos room whenever HomeHub couldn't read Sonos for
// a moment (an outage, a rate limit, the first minutes after a deploy, before
// any good answer). Then only Spotify Connect's speakers were left, and Spotify
// often doesn't list a Sonos room that hasn't played lately, so "play music in
// the Sport Court" got "I can't see the Sport Court right now."
//
// Now: the rooms Sonos listed last time (getSonosState keeps them through an
// outage), plus the rooms the wall screen app's relay sees on the home network
// (same Sonos player ids). And when a room still isn't there, voice says why,
// plainly: the room is off or asleep (Sonos listed it before), or Sonos
// couldn't be reached at all.

import { placeFit, spokenPlace } from "./musicPlaces";
import type { SonosGroupState, SonosState } from "./kioskSonos";

/** How long a room Sonos once listed is remembered (in memory only), to say "off or asleep" rather than "can't see". */
const REMEMBER_MS = 30 * 24 * 60 * 60_000;
const MAX_REMEMBERED = 50;
const seen = new Map<number, Map<string, number>>();

export function rememberSonosRooms(householdId: number, names: string[], now = Date.now()): void {
  let rooms = seen.get(householdId);
  if (!rooms) seen.set(householdId, rooms = new Map());
  for (const name of names) {
    const clean = name.trim().slice(0, 80);
    if (clean) rooms.set(clean, now);
  }
  for (const [name, at] of rooms) if (now - at > REMEMBER_MS) rooms.delete(name);
  while (rooms.size > MAX_REMEMBERED) rooms.delete([...rooms.entries()].sort((a, b) => a[1] - b[1])[0][0]);
}

export function rememberedSonosRooms(householdId: number, now = Date.now()): string[] {
  return [...(seen.get(householdId) ?? new Map<string, number>()).entries()].filter(([, at]) => now - at <= REMEMBER_MS).map(([name]) => name);
}

export function forgetSonosRooms(householdId: number): void {
  seen.delete(householdId);
}

/**
 * Sonos's rooms, plus any the relay sees that Sonos's list doesn't have (each on its own, idle:
 * that's all that's known about it). The relay's room ids are Sonos's own player ids.
 */
export function withRelayRooms(state: SonosState, relay: Array<{ uuid: string; name: string }>): SonosState {
  const missing = relay.filter(room => !state.rooms.some(known => known.id === room.uuid || known.name.toLowerCase() === room.name.toLowerCase()));
  if (missing.length === 0) return state;
  const groups: SonosGroupState[] = missing.map(room => ({
    id: room.uuid, name: room.name, coordinatorId: room.uuid, roomIds: [room.uuid],
    playback: "idle", volume: null, nowPlaying: null, playModes: null,
  }));
  return {
    rooms: [...state.rooms, ...missing.map(room => ({ id: room.uuid, name: room.name, groupId: room.uuid }))],
    groups: [...state.groups, ...groups],
  };
}

/**
 * What to say when a place someone named isn't among the rooms and speakers right now, if there's
 * something better than "I can't see it": a room Sonos listed before is off or asleep; with no
 * answer from Sonos at all, say that. Null: nothing better to say.
 */
export function missingRoomReply(spoken: string, remembered: string[], sonosReached: boolean): string | null {
  const room = remembered.find(name => placeFit(spoken, name) === "exact");
  if (room) return `${capitalize(spokenPlace([room]))} speaker is off or asleep right now. Check that it has power and Wi-Fi, then try again.`;
  if (!sonosReached) return "I couldn't reach Sonos just now, so I can't find that room. Try again in a moment.";
  return null;
}

function capitalize(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}
