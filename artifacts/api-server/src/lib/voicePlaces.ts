// "Play X in the sport court": voice music that names a place. The place is
// found once (lib/musicPlaces.ts) among the Sonos rooms and the Spotify
// speakers; a Sonos room gets Spotify on it first, then plays. Everything
// goes through the same checked commands the screen uses (lib/kioskMusic.ts
// and lib/kioskSonos.ts), with their command limits, so voice can't do
// anything a tap can't.

import { playIn, type PlayInResult } from "./playInRooms";
import { SonosError, type SonosAppConfig, type SonosFavorite, type SonosTokenStore } from "./sonosClient";
import { SpotifyError, problemMessage } from "./spotifyClient";
import { getSonosFavorites, playSonosFavorite, spotifyWakeFailed, runSonosCommand, type SonosGroupState, type SpotifyLink } from "./kioskSonos";
import { didYouMeanFavorite, favoriteMissingReply, roomUnreachableReply, favoritesOffer, matchFavorite, noSuchPlaylistReply } from "./favoriteMatch";
import { getMusicState } from "./kioskMusic";
import { pickBestResult, searchMusic } from "./musicSearch";
import { pickMusic, searchPlayReply, type VoiceAction } from "./voiceCommands";
import {
  cleanPlaceName,
  matchPlaces,
  placeNamedIn,
  placeNotFoundReply,
  roomNotInSpotifyReply,
  spokenPlace,
  spotifySpeakerForRoom,
  type PlaceRoom,
  type PlaceSpeaker,
} from "./musicPlaces";
import { roomProblemReply } from "./voiceSonos";

export type VoiceMusicAction = Extract<VoiceAction, { type: "music.control" | "music.volume" | "music.playlist" | "music.status" }>;

export type VoicePlace =
  /** No place said (or one the person didn't say): music works as before. */
  | { kind: "default" }
  /** A Spotify Connect speaker, by its exact name. */
  | { kind: "speaker"; name: string }
  | { kind: "rooms"; rooms: PlaceRoom[] }
  | { kind: "reply"; reply: string };

/** Every place by name, Sonos rooms first, without listing a Sonos room twice. */
export function placeNames(rooms: PlaceRoom[], speakers: PlaceSpeaker[]): string[] {
  const others = speakers.filter(speaker => !rooms.some(room => spotifySpeakerForRoom(room.name, [speaker])));
  return [...rooms.map(room => room.name), ...others.map(speaker => speaker.name)];
}

/**
 * Where a music action should play. `heard` is what the person said: a place
 * the AI step picked only counts when its name was said, so the model can't
 * send music somewhere on its own.
 */
export function placeForVoice(
  spoken: string | null, heard: string, rooms: PlaceRoom[], speakers: PlaceSpeaker[],
  /** A plainer reason when the place isn't there (a room that's off or asleep, Sonos unreachable): lib/voiceSonosRooms.ts. */
  whyMissing: (spoken: string) => string | null = () => null,
): VoicePlace {
  if (!spoken || !spoken.trim()) return { kind: "default" };
  const found = matchPlaces(spoken, rooms, speakers);
  if (found.kind === "none") {
    // The AI's own words for a place nobody named: ignore them.
    if (!placeNamedIn(spoken, heard)) return { kind: "default" };
    // Echos only come up when Spotify lists speakers besides the Sonos rooms.
    const others = placeNames(rooms, speakers).length > rooms.length;
    return { kind: "reply", reply: whyMissing(spoken) ?? placeNotFoundReply(spoken, placeNames(rooms, speakers), others) };
  }
  if (found.kind === "ambiguous") {
    const options = found.options.slice(0, 3).map(cleanPlaceName);
    return { kind: "reply", reply: `Did you mean ${options.slice(0, -1).join(", ")} or ${options[options.length - 1]}?` };
  }
  if (found.kind === "mixed") {
    return { kind: "reply", reply: "I can play on several Sonos rooms together, but not on a Sonos room and another speaker at the same time." };
  }
  const target = found.target;
  if (target.kind === "speaker") {
    return placeNamedIn(target.speaker.name, heard) ? { kind: "speaker", name: target.speaker.name } : { kind: "default" };
  }
  const said = target.everywhere
    ? (placeNamedIn("everywhere", heard) ? target.rooms : [])
    : target.rooms.filter(room => placeNamedIn(room.name, heard));
  return said.length ? { kind: "rooms", rooms: said } : { kind: "default" };
}

