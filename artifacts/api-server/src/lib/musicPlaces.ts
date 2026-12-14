// One "where" for music, by voice and by touch: a spoken or tapped place name
// becomes a target, either Sonos rooms (one, several or every room) or one
// Spotify Connect speaker (an Echo, a phone, a computer…).
//
// Names are the household's own (whatever the Sonos and Spotify apps call
// them), matched loosely: case, "the", plurals and small typos ("sports
// court" for "Sport Court"). When a name fits both a Sonos room and a Spotify
// speaker, the Sonos room wins: Sonos rooms also show up in Spotify's list
// under the same name, and grouping only works through Sonos.

import { pickSoundAlike, soundKey, soundsNamedIn } from "./soundAlike";

export interface PlaceRoom { id: string; name: string }
export interface PlaceSpeaker { id: string; name: string; type?: string }

export type PlaceTarget =
  | { kind: "rooms"; rooms: PlaceRoom[]; everywhere: boolean }
  | { kind: "speaker"; speaker: PlaceSpeaker };

export type PlaceMatch =
  | { kind: "match"; target: PlaceTarget }
  /** Nothing by that name right now. */
  | { kind: "none" }
  /** More than one Spotify speaker fits; ask which. */
  | { kind: "ambiguous"; options: string[] }
  /** Sonos rooms and a Spotify speaker together can't play as one. */
  | { kind: "mixed" };

const NUMBER_WORDS: Record<string, string> = {
  one: "1", two: "2", three: "3", four: "4", five: "5", six: "6", seven: "7", eight: "8", nine: "9", ten: "10",
  first: "1", second: "2", third: "3",
};
/** Words that never tell places apart. */
const FILLER = new Set(["the", "a", "my", "our", "in", "on", "at", "to", "speaker", "speakers", "sonos", "spotify"]);
const EVERYWHERE = /^(?:everywhere|every room|every speaker|all (?:the )?(?:rooms|speakers)|(?:the )?whole house|all over the house|all over|the house|whole house)$/;

