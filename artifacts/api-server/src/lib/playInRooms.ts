import { SpotifyError, problemMessage, type SpotifyAppConfig, type SpotifyTokenStore } from "./spotifyClient";
import { getMusicState, precheckMusicCommand, runMusicCommand, spotifyLinksFor, type MusicCommand } from "./kioskMusic";
import { noteMusicChanged } from "./musicChanged";
import { relayProblemReply, relayRooms, sendToRelay } from "./sonosRelay";
import { SonosError, sonosProblemMessage, type SonosAppConfig, type SonosTokenStore } from "./sonosClient";
import { forgetSonosStateCache, getSonosState, notePlayedIn, readyRoomsForSpotify, reportSpeakerEvent, spotifyWakeFailed, takeCommandSlot } from "./kioskSonos";
import { roomUnreachableReply } from "./favoriteMatch";
import { cleanPlaceName, spokenPlace } from "./musicPlaces";

// One way to play Spotify music in Sonos rooms, for the wall screen's Music
// tab, the signed-in app's Music page and voice, so all three behave the same:
//
//   1. The play's own checks (command limit, the household's playlist, the
//      explicit setting) run at the same time as the reads below; nothing on
//      the speakers changes unless they pass.
//   2. Sonos's groups and Spotify's device list are read together. If Spotify
//      lists a room, exactly those rooms are grouped under it (no regroup when
//      they already are) and Spotify plays there.
//   3. If not: the room leading its group plays for it, else another idle room
//      Spotify lists (muted, it hands over and leaves), else Spotify is asked to
//      move to the room's old id (only when nothing plays elsewhere), else the
//      room is woken with a favorite (lib/kioskSonos.ts). A play with
//      `wake: false` (the gym screen's) gets only the first of those.
//   4. Each outcome is reported (counts, times; never names) for the server log.

export type RoomPlay = Extract<MusicCommand, { kind: "play" | "play_item" }>;

export interface PlayLinks {
  householdId: number;
  spotify: { config: SpotifyAppConfig; store: SpotifyTokenStore };
  sonos: { config: SonosAppConfig; store: SonosTokenStore };
  allowExplicit: boolean;
}

export interface PlayInOptions {
  /**
   * false: a room Spotify can't see is never woken (no move to its old Spotify id, no Sonos favorite
   * started on it) and never reached through another room (an idle one borrowed, muted, to hand the music
   * over): only through the room leading a group it's already in. So nothing is added to the household's
   * memory of failed wakes, and the reply doesn't draw on a wake tried elsewhere. For the gym screen's
   * plays (routes/kioskGym.ts), which anyone at that screen can start: a favorite can't be checked for
   * explicit songs, a failed wake would hold off the kitchen's wakes for an hour, and a hand-over that
   * went wrong could leave the gym's music in a bedroom.
   */
  wake?: boolean;
}

export type PlayInResult =
  /** `playing`: a playlist chosen here for a plain "play music" (none was asked for), to say what started. */
  | { ok: true; roomNames: string[]; how: "relay" | "ready" | "group" | "helper" | "transfer" | "wake"; ms: number; playing?: string }
  /** `reply` is one plain sentence for the screen or to speak. */
  | { ok: false; problem: string; reply: string; from: "spotify" | "sonos"; ms: number };

/** The playlist HomeHub last started for each household, for a later plain "play music" (memory only). */
const lastPlaylist = new Map<number, string>();

export function forgetLastPlaylist(householdId?: number): void {
  if (householdId === undefined) lastPlaylist.clear();
  else lastPlaylist.delete(householdId);
}