export interface MusicLinks {
  householdId: number;
  spotify: SpotifyLink | null;
  sonos: { config: SonosAppConfig; store: SonosTokenStore } | null;
  /** The household's explicit-music setting, read only when something is about to play. */
  allowExplicit: () => Promise<boolean>;
}

/** Spotify problems in words that fit being spoken ("pick a speaker" can't be tapped by voice). */
export function voiceMusicProblem(problem: SpotifyError["problem"]): string {
  if (problem === "no_device") return "Nothing is playing right now. Say which speaker, like \"play music in the kitchen\".";
  return problemMessage(problem);
}

type Outcome = { done: boolean; reply: string };

function sonosReply(error: unknown, rooms: PlaceRoom[]): string {
  if (error instanceof SonosError && error.problem === "spotify_not_found") return roomNotInSpotifyReply(rooms.map(room => room.name));
  if (error instanceof SonosError && error.problem === "spotify_problem") return "Spotify couldn't start the music. Check the Music tab.";
  return roomProblemReply(error);
}

/** A failed room play, said aloud: Spotify's problems in voice words, Sonos's as the screen says them. */
/** Problems playIn words itself (the relay's, nothing to play, music playing elsewhere): said as written. */
const OWN_REPLY = new Set(["nothing_to_play", "playing_elsewhere", "rate_limited", "relay_timeout", "spotify_not_added", "speaker_unreachable", "unknown_room", "refused", "failed"]);

function playProblemReply(played: Extract<PlayInResult, { ok: false }>, rooms: PlaceRoom[]): string {
  if (OWN_REPLY.has(played.problem)) return played.reply;
  if (played.from === "spotify") return voiceMusicProblem(played.problem as SpotifyError["problem"]);
  return sonosReply(new SonosError(played.problem as SonosError["problem"], played.reply), rooms);
}

/** One room per group, so pause and skip go to each group once. */
function oneRoomPerGroup(rooms: PlaceRoom[], groups: Pick<SonosGroupState, "roomIds">[]): PlaceRoom[] {
  const seen = new Set<number>();
  return rooms.filter(room => {
    const at = groups.findIndex(group => group.roomIds.includes(room.id));
    if (at < 0) return true;
    if (seen.has(at)) return false;
    seen.add(at);
    return true;
  });
}

/** What runMusicInRooms can do on Sonos rooms; "what's playing" and "go back" stay Spotify's. */
export function playsInRooms(action: VoiceMusicAction): boolean {
  return action.type !== "music.status" && !(action.type === "music.control" && action.command === "previous");
}