function words(text: string): string {
  return text.toLowerCase().replace(/[’`]/g, "'").replace(/[^a-z0-9' ]+/g, " ").replace(/\s+/g, " ").trim();
}

function stem(word: string): string {
  const plain = word.replace(/'s$|s'$/, "").replace(/'/g, "");
  const number = NUMBER_WORDS[plain];
  if (number) return number;
  return plain.length > 3 && plain.endsWith("s") && !plain.endsWith("ss") ? plain.slice(0, -1) : plain;
}

/** The words that name a place, stemmed: "the Sports Court speakers" → ["sport", "court"]. */
export function placeTokens(name: string): string[] {
  const all = words(name).split(" ").filter(Boolean);
  const kept = all.filter(word => !FILLER.has(word));
  // "Room" on its own still names something; "Living Room" is "living" + "room".
  return (kept.length ? kept : all).map(stem).filter(Boolean);
}

function editDistance(a: string, b: string, limit: number): number {
  if (Math.abs(a.length - b.length) > limit) return limit + 1;
  let previous = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const current = [i];
    let best = i;
    for (let j = 1; j <= b.length; j++) {
      current[j] = Math.min(previous[j] + 1, current[j - 1] + 1, previous[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      best = Math.min(best, current[j]);
    }
    if (best > limit) return limit + 1;
    previous = current;
  }
  return previous[b.length];
}

/** Same word, allowing a small typo in longer words ("kitchin", "basment"). Numbers must be exact. */
function sameWord(said: string, name: string): boolean {
  if (said === name) return true;
  if (/\d/.test(said) || /\d/.test(name)) return false;
  // "phone" for "iPhone", "pad" no (too short).
  if (said.length >= 5 && name.length - said.length <= 2 && name.endsWith(said)) return true;
  const shorter = Math.min(said.length, name.length);
  const allowed = shorter >= 8 ? 2 : shorter >= 5 ? 1 : 0;
  return allowed > 0 && said[0] === name[0] && editDistance(said, name, allowed) <= allowed;
}

/**
 * How well what was said names a place: "exact" when it covers the whole name,
 * "partial" when it's some of the name's words ("upstairs" for "Upstairs
 * Bath"), null when it isn't that place.
 */
export function placeFit(said: string, name: string): "exact" | "partial" | null {
  const spoken = placeTokens(said);
  const named = placeTokens(name);
  if (spoken.length === 0 || named.length === 0) return null;
  // "livingroom" said for "Living Room", or the other way round.
  if (sameWord(spoken.join(""), named.join(""))) return "exact";
  const unused = [...named];
  for (const word of spoken) {
    const at = unused.findIndex(candidate => sameWord(word, candidate));
    if (at < 0) return null;
    unused.splice(at, 1);
  }
  if (unused.length === 0) return "exact";
  // Only "room" left over ("the kids" for "Kids Room") still counts as the whole name.
  return unused.every(word => word === "room") ? "exact" : "partial";
}

/** Splits "the kitchen, the patio and the basement" into its places. */
export function placeParts(spoken: string): string[] {
  return words(spoken.replace(/[,&+]/g, " and "))
    .replace(/(?: and)+ /g, " and ")
    .replace(/ (?:too|as well|also|instead|only|please)$/, "")
    .split(/ and | & |, | plus /)
    .map(part => part.replace(/^(?:and |in |on |the )+/, "").trim())
    .filter(Boolean);
}

/** True when the phrase means every room. */
export function meansEverywhere(spoken: string): boolean {
  return EVERYWHERE.test(words(spoken).replace(/^(?:in |on |through |around )/, ""));
}

/**
 * Finds the place a spoken or typed name means. Rooms are the Sonos rooms
 * (empty without Sonos), speakers what Spotify lists right now.
 */
export function matchPlaces(spoken: string, rooms: PlaceRoom[], speakers: PlaceSpeaker[]): PlaceMatch {
  if (meansEverywhere(spoken)) {
    return rooms.length ? { kind: "match", target: { kind: "rooms", rooms: [...rooms], everywhere: true } } : { kind: "none" };
  }
  const parts = placeParts(spoken);
  if (parts.length === 0) return { kind: "none" };
  const foundRooms: PlaceRoom[] = [];
  let speaker: PlaceSpeaker | null = null;
  for (const part of parts) {
    const fits = <T extends { name: string }>(items: T[], fit: "exact" | "partial") => items.filter(item => placeFit(part, item.name) === fit);
    // Spelled exactly beats a typo match: "porch" is the Porch, not also the Perch.
    const spelled = <T extends { name: string }>(items: T[]) => {
      const key = placeTokens(part).join(" ");
      const same = items.filter(item => placeTokens(item.name).join(" ") === key);
      if (same.length) return same;
      const near = fits(items, "exact");
      // Two near misses ("spor cord" for "Sport Cord" and "Sport Card"): the one it sounds most like, if clearly.
      if (near.length < 2) return near;
      const best = pickSoundAlike(part, near, item => item.name, { minScore: 0 });
      return best.kind === "match" ? [best.item] : best.kind === "ambiguous" ? best.options : near;
    };
    const exactRooms = spelled(rooms);
    const exactSpeakers = spelled(speakers);
    if (exactRooms.length > 1 && !exactRooms.every(room => words(room.name) === words(exactRooms[0].name))) {
      return { kind: "ambiguous", options: exactRooms.map(room => room.name) };
    }
    const partialRooms = exactRooms.length || exactSpeakers.length ? [] : fits(rooms, "partial");
    const partialSpeakers = exactRooms.length || exactSpeakers.length || partialRooms.length ? [] : fits(speakers, "partial");
    // Rooms first: "upstairs" plays in every room with that word in its name.
    const roomsHere = exactRooms.length ? exactRooms : exactSpeakers.length ? [] : partialRooms;
    if (roomsHere.length) {
      for (const room of roomsHere) if (!foundRooms.some(found => found.id === room.id)) foundRooms.push(room);
      continue;
    }
    const speakersHere = exactSpeakers.length ? exactSpeakers : partialSpeakers;
    if (speakersHere.length === 0) {
      // Nothing by spelling: what it sounds like ("Sporkord" for "Sport Court"). Sonos rooms first on a tie.
      const roomNames = new Set(rooms.map(room => words(room.name)));
      const candidates: Array<{ room?: PlaceRoom; speaker?: PlaceSpeaker; name: string }> = [
        ...rooms.map(room => ({ room, name: room.name })),
        ...speakers.filter(item => !roomNames.has(words(item.name.replace(/\s*\+\s*\d+\s*$/, "")))).map(item => ({ speaker: item, name: item.name })),
      ];
      let heard = pickSoundAlike(part, candidates, candidate => candidate.name);
      // Still nothing: a looser listen to the Sonos rooms only (a short list the family named), when the
      // first sound agrees and one room is clearly ahead: "scorecard" for "Sport Court".
      // Not when a word said is already a real word of some place ("kitchen echo" is an Echo Spotify can't see).
      const known = new Set(candidates.flatMap(candidate => words(candidate.name).split(" ")));
      if (heard.kind === "none" && !words(part).split(" ").some(word => word.length >= 3 && known.has(word))) {
        const first = soundKey(part)[0];
        const rough = candidates.filter(candidate => candidate.room && soundKey(candidate.name)[0] === first);
        const loose = pickSoundAlike(part, rough, candidate => candidate.name, { minScore: LOOSE_ROOM_SCORE, margin: 0.1 });
        if (loose.kind === "match") heard = loose;
      }
      if (heard.kind === "none") return { kind: "none" };
      if (heard.kind === "ambiguous") return { kind: "ambiguous", options: heard.options.map(candidate => candidate.name) };
      if (heard.item.room) {
        if (!foundRooms.some(found => found.id === heard.item.room!.id)) foundRooms.push(heard.item.room);
        continue;
      }
      if (speaker && speaker.id !== heard.item.speaker!.id) return { kind: "mixed" };
      speaker = heard.item.speaker!;
      continue;
    }
    if (speakersHere.length > 1) return { kind: "ambiguous", options: speakersHere.map(item => item.name) };
    if (speaker && speaker.id !== speakersHere[0].id) return { kind: "mixed" };
    speaker = speakersHere[0];
  }
  if (speaker && foundRooms.length) return { kind: "mixed" };
  if (speaker) return { kind: "match", target: { kind: "speaker", speaker } };
  return { kind: "match", target: { kind: "rooms", rooms: foundRooms, everywhere: false } };
}

/**
 * True when what was said has a word of the place's name in it, allowing the
 * same small typos as matching. The AI step picks places in its own words, so
 * a place it chose must also be one the person named.
 */
export function placeNamedIn(name: string, said: string): boolean {
  if (meansEverywhere(name)) return /\b(everywhere|every room|whole house|all (?:the )?(?:rooms|speakers)|all over)\b/.test(words(said));
  const spoken = words(said).split(" ").map(stem);
  return placeTokens(name).some(word => word.length >= 3 && !/^(room|the|and|our|my)$/.test(word)
    && spoken.some(token => sameWord(token, word)))
    // Or something that sounds like it: "the Sporkord" names the Sport Court.
    || soundsNamedIn(name, said, LOOSE_ROOM_SCORE);
}

/** How alike a misheard room must sound, on the second, looser listen (see matchPlaces). */
export const LOOSE_ROOM_SCORE = 0.62;

/**
 * The Spotify Connect speaker that is this Sonos room: Sonos rooms show up in
 * Spotify under the room's name (a group as "Kitchen + 1"). A Sonos speaker is
 * preferred over a phone that happens to share the name.
 */
export function spotifySpeakerForRoom<T extends PlaceSpeaker>(roomName: string, speakers: T[]): T | null {
  const wanted = words(roomName);
  if (!wanted) return null;
  const named = speakers.filter(speaker => {
    // "Kitchen + 1" is the Kitchen leading a group.
    return words(speaker.name.replace(/\s*\+\s*\d+\s*$/, "")) === wanted;
  });
  return named.find(speaker => (speaker.type ?? "").toLowerCase() === "speaker") ?? named[0] ?? null;
}

const SPOKEN_PLACES_MAX = 6;

/** A place name, safe to read aloud or show: Sonos and Spotify names are typed by anyone in the house. */
export function cleanPlaceName(name: string): string {
  return name.replace(/[\u0000-\u001f\u007f<>]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 40) || "that speaker";
}

/** "the Kitchen", "the Kitchen and the Patio", "Adam's iPhone". */
export function spokenPlace(names: string[]): string {
  const clipped = names.slice(0, SPOKEN_PLACES_MAX).map(cleanPlaceName);
  const said = clipped.map(name => (/^(the |my |our )/i.test(name) || /'s\b/i.test(name) ? name : `the ${name}`));
  if (names.length > SPOKEN_PLACES_MAX) said.push(`${names.length - SPOKEN_PLACES_MAX} more`);
  return said.length <= 1 ? said.join("") : `${said.slice(0, -1).join(", ")} and ${said[said.length - 1]}`;
}

/** What to say when nothing by that name can be seen. */
export function placeNotFoundReply(spoken: string, known: string[], hasOtherSpeakers = known.length > 0): string {
  const said = cleanPlaceName(spoken);
  const shown = known.slice(0, SPOKEN_PLACES_MAX).map(cleanPlaceName);
  if (known.length > SPOKEN_PLACES_MAX) shown.push(`${known.length - SPOKEN_PLACES_MAX} other places`);
  const list = shown.length ? ` I can play in ${shown.length === 1 ? shown[0] : `${shown.slice(0, -1).join(", ")} or ${shown[shown.length - 1]}`}. Which one?` : "";
  const echo = /\b(echo|alexa|dot)\b/i.test(spoken);
  const named = /^(the |my |our )/i.test(said) ? said : `the ${said}`;
  // A room heard wrong is the likely case: say so and ask back, rather than sounding like something's down.
  return `${echo || hasOtherSpeakers || !shown.length ? `I can't see ${named} right now.` : `I didn't catch a place called ${named}.`}${hasOtherSpeakers || /\b(echo|alexa|dot)\b/i.test(spoken) ? ` If it's an Echo, say "Alexa, play Spotify" on it once, then try again.` : ""}${list}`;
}

/** What to say when Spotify can't see the Sonos room it should play on. */
export function roomNotInSpotifyReply(roomNames: string[]): string {
  return `Spotify can't see ${spokenPlace(roomNames.slice(0, 1))} right now. Play something there once from the Spotify or Sonos app, then try again.`;
}

/** A place the wall screen remembers (the Music tab's last choice): "everywhere", "room:<Sonos id>" or "speaker:<Spotify id>". Anything else is ignored. */
export function cleanLastPlace(value: unknown): string | null {
  return typeof value === "string" && value.length <= 120 && /^(?:everywhere|room:[\w:.\-]+|group:[\w:.\-]+(?:,[\w:.\-]+){0,19}|speaker:[\w]+)$/.test(value) ? value : null;
}

/**
 * Where "play X" goes when nobody named a place and Spotify has nothing
 * playing: a Sonos room that's playing, else the last place this screen
 * played to, else the household's default (Settings → Voice). null = ask.
 */
export function pickFallbackPlace(input: {
  rooms: PlaceRoom[];
  groups: Array<{ roomIds: string[]; playback: string }>;
  speakers: PlaceSpeaker[];
  lastPlace: string | null;
  defaultPlace: string | null;
}): { kind: "rooms"; rooms: PlaceRoom[] } | { kind: "speaker"; name: string } | null {
  const { rooms, groups, speakers, lastPlace, defaultPlace } = input;
  const playing = groups.find(group => group.playback === "playing");
  if (playing) {
    const found = rooms.filter(room => playing.roomIds.includes(room.id));
    if (found.length) return { kind: "rooms", rooms: found };
  }
  if (lastPlace === "everywhere" && rooms.length) return { kind: "rooms", rooms: [...rooms] };
  if (lastPlace?.startsWith("room:")) {
    const room = rooms.find(item => item.id === lastPlace.slice(5));
    if (room) return { kind: "rooms", rooms: [room] };
  }
  if (lastPlace?.startsWith("group:")) {
    // Rooms played together from the Music tab: those that still exist.
    const ids = lastPlace.slice(6).split(",");
    const found = rooms.filter(room => ids.includes(room.id));
    if (found.length) return { kind: "rooms", rooms: found };
  }
  if (lastPlace?.startsWith("speaker:")) {
    const speaker = speakers.find(item => item.id === lastPlace.slice(8));
    if (speaker) return { kind: "speaker", name: speaker.name };
  }
  if (defaultPlace) {
    const found = matchPlaces(defaultPlace, rooms, speakers);
    if (found.kind === "match") return found.target.kind === "rooms" ? { kind: "rooms", rooms: found.target.rooms } : { kind: "speaker", name: found.target.speaker.name };
  }
  return null;
}
