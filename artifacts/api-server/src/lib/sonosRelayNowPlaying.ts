import { cleanMs, type PlayModes, type SonosNowPlaying, type SonosPlayback } from "./sonosClient";

// What the Sonos relay (the wall screen app, artifacts/wall-screen-android)
// sees each group playing, straight from the speakers on the home network.
//
// Music the relay starts is a Sonos queue loaded over the LAN, not Spotify
// Connect: Spotify doesn't report it, and the Sonos cloud's playbackMetadata
// may have no title for it (the queue items carry none). The relay reads each
// group leader's transport state, track and play mode (UPnP GetTransportInfo,
// GetPositionInfo, GetTransportSettings) and reports them every few seconds.
//
// The relay is a device on someone's Wi-Fi: everything it sends is untrusted
// text. Titles are cleaned and cut short; a track link is used only to pull a
// Spotify track id out (never fetched); album art from the speaker is never
// used (it's a LAN address). Title, artist and art come from Spotify's own
// answer for that track id when Spotify can be asked. Kept in memory: one server.

export interface RelayGroupReport {
  /** The group leader's Sonos player id (the same id the Sonos cloud uses). */
  coordinatorId: string;
  playback: SonosPlayback;
  /** From the track link, e.g. x-sonos-spotify:spotify%3atrack%3a<id>?sid=12. */
  spotifyTrackId: string | null;
  title: string;
  artist: string;
  album: string;
  positionMs: number | null;
  durationMs: number | null;
  playModes: PlayModes | null;
}

export interface ResolvedTrack { title: string; subtitle: string; imageUrl: string | null }

interface Stored extends RelayGroupReport { at: number; track: ResolvedTrack | null }

/** How long a report counts: the relay reports every 5 s while anything plays, 30 s otherwise. */
export const RELAY_NOW_PLAYING_FRESH_MS = 40_000;
const MAX_GROUPS = 16;
const ROOM_ID = /^RINCON_[A-Za-z0-9]{10,40}$/;
const TRACK_ID = /spotify(?::|%3a|%253a)track(?::|%3a|%253a)([A-Za-z0-9]{22})(?![A-Za-z0-9])/i;
const PLAY_MODES: Record<string, PlayModes> = {
  NORMAL: { shuffle: false, repeat: "off" },
  REPEAT_ALL: { shuffle: false, repeat: "all" },
  REPEAT_ONE: { shuffle: false, repeat: "one" },
  SHUFFLE_NOREPEAT: { shuffle: true, repeat: "off" },
  SHUFFLE: { shuffle: true, repeat: "all" },
  SHUFFLE_REPEAT_ONE: { shuffle: true, repeat: "one" },
};

const reports = new Map<number, Map<string, Stored>>();
/** Spotify's answer per track id, shared by households (it's Spotify's public catalogue). */
const tracks = new Map<string, { at: number; track: ResolvedTrack | null }>();
const TRACK_KEEP_MS = 6 * 60 * 60_000;
const MAX_TRACKS = 500;
/** New tracks looked up on Spotify per household per minute: a song changes every few minutes. */
const LOOKUPS_PER_MINUTE = 12;
const lookups = new Map<number, number[]>();
/** Tracks Spotify couldn't say just now: the relay reports every few seconds, so each is left alone this long. */
const TRACK_RETRY_MS = 2 * 60_000;
const failedTracks = new Map<string, number>();

function takeLookup(householdId: number, now: number): boolean {
  const recent = (lookups.get(householdId) ?? []).filter(at => now - at < 60_000);
  if (recent.length >= LOOKUPS_PER_MINUTE) { lookups.set(householdId, recent); return false; }
  lookups.set(householdId, [...recent, now]);
  return true;
}

/** Plain text from the relay: no control characters or markup, one line, cut short. */
function plain(value: unknown, max = 100): string {
  if (typeof value !== "string") return "";
  return value.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029<>]/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
}

function playbackOf(value: unknown): SonosPlayback | null {
  if (value === "PLAYING" || value === "TRANSITIONING") return "playing";
  if (value === "PAUSED_PLAYBACK") return "paused";
  if (value === "STOPPED" || value === "NO_MEDIA_PRESENT") return "idle";
  return null;
}

/** The groups a relay reported, cleaned. An odd entry is dropped, not the whole report. */
export function cleanRelayGroups(value: unknown): RelayGroupReport[] | null {
  if (!Array.isArray(value)) return null;
  const groups: RelayGroupReport[] = [];
  for (const raw of value.slice(0, MAX_GROUPS * 2)) {
    if (groups.length >= MAX_GROUPS) break;
    const item = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
    const playback = playbackOf(item.state);
    if (typeof item.uuid !== "string" || !ROOM_ID.test(item.uuid) || !playback) continue;
    if (groups.some(group => group.coordinatorId === item.uuid)) continue;
    const link = typeof item.trackUri === "string" ? item.trackUri.slice(0, 600) : "";
    const duration = cleanMs(item.durationMs);
    const position = cleanMs(item.positionMs);
    groups.push({
      coordinatorId: item.uuid,
      playback,
      spotifyTrackId: TRACK_ID.exec(link)?.[1] ?? null,
      title: plain(item.title),
      artist: plain(item.artist),
      album: plain(item.album),
      positionMs: position !== null && duration !== null ? Math.min(position, duration) : position,
      durationMs: duration,
      playModes: typeof item.playMode === "string" ? PLAY_MODES[item.playMode] ?? null : null,
    });
  }
  return groups;
}

