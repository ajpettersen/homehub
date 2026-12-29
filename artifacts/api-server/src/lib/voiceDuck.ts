// "Ducking": while someone talks to the wall screen, the music drops to about
// a third of its volume instead of stopping, and comes back afterwards, the
// way a smart speaker does. Only playback volume is touched (the same volume
// commands the Music tab sends, with their limits); nothing else changes.
//
// The duck is remembered in memory per household. If the screen never says
// it's done (a reload, a lost connection), the music comes back by itself.

import type { MusicAnswer } from "./kioskMusic";
import type { SonosState } from "./kioskSonos";

/** Music drops to this share of its volume. */
export const DUCK_SHARE = 0.35;
/** Already this quiet: leave it alone. */
export const DUCK_MIN_VOLUME = 15;
/** The music comes back by itself after this long, whatever happens. */
export const DUCK_MAX_MS = 45_000;
/** However many follow-ups keep it down, it comes back this long after it was first lowered. */
export const DUCK_HARD_MAX_MS = 120_000;
/** A restore that failed (a busy speaker, the command limit) is tried once more after this. */
export const RESTORE_RETRY_MS = 4_000;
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

/**
 * What the speakers just said. A service that couldn't be asked is null: while Spotify's limit is on, its last
 * look (`lastLook`) may hold an old volume, so nothing is lowered or put back by it.
 */
export function duckReading(music: Pick<MusicAnswer, "nowPlaying" | "error"> | null, rooms: Pick<SonosState, "rooms" | "groups"> & { error: unknown } | null): DuckReading {
  const playing = music && !music.error ? music.nowPlaying : null;
  return {
    spotify: playing ? {
      isPlaying: playing.isPlaying,
      speakerName: playing.speaker?.name ?? null,
      volume: playing.speaker?.volumePercent ?? null,
      supportsVolume: playing.speaker?.supportsVolume ?? false,
    } : null,
    sonos: rooms && !rooms.error ? {
      rooms: rooms.rooms.map(room => ({ id: room.id, name: room.name })),
      groups: rooms.groups.map(group => ({ roomIds: group.roomIds, playing: group.playback === "playing", volume: group.volume })),
    } : null,
  };
}

export interface DuckOps {
  read(): Promise<DuckReading>;
  setSpotifyVolume(percent: number): Promise<void>;
  /** Sets the volume of the group the room is in. */
  setSonosVolume(roomId: string, percent: number): Promise<void>;
}

/** A Sonos group voice lowered: the room its volume was set through, and every room in it then. */
interface DuckedGroup {
  roomId: string;
  from: number;
  to: number;
  roomIds?: string[];
}

interface Duck {
  spotify: { from: number; to: number; speaker: string | null } | null;
  sonos: DuckedGroup[];
  ops: DuckOps;
  since: number;
  timer: ReturnType<typeof setTimeout>;
}

function restoreLater(householdId: number, ms: number): ReturnType<typeof setTimeout> {
  const timer = setTimeout(() => void restoreMusic(householdId), Math.max(0, ms));
  (timer as { unref?: () => void }).unref?.();
  return timer;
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
    // Never past DUCK_HARD_MAX_MS from when it was first lowered, however often it's asked.
    clearTimeout(existing.timer);
    existing.timer = restoreLater(householdId, Math.min(DUCK_MAX_MS, existing.since + DUCK_HARD_MAX_MS - now));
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
    since: now,
    timer: restoreLater(householdId, DUCK_MAX_MS),
  };
  ducks.set(householdId, duck);
  // Each one on its own: one speaker refusing doesn't stop the rest.
  await Promise.all([
    ...plan.sonos.map(async item => {
      try {
        await ops.setSonosVolume(item.roomId, item.to);
        // Every room the group had, so a volume set by hand in one of them forgets only this group (forgetDuckIn).
        const roomIds = reading.sonos?.groups.find(group => group.roomIds[0] === item.roomId)?.roomIds ?? [item.roomId];
        duck.sonos.push({ roomId: item.roomId, from: item.from, to: item.to, roomIds });
      } catch { /* left as it was */ }
    }),
    plan.spotify ? (async () => {
      try { await ops.setSpotifyVolume(plan.spotify!.to); duck.spotify = { from: plan.spotify!.from, to: plan.spotify!.to, speaker: reading.spotify?.speakerName ? placeKey(reading.spotify.speakerName) : null }; } catch { /* left as it was */ }
    })() : Promise.resolve(),
  ]);
  if (!duck.spotify && !duck.sonos.length) {
    clearTimeout(duck.timer);
    if (ducks.get(householdId) === duck) ducks.delete(householdId);
    return { ducked: false, needsPause };
  }
  return { ducked: true, needsPause: false };
}

