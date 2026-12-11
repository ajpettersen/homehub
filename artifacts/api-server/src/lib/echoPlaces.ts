// Echos as music places: which parts of "the sport court and the kitchen"
// mean an Echo (or an Alexa speaker group), and which are left for the Sonos
// rooms and Spotify speakers (lib/musicPlaces.ts). Names match loosely, by
// sound too ("the basement" → "Basement Echo").

import type { Echo } from "./alexaClient";
import { meansEverywhere, placeFit, placeNamedIn, placeParts, spotifySpeakerForRoom, type PlaceRoom, type PlaceSpeaker } from "./musicPlaces";
import { pickSoundAlike } from "./soundAlike";

/** Words that only say "an Echo": "the echo in the basement" is the basement. */
const ECHO_WORDS = /\b(?:echo|echoes|echos|alexa|dot|show|speaker|speakers|in|on|the|amazon)\b/g;

export function echoKey(name: string): string {
  return name.toLowerCase().replace(/[’']s\b/g, "s").replace(/[^a-z0-9 ]+/g, " ").replace(ECHO_WORDS, " ").replace(/\s+/g, " ").trim();
}

function saysEcho(part: string): boolean {
  return /\b(?:echo|echoes|echos|alexa|dot)\b/i.test(part);
}

export interface EchoSplit {
  /** The Echos (or one Alexa group) named. */
  echos: Echo[];
  /** What's left for Sonos rooms and Spotify speakers, or null. */
  rest: string | null;
  /** Did they ask for "everywhere"? Then rest is "everywhere" too. */
  everywhere: boolean;
}

/** The one Echo a part of the place means, or null. */
function echoFor(part: string, echos: Echo[]): Echo | null {
  const key = echoKey(part);
  if (!key && !saysEcho(part)) return null;
  // "the echo" with one Echo (not counting groups) is that Echo.
  const singles = echos.filter(echo => !echo.group);
  if (!key) return singles.length === 1 ? singles[0] : null;
  const same = echos.filter(echo => echoKey(echo.name) === key);
  if (same.length) return same[0];
  const containing = echos.filter(echo => ` ${echoKey(echo.name)} `.includes(` ${key} `));
  if (containing.length === 1) return containing[0];
  if (containing.length > 1) return null;
  const sounds = pickSoundAlike(key, echos, echo => echoKey(echo.name) || echo.name, { partOfName: true });
  return sounds.kind === "match" ? sounds.item : null;
}

/**
 * Splits a spoken place into Echos and the rest. A Sonos room spelled the
 * same wins over an Echo ("kitchen" with a Sonos Kitchen), unless they said
 * "echo" or "alexa". An Echo Spotify itself lists stays with Spotify (its
 * exact songs and explicit filter), unless Spotify doesn't list it. `heard` is
 * what the person said: the AI step can't name an Echo nobody named.
 */
export function splitEchoPlaces(spoken: string, heard: string, echos: Echo[], rooms: PlaceRoom[], speakers: PlaceSpeaker[]): EchoSplit {
  if (echos.length === 0) return { echos: [], rest: spoken, everywhere: false };
  if (meansEverywhere(spoken)) {
    // Only when the person said it: the AI step can't send music to every Echo on its own.
    if (!placeNamedIn("everywhere", heard)) return { echos: [], rest: null, everywhere: false };
    const singles = echos.filter(echo => !echo.group && !spotifySpeakerForRoom(echo.name, speakers));
    return { echos: singles, rest: rooms.length || speakers.length ? spoken : null, everywhere: true };
  }
  const found: Echo[] = [];
  const rest: string[] = [];
  for (const part of placeParts(spoken)) {
    const roomFit = rooms.some(room => placeFit(part, room.name) === "exact") || speakers.some(speaker => placeFit(part, speaker.name) === "exact");
    const echo = roomFit && !saysEcho(part) ? null : echoFor(part, echos);
    const named = echo && (placeNamedIn(echoKey(echo.name) || echo.name, heard) || placeNamedIn(part, heard) || (!echoKey(part) && saysEcho(heard)));
    if (echo && named && !spotifySpeakerForRoom(echo.name, speakers)) {
      if (!found.some(item => item.serial === echo.serial)) found.push(echo);
    } else if (echo && named) {
      rest.push(spotifySpeakerForRoom(echo.name, speakers)!.name);
    } else {
      rest.push(part);
    }
  }
  return { echos: found, rest: rest.length ? rest.join(" and ") : null, everywhere: false };
}

/** An Alexa speaker group with exactly these Echos, so they play in sync. */
export function groupFor(chosen: Echo[], all: Echo[]): Echo | null {
  if (chosen.length < 2 || chosen.some(echo => echo.group)) return null;
  const want = new Set(chosen.map(echo => echo.serial));
  return all.find(echo => echo.group && echo.members.length === want.size && echo.members.every(serial => want.has(serial))) ?? null;
}
