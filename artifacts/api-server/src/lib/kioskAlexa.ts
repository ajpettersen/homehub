// Music on the household's Echos through Alexa (lib/alexaClient.ts): the list
// of Echos for the wall screen, and the few things it may do with them —
// play something from Spotify, pause, resume, skip, volume. Nothing else the
// Alexa session could do is reachable from here.

import { AlexaError, alexaProblemMessage, alexaSession, type AlexaProblem, type AlexaStore, type Echo } from "./alexaClient";
import { groupFor } from "./echoPlaces";
import { spokenPlace } from "./musicPlaces";
import type { MusicSearchResult } from "./musicSearch";
import { noteVoiceNames } from "./voiceVocabulary";

const STATE_FRESH_MS = 30_000;
const stateCache = new Map<number, { at: number; echos: Echo[] }>();
const lastGood = new Map<number, Echo[]>();

export interface EchoState {
  echos: Echo[];
  error: AlexaProblem | null;
}

export function forgetAlexaCache(householdId: number): void {
  stateCache.delete(householdId);
  lastGood.delete(householdId);
}

/** The household's Echos and Alexa speaker groups (cached 30 s; the last good list while Amazon hiccups). */
export async function getEchoState(householdId: number, store: AlexaStore): Promise<EchoState> {
  const cached = stateCache.get(householdId);
  if (cached && Date.now() - cached.at < STATE_FRESH_MS) return { echos: cached.echos, error: null };
  try {
    const echos = await alexaSession(householdId, store).echos();
    stateCache.set(householdId, { at: Date.now(), echos });
    noteVoiceNames(householdId, "echos", echos.map(echo => echo.name));
    lastGood.set(householdId, echos);
    return { echos, error: null };
  } catch (error) {
    const problem = error instanceof AlexaError ? error.problem : "unavailable";
    if (problem === "not_connected" || problem === "reconnect") return { echos: [], error: problem };
    return { echos: lastGood.get(householdId) ?? [], error: problem };
  }
}

const COMMANDS_PER_MINUTE = 30;
const commandTimes = new Map<number, number[]>();

/** Echo commands per household, so a busy screen can't hammer Amazon (and get the account flagged). */
function takeSlots(householdId: number, count: number): void {
  const now = Date.now();
  const recent = (commandTimes.get(householdId) ?? []).filter(at => now - at < 60_000);
  if (recent.length + count > COMMANDS_PER_MINUTE) throw new AlexaError("rate_limited", "Too many Echo commands");
  for (let i = 0; i < count; i++) recent.push(now);
  commandTimes.set(householdId, recent);
}

/**
 * Checks the screen's Echo ids against the household's list and takes a
 * command slot, before anything else (like a Spotify lookup) is done for it.
 */
export async function admitEchoRequest(householdId: number, serials: string[], store: AlexaStore): Promise<void> {
  const state = await getEchoState(householdId, store);
  if (state.error === "not_connected" || state.error === "reconnect") throw new AlexaError(state.error, alexaProblemMessage(state.error));
  known([...new Set(serials)], state.echos);
  takeSlots(householdId, 1);
}

/** Only Echos from the household's own list, by serial. */
function known(serials: string[], echos: Echo[]): Echo[] {
  const found = serials.map(serial => echos.find(echo => echo.serial === serial));
  if (found.length === 0 || found.some(echo => !echo)) throw new AlexaError("unknown_echo", "Not one of the household's Echos");
  return found as Echo[];
}

/** Several Echos play as their Alexa group when one matches exactly; otherwise each on its own. */
export function targetsFor(chosen: Echo[], all: Echo[]): { targets: Echo[]; inSync: boolean } {
  const group = groupFor(chosen, all);
  if (group) return { targets: [group], inSync: true };
  return { targets: chosen, inSync: chosen.length <= 1 };
}

/** What to ask Alexa for, from a Spotify search result: its words for the same music. */
export function phraseFor(result: Pick<MusicSearchResult, "type" | "name" | "subtitle">): string {
  const artist = result.subtitle.split(", ")[0];
  switch (result.type) {
    case "track": return artist ? `${result.name} by ${artist}` : result.name;
    case "album": return artist ? `the album ${result.name} by ${artist}` : `the album ${result.name}`;
    case "artist": return `songs by ${result.name}`;
    case "playlist": return `the playlist ${result.name}`;
  }
}

export type EchoCommand =
  | { kind: "play_phrase"; phrase: string }
  | { kind: "play" | "pause" | "next" }
  | { kind: "volume"; change: "set" | "up" | "down"; percent: number };

/**
 * Runs one music command on these Echos (serials from the household's list).
 * Resolves to the names it played on and whether they're in sync.
 */
export async function runEchoCommand(householdId: number, serials: string[], command: EchoCommand, store: AlexaStore): Promise<{ names: string[]; inSync: boolean }> {
  const state = await getEchoState(householdId, store);
  if (state.error === "not_connected" || state.error === "reconnect") throw new AlexaError(state.error, alexaProblemMessage(state.error));
  const chosen = known([...new Set(serials)].slice(0, 10), state.echos);
  const { targets, inSync } = targetsFor(chosen, state.echos);
  // Volume goes to each Echo itself (a group's volume isn't one number).
  const each = command.kind === "volume"
    ? [...new Map(targets.flatMap(t => (t.group ? state.echos.filter(e => t.members.includes(e.serial)) : [t])).map(e => [e.serial, e] as const)).values()]
    : targets;
  takeSlots(householdId, each.length * (command.kind === "volume" && command.change !== "set" ? 2 : 1));
  const session = alexaSession(householdId, store);
  for (const echo of each) {
    switch (command.kind) {
      case "play_phrase":
        await session.playOnSpotify(echo, command.phrase);
        break;
      case "play":
        await session.command(echo, { type: "PlayCommand" });
        break;
      case "pause":
        await session.command(echo, { type: "PauseCommand" });
        break;
      case "next":
        await session.command(echo, { type: "NextCommand" });
        break;
      case "volume": {
        let level = command.percent;
        if (command.change !== "set") {
          const now = await session.volume(echo);
          if (now === null) throw new AlexaError("unavailable", "The Echo didn't say its volume");
          level = now + (command.change === "up" ? command.percent : -command.percent);
        }
        await session.command(echo, { type: "VolumeLevelCommand", volumeLevel: level });
        break;
      }
    }
  }
  return { names: chosen.map(echo => echo.name), inSync };
}

/** "on the Kitchen Echo and the Basement Echo" */
export function onEchos(names: string[]): string {
  return spokenPlace(names);
}