/** A track id's title, artist and cover from Spotify (cached); null when Spotify can't say. */
export type TrackResolver = (trackId: string) => Promise<ResolvedTrack | null>;

/**
 * Records a relay's report. Tracks it hasn't seen are looked up on Spotify by
 * id (one call per new track), before the report is stored, so the screen
 * never shows the relay's own words while Spotify's are on the way.
 */
export async function noteRelayGroups(householdId: number, groups: RelayGroupReport[], resolve: TrackResolver | null, now = Date.now()): Promise<void> {
  const ids = [...new Set(groups.filter(group => group.playback !== "idle").map(group => group.spotifyTrackId).filter((id): id is string => !!id))];
  await Promise.all(ids.map(async id => {
    const known = tracks.get(id);
    if (known && now - known.at < TRACK_KEEP_MS) return;
    if (now - (failedTracks.get(id) ?? -Infinity) < TRACK_RETRY_MS) return;
    if (!resolve || !takeLookup(householdId, now)) return;
    const track = await resolve(id).catch(() => null);
    // A failed look is tried again on a report a couple of minutes on.
    if (!track) {
      if (failedTracks.size >= MAX_TRACKS) failedTracks.clear();
      failedTracks.set(id, now);
      return;
    }
    failedTracks.delete(id);
    if (tracks.size >= MAX_TRACKS) tracks.delete(tracks.keys().next().value as string);
    tracks.set(id, { at: now, track });
  }));
  const stored = new Map<string, Stored>();
  for (const group of groups) {
    stored.set(group.coordinatorId, { ...group, at: now, track: group.spotifyTrackId ? tracks.get(group.spotifyTrackId)?.track ?? null : null });
  }
  reports.set(householdId, stored);
}

/** A control just changed a group's play modes: show that until the relay next looks. */
export function noteRelayPlayModes(householdId: number, coordinatorId: string, playModes: PlayModes): void {
  const stored = reports.get(householdId)?.get(coordinatorId);
  if (stored) stored.playModes = playModes;
}

/**
 * A Pause or Play through the Sonos cloud just worked on this group: the relay's last report (from before it)
 * says otherwise, so it's corrected until the relay next looks. Only a group with music on it.
 */
export function noteRelayPlayback(householdId: number, coordinatorId: string, playback: "playing" | "paused"): void {
  const stored = reports.get(householdId)?.get(coordinatorId);
  if (stored && stored.playback !== "idle") stored.playback = playback;
}

export function forgetRelayGroups(householdId?: number): void {
  if (householdId === undefined) { reports.clear(); tracks.clear(); lookups.clear(); failedTracks.clear(); }
  else reports.delete(householdId);
}

/** Fresh reports by group leader. */
export function relayGroups(householdId: number, now = Date.now()): Map<string, Stored> {
  const fresh = new Map<string, Stored>();
  for (const [id, stored] of reports.get(householdId) ?? []) if (now - stored.at < RELAY_NOW_PLAYING_FRESH_MS) fresh.set(id, stored);
  return fresh;
}

interface MergeableGroup { coordinatorId: string; playback: SonosPlayback; nowPlaying: SonosNowPlaying | null; playModes?: PlayModes | null }

/**
 * The Sonos cloud's groups, with what the relay saw on the speakers laid over
 * them: its playing/paused state, and its track when the cloud has no title
 * (or the relay knows the Spotify track), plus how far in and the play modes.
 */
export function mergeRelayGroups<T extends MergeableGroup>(groups: T[], reported: Map<string, Stored>, now = Date.now()): T[] {
  if (reported.size === 0) return groups;
  return groups.map(group => {
    const seen = reported.get(group.coordinatorId);
    if (!seen) return group;
    const elapsed = seen.playback === "playing" && seen.positionMs !== null ? now - seen.at : 0;
    const progressMs = seen.positionMs === null ? null : Math.min(seen.positionMs + elapsed, seen.durationMs ?? Infinity);
    const fromRelay: SonosNowPlaying | null = seen.track
      ? { ...seen.track, source: "Spotify", progressMs, durationMs: seen.durationMs }
      : seen.title
        ? { title: seen.title, subtitle: seen.artist || seen.album, imageUrl: null, source: seen.spotifyTrackId ? "Spotify" : null, progressMs, durationMs: seen.durationMs }
        : null;
    const cloud = group.nowPlaying;
    const nowPlaying = seen.playback === "idle" ? null
      : seen.track || !cloud ? fromRelay ?? cloud
      : { ...cloud, progressMs: cloud.progressMs ?? progressMs, durationMs: cloud.durationMs ?? seen.durationMs };
    return { ...group, playback: seen.playback, nowPlaying, playModes: seen.playModes ?? group.playModes ?? null };
  });
}