const near = (a: number | null, b: number) => a !== null && Math.abs(a - b) <= 2;

/**
 * What can be put back, from a fresh reading: only a speaker that's still at the
 * level it was lowered to (or still reads its old level, from a cache that hasn't
 * caught up), and Spotify only on the same speaker. Someone who turned it down,
 * regrouped the rooms or moved the music meanwhile is left alone.
 */
export function planRestore(duck: Pick<Duck, "spotify" | "sonos">, reading: DuckReading | null): Pick<Duck, "spotify" | "sonos"> {
  if (!reading) return { spotify: duck.spotify, sonos: duck.sonos };
  const sonos = duck.sonos.filter(item => {
    const group = reading.sonos?.groups.find(g => g.roomIds.includes(item.roomId));
    if (!reading.sonos) return true; // Sonos couldn't be read: put it back as it was.
    return !!group && (near(group.volume, item.to) || near(group.volume, item.from));
  });
  const s = reading.spotify;
  const spotify = duck.spotify && (!s || (
    (s.speakerName ? placeKey(s.speakerName) : null) === duck.spotify.speaker
    && (near(s.volume, duck.spotify.to) || near(s.volume, duck.spotify.from))
  )) ? duck.spotify : null;
  return { spotify, sonos };
}

/** Puts the volume back where it was. Safe to call when nothing is lowered. */
export async function restoreMusic(householdId: number, retry = true): Promise<boolean> {
  const duck = ducks.get(householdId);
  if (!duck) return false;
  ducks.delete(householdId);
  clearTimeout(duck.timer);
  const reading = await duck.ops.read().catch(() => null);
  const plan = planRestore(duck, reading);
  const failed: Pick<Duck, "spotify" | "sonos"> = { spotify: null, sonos: [] };
  await Promise.all([
    ...plan.sonos.map(item => duck.ops.setSonosVolume(item.roomId, item.from).catch(() => { failed.sonos.push(item); })),
    plan.spotify ? duck.ops.setSpotifyVolume(plan.spotify.from).catch(() => { failed.spotify = plan.spotify; }) : Promise.resolve(),
  ]);
  // A speaker that refused (busy, or the command limit): try once more shortly, so the music isn't left quiet.
  if (retry && (failed.spotify || failed.sonos.length) && !ducks.has(householdId)) {
    const again: Duck = { ...failed, ops: duck.ops, since: duck.since, timer: setTimeout(() => void restoreMusic(householdId, false), RESTORE_RETRY_MS) };
    (again.timer as { unref?: () => void }).unref?.();
    ducks.set(householdId, again);
  }
  return true;
}

/** Someone set the volume or moved the music by hand: whatever voice lowered is theirs now. */
export function forgetDuck(householdId: number): void {
  const duck = ducks.get(householdId);
  if (!duck) return;
  clearTimeout(duck.timer);
  ducks.delete(householdId);
}

/**
 * Someone set the volume by hand in some rooms only (the gym screen, in its own rooms): what voice
 * lowered there is theirs now, and whatever it lowered anywhere else (the kitchen's music while Homie
 * talks there) still comes back. `speakerNames`: those rooms' names, for Spotify playing on one of them.
 */
export function forgetDuckIn(householdId: number, roomIds: string[], speakerNames: string[]): void {
  const duck = ducks.get(householdId);
  if (!duck) return;
  duck.sonos = duck.sonos.filter(item => !(item.roomIds ?? [item.roomId]).some(id => roomIds.includes(id)));
  const here = new Set(speakerNames.map(placeKey));
  if (duck.spotify?.speaker && here.has(duck.spotify.speaker)) duck.spotify = null;
  if (!duck.spotify && !duck.sonos.length) forgetDuck(householdId);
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