/** Music on Sonos rooms: "play X in the sport court", "pause the kitchen", "volume 5 in the basement". */
export async function runMusicInRooms(
  action: Exclude<VoiceMusicAction, { type: "music.status" }>,
  rooms: PlaceRoom[],
  groups: Pick<SonosGroupState, "roomIds">[],
  links: MusicLinks,
): Promise<Outcome> {
  const { householdId, spotify, sonos } = links;
  if (!sonos) return { done: false, reply: "The Sonos speakers aren't available right now." };
  const where = ` in ${spokenPlace(rooms.map(room => room.name))}`;

  if (action.type === "music.playlist") return playNamedInRooms(action, rooms, links);

  if (action.type === "music.control" && action.command === "play") {
    // "Play music in the kitchen": Spotify there if it can see the room, else whatever the room had.
    try {
      const failedBefore = spotifyWakeFailed(householdId);
      if (spotify) {
        const played = await playIn({ householdId, spotify, sonos, allowExplicit: await links.allowExplicit() }, rooms.map(room => room.id), { kind: "play", playlistId: null, deviceId: null });
        if (played.ok) return { done: true, reply: played.playing ? `Playing ${cleanPlaceName(played.playing)} in ${spokenPlace(played.roomNames)}.` : `Playing in ${spokenPlace(played.roomNames)}.` };
        if (played.problem !== "spotify_not_found") return { done: false, reply: playProblemReply(played, rooms) };
        // A wake that just failed stopped its favorite: don't resume it, say why instead.
        const woke = spotifyWakeFailed(householdId);
        if (woke?.outcome === "not_listed" && !failedBefore) {
          return { done: false, reply: roomUnreachableReply(rooms.map(room => room.name), woke) };
        }
      }
      try {
        await runSonosCommand(householdId, { kind: "play", roomId: rooms[0].id }, sonos.config, sonos.store, spotify);
        return { done: true, reply: `Playing${where}.` };
      } catch {
        const favorites = await getSonosFavorites(householdId, sonos.config, sonos.store).catch(() => [] as SonosFavorite[]);
        return { done: false, reply: `Nothing is queued${where}.${favoritesOffer(favorites) || " Say what to play, like \"play the Beatles\"."}` };
      }
    } catch (error) {
      if (error instanceof SpotifyError) return { done: false, reply: voiceMusicProblem(error.problem) };
      return { done: false, reply: sonosReply(error, rooms) };
    }
  }

  try {
    const targets = oneRoomPerGroup(rooms, groups);
    if (action.type === "music.control") {
      const kind = action.command === "next" ? "next" : action.command === "previous" ? "previous" : "pause";
      for (const room of targets) await runSonosCommand(householdId, { kind, roomId: room.id }, sonos.config, sonos.store, spotify);
      return { done: true, reply: kind === "pause" ? `Paused${where}.` : kind === "previous" ? `Going back${where}.` : `Skipping${where}.` };
    }
    // Volume
    for (const room of targets) {
      if (action.change === "set") {
        await runSonosCommand(householdId, { kind: "volume", roomId: room.id, percent: action.percent ?? 50 }, sonos.config, sonos.store, spotify);
      } else {
        const delta = action.percent ?? 10;
        await runSonosCommand(householdId, { kind: "volumeBy", roomId: room.id, delta: action.change === "up" ? delta : -delta }, sonos.config, sonos.store, spotify);
      }
    }
    if (action.change === "set") return { done: true, reply: action.percent === 0 ? `Muted${where}.` : `Volume ${Math.round((action.percent ?? 50) / 10)}${where}.` };
    return { done: true, reply: `Turned ${spokenPlace(rooms.map(room => room.name))} ${action.change}.` };
  } catch (error) {
    return { done: false, reply: sonosReply(error, rooms) };
  }
}

type Best = NonNullable<ReturnType<typeof pickBestResult>>;

/**
 * "Play X in the sport court": through Spotify Connect when Spotify can see
 * the room; otherwise one of the household's Sonos Favorites (or Sonos
 * playlists) by that name, loaded on the room by Sonos itself; otherwise plain
 * words on what's missing and what can play there.
 */
