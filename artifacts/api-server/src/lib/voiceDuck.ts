// "Ducking": while someone talks to the wall screen, the music drops to about
// a third of its volume instead of stopping, and comes back afterwards, the
// way a smart speaker does. Only playback volume is touched (the same volume
// commands the Music tab sends, with their limits); nothing else changes.
//
// The duck is remembered in memory per household. If the screen never says
// it's done (a reload, a lost connection), the music comes back by itself.

/** Music drops to this share of its volume. */
export const DUCK_SHARE = 0.35;
/** Already this quiet: leave it alone. */
export const DUCK_MIN_VOLUME = 15;
/** The music comes back by itself after this long, whatever happens. */
export const DUCK_MAX_MS = 45_000;
/** At most one duck per household this often (each is a volume command or two). */
export const DUCK_EVERY_MS = 3_000;

export function duckedVolume(volume: number): number {
  return Math.max(5, Math.round(volume * DUCK_SHARE));
}

/** "Kitchen + 1" is Spotify's name for the Kitchen leading a Sonos group. */
function placeKey(name: string): string {
  return name.replace(/\s*\+\s*\d+\s*$/, "").trim().toLowerCase();
}

export interface DuckReading {
  spotify: { isPlaying: boolean; speakerName: string | null; volume: number | null; supportsVolume: boolean } | null;
  sonos: { rooms: Array<{ id: string; name: string }>; groups: Array<{ roomIds: string[]; playing: boolean; volume: number | null }> } | null;
}

export interface DuckOps {
  read(): Promise<DuckReading>;
  setSpotifyVolume(percent: number): Promise<void>;
  /** Sets the volume of the group the room is in. */
  setSonosVolume(roomId: string, percent: number): Promise<void>;
}

interface Duck {
  spotify: { from: number } | null;
  sonos: Array<{ roomId: string; from: number }>;
  ops: DuckOps;
  timer: ReturnType<typeof setTimeout>;
}

const ducks = new Map<number, Duck>();
const lastDuck = new Map<number, number>();

/** What to lower, from one reading. Sonos groups first; Spotify only if it isn't one of them. */
export function planDuck(reading: DuckReading): { spotify: { from: number; to: number } | null; sonos: Array<{ roomId: string; from: number; to: number }> } {
  const sonos: Array<{ roomId: string; from: number; to: number }> = [];
  const duckedRooms = new Set<string>();
  for (const group of reading.sonos?.groups ?? []) {
    if (!group.playing || group.volume === null || group.volume < DUCK_MIN_VOLUME || !group.roomIds.length) continue;
    sonos.push({ roomId: group.roomIds[0], from: group.volume, to: duckedVolume(group.volume) });
    for (const id of group.roomIds) {
      const room = reading.sonos?.rooms.find(item => item.id === id);
      if (room) duckedRooms.add(placeKey(room.name));
    }
  }
  const s = reading.spotify;
  const spotify = s && s.isPlaying && s.supportsVolume && s.volume !== null && s.volume >= DUCK_MIN_VOLUME
    && !(s.speakerName && duckedRooms.has(placeKey(s.speakerName)))
    ? { from: s.volume, to: duckedVolume(s.volume) }
    : null;
  return { spotify, sonos };
}

export interface DuckResult {
  /** Something was lowered (or already is). */
  ducked: boolean;
  /** Spotify is playing on a speaker whose volume can't be set: the screen pauses it instead, as before. */
  needsPause: boolean;
}

/** Lowers whatever is playing. */
export async function duckMusic(householdId: number, ops: DuckOps, now = Date.now()): Promise<DuckResult> {
  const existing = ducks.get(householdId);
  if (existing) {
    // Still talking (a follow-up): keep it down a while longer.
    clearTimeout(existing.timer);
    existing.timer = setTimeout(() => void restoreMusic(householdId), DUCK_MAX_MS);
    (existing.timer as { unref?: () => void }).unref?.();
    return { ducked: true, needsPause: false };
  }
  if (now - (lastDuck.get(householdId) ?? 0) < DUCK_EVERY_MS) return { ducked: false, needsPause: false };
  lastDuck.set(householdId, now);
  const reading = await ops.read();
  const plan = planDuck(reading);
  const needsPause = !!reading.spotify?.isPlaying && !reading.spotify.supportsVolume && !plan.sonos.length;
  if (!plan.spotify && !plan.sonos.length) return { ducked: false, needsPause };
  const duck: Duck = {
    spotify: null,
    sonos: [],
    ops,
    timer: setTimeout(() => void restoreMusic(householdId), DUCK_MAX_MS),
  };
  (duck.timer as { unref?: () => void }).unref?.();
  ducks.set(householdId, duck);
  // Each one on its own: one speaker refusing doesn't stop the rest.
  await Promise.all([
    ...plan.sonos.map(async item => {
      try { await ops.setSonosVolume(item.roomId, item.to); duck.sonos.push({ roomId: item.roomId, from: item.from }); } catch { /* left as it was */ }
    }),
    plan.spotify ? (async () => {
      try { await ops.setSpotifyVolume(plan.spotify!.to); duck.spotify = { from: plan.spotify!.from }; } catch { /* left as it was */ }
    })() : Promise.resolve(),
  ]);
  if (!duck.spotify && !duck.sonos.length) {
    clearTimeout(duck.timer);
    if (ducks.get(householdId) === duck) ducks.delete(householdId);
    return { ducked: false, needsPause };
  }
  return { ducked: true, needsPause: false };
}

/** Puts the volume back where it was. Safe to call when nothing is lowered. */
export async function restoreMusic(householdId: number): Promise<boolean> {
  const duck = ducks.get(householdId);
  if (!duck) return false;
  ducks.delete(householdId);
  clearTimeout(duck.timer);
  await Promise.all([
    ...duck.sonos.map(item => duck.ops.setSonosVolume(item.roomId, item.from).catch(() => undefined)),
    duck.spotify ? duck.ops.setSpotifyVolume(duck.spotify.from).catch(() => undefined) : Promise.resolve(),
  ]);
  return true;
}

export function isDucked(householdId: number): boolean {
  return ducks.has(householdId);
}

/** Tests only. */
export function resetDucks(): void {
  for (const duck of ducks.values()) clearTimeout(duck.timer);
  ducks.clear();
  lastDuck.clear();
}
