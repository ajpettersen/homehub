// Voice music on Echos: "play Hailey's playlist in the kitchen", "pause the
// basement", "volume 4 on the kitchen echo". The music is found on Spotify
// first, as anywhere else (the household's playlists, then search, with the
// explicit setting checked), and then Alexa is asked to play that on Spotify.

import { AlexaError, alexaProblemMessage, type AlexaStore, type Echo } from "./alexaClient";
import { onEchos, phraseFor, runEchoCommand } from "./kioskAlexa";
import { getMusicState, precheckMusicCommand } from "./kioskMusic";
import { cleanPlaceName } from "./musicPlaces";
import { pickBestResult, searchMusic } from "./musicSearch";
import { SpotifyError } from "./spotifyClient";
import { pickMusic, type VoiceAction } from "./voiceCommands";
import { voiceMusicProblem, type MusicLinks } from "./voicePlaces";

type MusicAction = Exclude<Extract<VoiceAction, { type: `music.${string}` }>, { type: "music.status" }>;
type Outcome = { done: boolean; reply: string };

const NOT_IN_SYNC = " They play separately, so they won't be perfectly in sync.";

function echoReply(error: unknown): string {
  if (error instanceof AlexaError) return alexaProblemMessage(error.problem);
  if (error instanceof SpotifyError) return "Spotify couldn't check that music. Try again in a moment.";
  return alexaProblemMessage("unavailable");
}

export async function runMusicOnEchos(action: MusicAction, echos: Echo[], links: MusicLinks, alexa: AlexaStore): Promise<Outcome> {
  const { householdId, spotify } = links;
  const serials = echos.map(echo => echo.serial);
  try {
    if (action.type === "music.control") {
      if (action.command === "previous") return { done: false, reply: "I can't go back a song on an Echo. Ask it directly, or skip ahead." };
      const kind = action.command === "next" ? "next" : action.command;
      const done = await runEchoCommand(householdId, serials, { kind }, alexa);
      const verb = kind === "pause" ? "Paused" : kind === "next" ? "Skipping" : "Playing";
      return { done: true, reply: `${verb} on ${onEchos(done.names)}.` };
    }
    if (action.type === "music.volume") {
      const percent = action.percent ?? 10;
      const done = await runEchoCommand(householdId, serials, { kind: "volume", change: action.change, percent }, alexa);
      return { done: true, reply: action.change === "set" ? `Volume ${percent} on ${onEchos(done.names)}.` : `Turned ${action.change} on ${onEchos(done.names)}.` };
    }

    // "Play X": find it on Spotify, so the explicit setting can be checked, then ask Alexa for the same.
    if (!spotify) return { done: false, reply: "Spotify isn't set up for this screen yet." };
    const allowExplicit = await links.allowExplicit();
    const state = await getMusicState(householdId, spotify.config, spotify.store);
    if (state.error) return { done: false, reply: "Spotify couldn't check that music. Try again in a moment." };
    const pick = pickMusic(action, state.playlists);
    if (pick.kind === "reply") return { done: false, reply: pick.reply };
    let phrase: string;
    let said: string;
    if (pick.kind === "playlist") {
      await precheckMusicCommand(householdId, { kind: "play", playlistId: pick.id, deviceId: null }, spotify.config, spotify.store, allowExplicit);
      phrase = `the playlist ${pick.name}`;
      said = pick.name;
    } else {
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
      await precheckMusicCommand(householdId, { kind: "play_item", item: { type: best.type, id: best.id }, deviceId: null }, spotify.config, spotify.store, allowExplicit);
      phrase = phraseFor(best);
      said = phrase.replace(/^the /, "");
    }
    const done = await runEchoCommand(householdId, serials, { kind: "play_phrase", phrase }, alexa);
    return { done: true, reply: `Playing ${cleanPlaceName(said)} on ${onEchos(done.names)}.${done.inSync ? "" : NOT_IN_SYNC}` };
  } catch (error) {
    if (error instanceof SpotifyError && error.problem !== "unavailable") {
      // The explicit check or the command limit refused it: say so in Spotify's words.
      return { done: false, reply: voiceMusicProblem(error.problem) };
    }
    return { done: false, reply: echoReply(error) };
  }
}