async function playNamedInRooms(action: Extract<VoiceMusicAction, { type: "music.playlist" }>, rooms: PlaceRoom[], links: MusicLinks): Promise<Outcome> {
  const { householdId, spotify } = links;
  const sonos = links.sonos!;
  const roomIds = rooms.map(room => room.id);
  const roomNames = rooms.map(room => room.name);
  try {
    const favorites = await getSonosFavorites(householdId, sonos.config, sonos.store).catch(() => [] as SonosFavorite[]);
    const playFavorite = async (item: SonosFavorite): Promise<Outcome> => {
      const played = await playSonosFavorite(householdId, roomIds, item, sonos.config, sonos.store);
      return { done: true, reply: `Playing ${cleanPlaceName(item.name)} in ${spokenPlace(played.roomNames)}.` };
    };

    // What Spotify would play: one of the household's playlists, or the best search result.
    let playlist: { id: string; name: string } | null = null;
    let best: Best | null = null;
    let householdPlaylists: string[] = [];
    let notOnSpotify: string | null = null;
    let askedForPlaylist = false;
    let allowExplicit = false;
    if (spotify) {
      allowExplicit = await links.allowExplicit();
      const state = await getMusicState(householdId, spotify.config, spotify.store);
      if (!state.error) {
        householdPlaylists = state.playlists.map(item => item.name);
        const pick = pickMusic(action, state.playlists);
        if (pick.kind === "reply") return { done: false, reply: pick.reply };
        if (pick.kind === "playlist") playlist = { id: pick.id, name: pick.name };
        else {
          askedForPlaylist = action.prefer === "playlist";
          const results = await searchMusic(householdId, pick.query, allowExplicit, spotify.config, spotify.store);
          best = pickBestResult(pick.query, results, pick.prefer);
          if (!best && results.hiddenExplicit > 0) notOnSpotify = `What I found for ${pick.query} is marked explicit, and explicit music is off.`;
        }
      }
    }

    // Spotify Connect first: it plays anything Spotify has.
    if (spotify && (playlist || best)) {
      const shuffle = action.shuffle === true && best?.type !== "track";
      const command = best
        ? { kind: "play_item" as const, item: { type: best.type, id: best.id }, deviceId: null, ...(shuffle ? { shuffle } : {}) }
        : { kind: "play" as const, playlistId: playlist!.id, deviceId: null, ...(shuffle ? { shuffle } : {}) };
      // The same play as the screen's (lib/playInRooms.ts): a play Spotify would refuse is refused before any regrouping.
      const played = await playIn({ householdId, spotify, sonos, allowExplicit }, roomIds, command);
      if (played.ok) {
        const said = ` in ${spokenPlace(played.roomNames)}`;
        const reply = best ? searchPlayReply(best, allowExplicit, said) : `Playing ${playlist!.name}${said}.`;
        return { done: true, reply: shuffle ? reply.replace(/^Playing\b/, "Shuffling") : reply };
      }
      if (played.problem !== "spotify_not_found") return { done: false, reply: playProblemReply(played, rooms) };
    }

    // Spotify hid an explicit match while explicit is off: say so, rather than playing a favorite that sounds like it.
    if (notOnSpotify) return { done: false, reply: notOnSpotify };
    // Spotify can't reach the room (or isn't set up): a Sonos Favorite by that name.
    for (const name of [playlist?.name, action.name]) {
      if (!name) continue;
      const found = matchFavorite(name, favorites);
      if (found.kind === "match") return playFavorite(found.item);
      if (found.kind === "ambiguous") return { done: false, reply: didYouMeanFavorite(found.options) };
    }
    // A playlist none of the household's playlists sounds like: say that, not that the speaker is missing.
    if (askedForPlaylist && !playlist) return { done: false, reply: noSuchPlaylistReply(action.name, householdPlaylists, favorites) };
    if (!playlist && !best && spotify) return { done: false, reply: `I couldn't find ${cleanPlaceName(action.name)} on Spotify or in your Sonos Favorites.${favoritesOffer(favorites)}` };
    // Spotify found it but can't reach the room: why, and what fixes it (never "add it to Sonos Favorites").
    if (spotify) return { done: false, reply: roomUnreachableReply(roomNames, spotifyWakeFailed(householdId)) };
    return { done: false, reply: favoriteMissingReply(action.name, roomNames, favorites) };
  } catch (error) {
    if (error instanceof SpotifyError) return { done: false, reply: voiceMusicProblem(error.problem) };
    return { done: false, reply: sonosReply(error, rooms) };
  }
}
