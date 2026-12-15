import type { SonosPlayback } from "./sonosClient";

// A Pause (or Play) that worked sticks for a few seconds.
//
// Several things report what's playing, each a little late: the Sonos cloud
// (cached 12 s), Spotify (it takes a moment to notice its own pause), and the
// wall screen app's relay, which reads the speakers itself every 5-15 s and is
// laid over the cloud's view (lib/sonosRelayNowPlaying.ts). A Pause through the
// Sonos cloud isn't seen by the relay until its next look, and a report it read
// just before the Pause can arrive just after it. Any of those said "playing"
// again within a second of the Pause, and the Music tab flipped back (AJ,
// 2026-12-15: "pressed pause, and it started playing again").
//
// So once a control has worked, what it set is what HomeHub reports for that
// group (or Spotify) for PLAYBACK_HOLD.ms; after that the speakers are believed
// again, so a Play from the Sonos app or a phone shows within seconds. Memory
// only, one server; nothing here ever sends a command.

export const PLAYBACK_HOLD = { ms: 8_000 };

interface Hold { at: number; playing: boolean }

/** Per household: holds on Sonos rooms (any room of the group controlled) and on Spotify. */
const sonosHolds = new Map<number, { roomIds: string[]; hold: Hold }>();
const spotifyHolds = new Map<number, Hold>();

/** What a report said against a hold, for the one log line per hold (codes only). */
export type HoldSource = "sonos_cloud" | "relay" | "spotify";
let staleReporter: (info: { householdId: number; source: HoldSource; held: "paused" | "playing" }) => void = () => {};
/** The server logs when a hold covered a stale report: on real speakers that's the sign the bug was this. */
export function reportStaleReadsTo(report: typeof staleReporter): void {
  staleReporter = report;
}
const reported = new Set<string>();

function live(hold: Hold | undefined, now: number): hold is Hold {
  return !!hold && now - hold.at < PLAYBACK_HOLD.ms;
}

/** A Pause or Play on a Sonos group worked: `roomIds` are the group's rooms (or at least its leader). */
export function holdSonosPlayback(householdId: number, roomIds: string[], playing: boolean, now = Date.now()): void {
  if (roomIds.length === 0) return;
  sonosHolds.set(householdId, { roomIds: [...roomIds], hold: { at: now, playing } });
  // Spotify playing on this group stops or starts with it: an older Spotify hold no longer says anything.
  spotifyHolds.delete(householdId);
}

/** A Pause or Play through Spotify worked. */
export function holdSpotifyPlayback(householdId: number, playing: boolean, now = Date.now()): void {
  spotifyHolds.set(householdId, { at: now, playing });
}

function noteStale(householdId: number, source: HoldSource, hold: Hold): void {
  // Once per hold and source, so a screen polling every few seconds logs it once.
  const key = `${householdId}:${source}:${hold.at}`;
  if (reported.has(key)) return;
  if (reported.size > 200) reported.clear();
  reported.add(key);
  try {
    staleReporter({ householdId, source, held: hold.playing ? "playing" : "paused" });
  } catch {
    // Logging never breaks reading.
  }
}

interface HoldableGroup { coordinatorId: string; roomIds: string[]; playback: SonosPlayback }

/**
 * Groups as HomeHub reports them: a group just paused or played here keeps that state for a few seconds,
 * whatever a late report says. `cloud` is what the Sonos cloud itself said per group leader (for the log only:
 * a stale state the cloud didn't give came from the relay).
 */
export function heldSonosGroups<T extends HoldableGroup>(householdId: number, groups: T[], cloud: Map<string, SonosPlayback> | null = null, now = Date.now()): T[] {
  const entry = sonosHolds.get(householdId);
  if (!entry || !live(entry.hold, now)) return groups;
  const want: SonosPlayback = entry.hold.playing ? "playing" : "paused";
  return groups.map(group => {
    if (!group.roomIds.some(id => entry.roomIds.includes(id)) && !entry.roomIds.includes(group.coordinatorId)) return group;
    // An idle group has nothing on it to hold (the music ended, or it was moved away).
    if (group.playback === want || group.playback === "idle") return group;
    const cloudSaid = cloud?.get(group.coordinatorId);
    noteStale(householdId, cloudSaid !== undefined && cloudSaid !== want ? "sonos_cloud" : "relay", entry.hold);
    return { ...group, playback: want };
  });
}

/** Spotify's now playing as HomeHub reports it, held like the groups. */
export function heldSpotifyNow<T extends { isPlaying: boolean }>(householdId: number, nowPlaying: T | null, now = Date.now()): T | null {
  const hold = spotifyHolds.get(householdId);
  if (!nowPlaying || !live(hold, now) || nowPlaying.isPlaying === hold.playing) return nowPlaying;
  noteStale(householdId, "spotify", hold);
  return { ...nowPlaying, isPlaying: hold.playing };
}

/** Whether music on these rooms was paused here within the hold (anything automatic leaves it alone). */
export function pausedHereJustNow(householdId: number, roomIds: string[], now = Date.now()): boolean {
  const entry = sonosHolds.get(householdId);
  return !!entry && live(entry.hold, now) && !entry.hold.playing && roomIds.some(id => entry.roomIds.includes(id));
}

export function forgetPlaybackHolds(householdId?: number): void {
  if (householdId === undefined) { sonosHolds.clear(); spotifyHolds.clear(); reported.clear(); return; }
  sonosHolds.delete(householdId);
  spotifyHolds.delete(householdId);
}
