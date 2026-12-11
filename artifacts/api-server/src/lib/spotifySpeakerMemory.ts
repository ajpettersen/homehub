import { spotifySpeakerForRoom } from "./musicPlaces";

// The Spotify Connect ids of the household's speakers, from every Spotify
// device list the server reads (the Music tab's poll, a play in a room). An
// idle Sonos room drops out of that list, but Spotify may still take a
// transfer to the id it gave the room before. Kept in memory and, when the
// server sets a store (lib/spotifySpeakerStore.ts), in the database too, so a
// deploy doesn't forget them. Names and ids only.

const MAX_PER_HOUSEHOLD = 50;
type Remembered = { id: string; name: string; type: string };
const seen = new Map<number, Map<string, Remembered>>();
const loaded = new Map<number, Promise<void>>();

export interface SpeakerStore {
  load(householdId: number): Promise<Remembered[]>;
  /** Only new or renamed speakers are passed. */
  save(householdId: number, speakers: Remembered[]): Promise<void>;
}
let store: SpeakerStore | null = null;
export function storeSpotifySpeakersIn(next: SpeakerStore | null): void {
  store = next;
}

function known(householdId: number): Map<string, Remembered> {
  let map = seen.get(householdId);
  if (!map) seen.set(householdId, map = new Map());
  return map;
}

/** Fills memory from the store once per household (oldest first, so newer entries win). */
async function ensureLoaded(householdId: number): Promise<void> {
  if (!store) return;
  let pending = loaded.get(householdId);
  if (!pending) {
    const mine: Promise<void> = pending = store.load(householdId).then(rows => {
      // Forgotten meanwhile (Spotify disconnected): don't bring the old ids back.
      if (loaded.get(householdId) !== mine) return;
      const map = known(householdId);
      // What this process already saw is newer than the stored copy: keep it on top.
      const fresh = [...map.values()];
      map.clear();
      for (const row of [...rows, ...fresh]) { map.delete(row.id); map.set(row.id, row); }
    }, () => undefined);
    loaded.set(householdId, pending);
  }
  await pending;
}

export function rememberSpotifySpeakers(householdId: number, speakers: Array<{ id: string; name: string; type?: string }>): void {
  if (speakers.length === 0) return;
  const map = known(householdId);
  const changed: Remembered[] = [];
  for (const speaker of speakers) {
    if (!speaker.id || !speaker.name) continue;
    const next = { id: speaker.id.slice(0, 100), name: speaker.name.slice(0, 100), type: (speaker.type ?? "").slice(0, 40) };
    const before = map.get(next.id);
    if (!before || before.name !== next.name || before.type !== next.type) changed.push(next);
    map.delete(next.id);
    map.set(next.id, next);
  }
  // Oldest first in a Map: drop those beyond the cap.
  for (const id of map.keys()) {
    if (map.size <= MAX_PER_HOUSEHOLD) break;
    map.delete(id);
  }
  if (changed.length && store) void store.save(householdId, changed).catch(() => undefined);
}

/** The Spotify id this Sonos room had the last time Spotify listed it (the newest, if it had several). */
export async function rememberedSpeakerFor(householdId: number, roomName: string): Promise<{ id: string; name: string } | null> {
  await ensureLoaded(householdId);
  const map = seen.get(householdId);
  return map ? spotifySpeakerForRoom(roomName, [...map.values()].reverse()) : null;
}

export function forgetSpotifySpeakers(householdId: number): void {
  seen.delete(householdId);
  loaded.delete(householdId);
}