export async function playIn(links: PlayLinks, roomIds: string[], asked: RoomPlay, options: PlayInOptions = {}): Promise<PlayInResult> {
  const { householdId, spotify, sonos, allowExplicit } = links;
  let command = asked;
  const started = Date.now();
  type Result = { ok: true; roomNames: string[]; how: "relay" | "ready" | "group" | "helper" | "transfer" | "wake"; playing?: string } | { ok: false; problem: string; reply: string; from: "spotify" | "sonos" };
  /** Where the time went on the relay route: HomeHub's own lookups, then the speaker's answer. */
  const timing: { lookupMs?: number; relayMs?: number } = {};
  const done = (result: Result): PlayInResult => {
    const ms = Date.now() - started;
    reportSpeakerEvent({ event: "play_in_rooms", householdId, rooms: roomIds.length, ms, outcome: result.ok ? `played_${result.how}` : result.problem, ...timing });
    return { ...result, ms };
  };

  // 1. The checks, alongside the reads; a refusal is kept rather than thrown, so it's never unhandled.
  const checked = precheckMusicCommand(householdId, command, spotify.config, spotify.store, allowExplicit).then(() => null, (error: unknown) => error);
  const beforeChange = checked.then(error => { if (error) throw error; });
  // Awaited by the Sonos route only; a refusal is handled through `checked` everywhere else.
  beforeChange.catch(() => undefined);

  // 0. The wall screen app's Sonos relay, when it's connected and found these rooms: the speakers play the
  //    Spotify links themselves over the home network, so an idle room needs no Spotify Connect step.
  const relay = relayRooms(householdId);
  const named = roomIds.map(id => relay.find(room => room.uuid === id));
  if (named.length > 0 && named.every(room => room !== undefined)) {
    // Looked up together, not one after another: the play's checks, the rooms' names and groups, and (for a
    // play that names its music) the Spotify links. Nothing is sent to the speaker until the checks pass.
    const statePromise = getSonosState(householdId, sonos.config, sonos.store).catch(() => null);
    const plain = command.kind === "play" && !command.playlistId;
    const early = plain ? null : spotifyLinksFor(householdId, command, spotify.config, spotify.store, allowExplicit)
      .then(found => ({ found }), (error: unknown) => ({ error }));
    const refused = await checked;
    if (refused) return done(spotifyProblem(refused));
    // Said on the screen and out loud: the Sonos account's own room names, never what the relay reported.
    const state = await statePromise;
    const names = roomIds.map(id => state?.rooms.find(room => room.id === id)?.name ?? "the speaker");
    const place = spokenPlace(names);
    const Place = place.charAt(0).toUpperCase() + place.slice(1);
    let playing: string | undefined;
    if (command.kind === "play" && !command.playlistId) {
      // A plain "play music here". Never takes over the household's Spotify playing somewhere else (a phone,
      // the car): that isn't the wall screen's to cut off.
      const music = await getMusicState(householdId, spotify.config, spotify.store, { speakersMs: 60_000 }).catch(() => null);
      // (Known only when Spotify answered: its last look, while its limit is on, never refuses a Play.)
      const elsewhere = music?.nowPlaying?.isPlaying ? music.nowPlaying.speaker?.name ?? "another device" : null;
      if (elsewhere && !names.includes(elsewhere)) {
        return done({ ok: false, problem: "playing_elsewhere", from: "sonos", reply: `Spotify is playing on ${cleanPlaceName(elsewhere)}. Move it from there, or tell me what to play here.` });
      }
      // A room paused on something (and grouped with nothing else) picks it back up, on the speaker itself.
      const group = state?.groups.find(item => item.roomIds.includes(roomIds[0]));
      if (group?.playback === "paused" && group.roomIds.length === roomIds.length && roomIds.every(id => group.roomIds.includes(id))) {
        try {
          takeCommandSlot(householdId);
        } catch (error) {
          return done({ ok: false, problem: "rate_limited", from: "sonos", reply: sonosProblemMessage(error instanceof SonosError ? error.problem : "rate_limited") });
        }
        const resumed = await sendToRelay(householdId, { kind: "resume", room: roomIds[0] });
        if (resumed.ok) {
          forgetSonosStateCache(householdId);
          noteMusicChanged(householdId);
          notePlayedIn(householdId, roomIds);
          return done({ ok: true, roomNames: names, how: "relay" });
        }
        // It may still have started: don't start something else on top of it.
        if (resumed.problem === "relay_timeout") return done({ ok: false, problem: "relay_timeout", from: "sonos", reply: relayProblemReply("relay_timeout", Place) });
        // Otherwise (nothing queued there after all, or the relay just went away) start the household's music.
      }
      // Never a silent nothing: the playlist HomeHub last played, else the first of the household's playlists.
      if (!music || (music.error && !(music.error.problem === "rate_limited" && music.playlists.length > 0))) return done(spotifyProblem(music?.error ?? new SpotifyError("unavailable", "Spotify unavailable")));
      const pick = music?.playlists.find(item => item.id === lastPlaylist.get(householdId)) ?? music?.playlists[0];
      if (!pick) {
        return done({ ok: false, problem: "nothing_to_play", from: "sonos", reply: `Nothing is queued in ${place}. Say what to play, like "play the Beatles".` });
      }
      command = { kind: "play", playlistId: pick.id, deviceId: null };
      playing = pick.name;
    }
    const got = early ? await early : await spotifyLinksFor(householdId, command, spotify.config, spotify.store, allowExplicit)
      .then(found => ({ found }), (error: unknown) => ({ error }));
    if ("error" in got) return done(spotifyProblem(got.error));
    const links = got.found;
    timing.lookupMs = Date.now() - started;
    const sentAt = Date.now();
    const shuffle = command.shuffle === true;
    const result = await sendToRelay(householdId, shuffle ? { kind: "play", rooms: roomIds, links, shuffle } : { kind: "play", rooms: roomIds, links });
    timing.relayMs = Date.now() - sentAt;
    if (result.ok) {
      // The rooms may be grouped differently now: the next look asks Sonos.
      forgetSonosStateCache(householdId);
      noteMusicChanged(householdId);
      notePlayedIn(householdId, roomIds);
      if (command.kind === "play" && command.playlistId) lastPlaylist.set(householdId, command.playlistId);
      return done({ ok: true, roomNames: names, how: "relay", playing });
    }
    // Only a play the relay never got falls back to the cloud; one that was slow may still have started, so
    // the music isn't started a second time.
    if (result.problem !== "relay_offline" && result.problem !== "relay_not_sent") {
      return done({ ok: false, problem: result.problem ?? "failed", from: "sonos", reply: relayProblemReply(result.problem, Place) });
    }
    // The cloud route below: what was asked for, not the playlist chosen for the relay.
    command = asked;
  }

  let ready;
  try {
    ready = await readyRoomsForSpotify(householdId, roomIds, sonos.config, sonos.store, spotify, beforeChange, { wake: options.wake });
  } catch (error) {
    // A play the checks refused is reported as that, whatever Sonos said meanwhile.
    const refused = await checked;
    if (refused) return done(spotifyProblem(refused));
    if (error instanceof SonosError && error.problem === "spotify_not_found") {
      const state = await getSonosState(householdId, sonos.config, sonos.store).catch(() => null);
      const names = roomIds.map(id => state?.rooms.find(room => room.id === id)?.name).filter((name): name is string => !!name);
      // A play that never wakes says nothing about a wake tried elsewhere (that memory is the household's).
      const woke = options.wake === false ? null : spotifyWakeFailed(householdId);
      const reply = names.length ? roomUnreachableReply(names, woke) : sonosProblemMessage("spotify_not_found");
      // Nothing HomeHub did is playing there; say so when the room is playing something of its own.
      const busy = state?.groups.find(group => group.playback === "playing" && group.roomIds.some(id => roomIds.includes(id)));
      const own = busy && !(woke?.stillPlaying)
        ? ` ${spokenPlace(names.slice(0, 1))} is still playing ${busy.nowPlaying?.title ? cleanPlaceName(busy.nowPlaying.title) : "what it had on"} from the Sonos app; I left that alone.`.replace(/^ the /, " The ")
        : "";
      return done({ ok: false, problem: "spotify_not_found", from: "sonos", reply: reply + own });
    }
    if (error instanceof SonosError) return done({ ok: false, problem: error.problem, from: "sonos", reply: sonosProblemMessage(error.problem) });
    if (error instanceof SpotifyError) return done(spotifyProblem(error));
    return done({ ok: false, problem: "unavailable", from: "sonos", reply: sonosProblemMessage("unavailable") });
  }

  try {
    await runMusicCommand(householdId, { ...command, deviceId: ready.deviceId }, spotify.config, spotify.store, allowExplicit);
  } catch (error) {
    // A room woken for this play doesn't keep playing the waking favorite; a borrowed room leaves and is unmuted.
    await ready.undoWake?.().catch(() => undefined);
    return done(spotifyProblem(error));
  }
  // A room that only led the group for Spotify leaves now; the music stays with the rooms asked for.
  await ready.afterPlay?.().catch(() => undefined);
  notePlayedIn(householdId, roomIds);
  if (command.kind === "play" && command.playlistId) lastPlaylist.set(householdId, command.playlistId);
  return done({ ok: true, roomNames: ready.roomNames, how: ready.how });
}

function spotifyProblem(error: unknown): { ok: false; problem: string; reply: string; from: "spotify" } {
  const problem = error instanceof SpotifyError ? error.problem : "unavailable";
  return { ok: false, problem, reply: problemMessage(problem), from: "spotify" };
}
