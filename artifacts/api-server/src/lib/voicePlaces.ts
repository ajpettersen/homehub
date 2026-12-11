// "Play X in the sport court": voice music that names a place. The place is
// found once (lib/musicPlaces.ts) among the Sonos rooms and the Spotify
// speakers; a Sonos room gets Spotify on it first, then plays. Everything
// goes through the same checked commands the screen uses (lib/kioskMusic.ts
// and lib/kioskSonos.ts), with their command limits, so voice can't do
// anything a tap can't.

import { SonosError, type SonosAppConfig, type SonosTokenStore } from "./sonosClient";
import { SpotifyError, problemMessage } from "./spotifyClient";
import { readyRoomsForSpotify, runSonosCommand, type SonosGroupState, type SpotifyLink } from "./kioskSonos";
import { getMusicState, precheckMusicCommand, runMusicCommand } from "./kioskMusic";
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

export type VoiceMusicAction = Extract<VoiceAction, { type: `music.${string}` }>;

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
export function placeForVoice(spoken: string | null, heard: string, rooms: PlaceRoom[], speakers: PlaceSpeaker[]): VoicePlace {
  if (!spoken || !spoken.trim()) return { kind: "default" };
  const found = matchPlaces(spoken, rooms, speakers);
  if (found.kind === "none") {
    // The AI's own words for a place nobody named: ignore them.
    if (!placeNamedIn(spoken, heard)) return { kind: "default" };
    // Echos only come up when Spotify lists speakers besides the Sonos rooms.
    const others = placeNames(rooms, speakers).length > rooms.length;
    return { kind: "reply", reply: placeNotFoundReply(spoken, placeNames(rooms, speakers), others) };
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

  if (action.type === "music.playlist" || (action.type === "music.control" && action.command === "play")) {
    if (!spotify) return { done: false, reply: "Spotify isn't set up for this screen yet." };
    try {
      // Find the music before touching the speakers, so a search that finds nothing leaves them alone.
      let play: { kind: "playlist"; id: string | null; name: string } | { kind: "item"; best: NonNullable<ReturnType<typeof pickBestResult>> };
      const allowExplicit = await links.allowExplicit();
      if (action.type === "music.playlist") {
        const state = await getMusicState(householdId, spotify.config, spotify.store);
        if (state.error) return { done: false, reply: voiceMusicProblem(state.error.problem) };
        const pick = pickMusic(action, state.playlists);
        if (pick.kind === "reply") return { done: false, reply: pick.reply };
        if (pick.kind === "playlist") play = { kind: "playlist", id: pick.id, name: pick.name };
        else {
          const results = await searchMusic(householdId, pick.query, allowExplicit, spotify.config, spotify.store);
          const best = pickBestResult(pick.query, results, pick.prefer);
          if (!best) {
            return {
              done: false,
              reply: results.hiddenExplicit > 0
                ? `What I found for ${pick.query} is marked explicit, and explicit music is off.`
                : `I couldn't find ${pick.query} on Spotify.`,
            };
          }
          play = { kind: "item", best };
        }
      } else {
        play = { kind: "playlist", id: null, name: "" };
      }

      // The play could still be refused (command limit, explicit setting): find out before regrouping.
      await precheckMusicCommand(householdId, play.kind === "item"
        ? { kind: "play_item", item: { type: play.best.type, id: play.best.id }, deviceId: null }
        : { kind: "play", playlistId: play.id, deviceId: null }, spotify.config, spotify.store, allowExplicit);
      let ready;
      try {
        ready = await readyRoomsForSpotify(householdId, rooms.map(room => room.id), sonos.config, sonos.store, spotify);
      } catch (error) {
        // "Play music in the kitchen" with Spotify not seeing it: carry on with what the room had.
        if (play.kind === "playlist" && !play.id && error instanceof SonosError && error.problem === "spotify_not_found") {
          try {
            await runSonosCommand(householdId, { kind: "play", roomId: rooms[0].id }, sonos.config, sonos.store, spotify);
            return { done: true, reply: `Playing${where}.` };
          } catch {
            return { done: false, reply: sonosReply(error, rooms) };
          }
        }
        return { done: false, reply: sonosReply(error, rooms) };
      }
      const said = ` in ${spokenPlace(ready.roomNames)}`;
      if (play.kind === "item") {
        await runMusicCommand(householdId, { kind: "play_item", item: { type: play.best.type, id: play.best.id }, deviceId: ready.deviceId }, spotify.config, spotify.store, allowExplicit);
        return { done: true, reply: searchPlayReply(play.best, allowExplicit, said) };
      }
      await runMusicCommand(householdId, { kind: "play", playlistId: play.id, deviceId: ready.deviceId }, spotify.config, spotify.store, allowExplicit);
      return { done: true, reply: play.id ? `Playing ${play.name}${said}.` : `Playing${said}.` };
    } catch (error) {
      if (error instanceof SpotifyError) return { done: false, reply: voiceMusicProblem(error.problem) };
      return { done: false, reply: sonosReply(error, rooms) };
    }
  }

  try {
    const targets = oneRoomPerGroup(rooms, groups);
    if (action.type === "music.control") {
      const kind = action.command === "next" ? "next" : "pause";
      for (const room of targets) await runSonosCommand(householdId, { kind, roomId: room.id }, sonos.config, sonos.store, spotify);
      return { done: true, reply: kind === "pause" ? `Paused${where}.` : `Skipping${where}.` };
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
