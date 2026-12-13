// Which Sonos rooms voice can name, when Sonos's own list isn't there.
//
// Voice used to drop every Sonos room whenever HomeHub couldn't read Sonos for
// a moment (an outage, a rate limit, the first minutes after a deploy, before
// any good answer). Then only Spotify Connect's speakers were left, and Spotify
// often doesn't list a Sonos room that hasn't played lately, so "play music in
// the Sport Court" got "I can't see the Sport Court right now."
//
// Now voice matches the place against the rooms Sonos listed last time
// (getSonosState keeps them through an outage); while Sonos is out it plays
// there only through the wall screen app's relay, and otherwise says Sonos
// isn't answering. When a room still isn't there, voice says why, plainly: the
// room is off or asleep (Sonos listed it before), or Sonos can't be reached.
// Only Sonos's own room names are used: the relay's names come from the tablet
// and are shown only in Settings.

import { placeFit, spokenPlace } from "./musicPlaces";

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
 * What to say when a place someone named isn't among the rooms and speakers right now, if there's
 * something better than "I can't see it": a room Sonos listed before is off or asleep; with no
 * room list from Sonos, why (`sonosDown`: not answering, or a parent must reconnect). Null: nothing better.
 */
export function missingRoomReply(spoken: string, remembered: string[], sonosDown: string | null): string | null {
  const room = remembered.find(name => placeFit(spoken, name) === "exact");
  if (room) return `${capitalize(spokenPlace([room]))} speaker is off or asleep right now. Check that it has power and Wi-Fi, then try again.`;
  return sonosDown;
}

function capitalize(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}
