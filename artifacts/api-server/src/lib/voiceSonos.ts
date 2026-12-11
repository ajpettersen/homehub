// Voice for the Sonos rooms: "play it everywhere", "add the kitchen", "play
// this in the basement", "turn the kitchen down", "stop the music upstairs".
// Room names are the household's own (whatever the Sonos app calls them), so
// a phrase only becomes a rooms action when it names rooms that exist; anything
// else falls through to the ordinary music and command patterns.
//
// Each action becomes ordinary kiosk Sonos commands (lib/kioskSonos.ts), the
// same ones the screen sends, so voice can't do anything a tap can't.

import { SonosError, sonosProblemMessage, type SonosAppConfig, type SonosRoom, type SonosTokenStore } from "./sonosClient";
import { runSonosCommand, type SonosCommand, type SpotifyLink } from "./kioskSonos";
import { matchPlaces, meansEverywhere } from "./musicPlaces";

export const ROOM_VOLUME_STEP = 10;

export type RoomVoiceAction =
  | { type: "rooms.everywhere" }
  | { type: "rooms.add"; rooms: string[] }
  | { type: "rooms.move"; rooms: string[] }
  | { type: "rooms.stop"; rooms: string[] }
  | { type: "rooms.volume"; rooms: string[]; change: "up" | "down"; percent: number };

function words(text: string): string {
  return text.toLowerCase().replace(/[^a-z0-9' ]+/g, " ").replace(/\s+/g, " ").trim();
}

/** Words that are never a room, so "turn the music down" stays a plain music command. */
const NOT_A_ROOM = /^(music|it|this|that|the music|volume|the volume|sound|spotify|song|songs|timer|timers|alarm|alarms|everything|all|now|playback|tv|lights?)$/;

/**
 * The rooms a spoken phrase names: "the kitchen", "kitchen and basement",
 * "upstairs" (every room whose name has that word, e.g. "Upstairs Bath" and
 * "Upstairs Hall"). Empty when it names nothing that exists.
 */
export function resolveRooms(spoken: string, roomNames: string[]): string[] {
  const phrase = words(spoken).replace(/^(?:the |in the |in |on the |on )/, "").replace(/ (?:speakers?|too|as well|also)$/, "").trim();
  if (!phrase || NOT_A_ROOM.test(phrase) || meansEverywhere(phrase)) return [];
  // Same loose matching as everywhere else (lib/musicPlaces.ts): plurals, "the", small typos.
  const found = matchPlaces(phrase, roomNames.map((name, index) => ({ id: String(index), name })), []);
  return found.kind === "match" && found.target.kind === "rooms" ? [...new Set(found.target.rooms.map(room => room.name))] : [];
}

const IT = String.raw`(?:it|this|that|the music|music|this song|the song|this music)`;

/** Matches a normalized transcript (see voiceCommands' normalizeTranscript) against the household's rooms. */
export function parseRoomPhrase(text: string, roomNames: string[]): RoomVoiceAction | null {
  if (roomNames.length === 0) return null;
  const t = words(text);

  if (new RegExp(String.raw`^(?:play |put |start |turn on )?(?:${IT} )?(?:everywhere|in every room|in all (?:the )?rooms|(?:through|in|on|around) the whole house|all over the house|on all (?:the )?speakers)$`).test(t)) {
    return { type: "rooms.everywhere" };
  }

  const rooms = (spoken: string | undefined) => (spoken ? resolveRooms(spoken, roomNames) : []);
  const action = <T extends RoomVoiceAction>(found: string[], make: (rooms: string[]) => T): T | null => (found.length ? make(found) : null);

  // "add the kitchen", "add the kitchen too", "play it in the kitchen too", "include the patio"
  let match = /^(?:add|include|join|group|also play in|also in) (?:in )?(.+?)(?: (?:to|into|with) (?:the )?(?:music|group|it))?$/.exec(t)
    ?? new RegExp(String.raw`^(?:play|put) ${IT} (?:in|on) (.+?) (?:too|as well|also)$`).exec(t);
  if (match) return action(rooms(match[1]), found => ({ type: "rooms.add", rooms: found }));

  // "just the sport court", "only the kitchen", "play it only in the patio", "the basement only": like the Sonos app's
  // "just this room", everything else stops playing along.
  match = /^(?:just|only) (?:play )?(?:it |this |that |the music |music )?(?:in |on )?(.+?)(?: now| please)?$/.exec(t)
    ?? new RegExp(String.raw`^(?:play|keep|put) ${IT} (?:just|only) (?:in|on) (.+?)(?: now)?$`).exec(t)
    ?? /^(?:play (?:it |music |the music )?)?(?:in |on )?(.+?) only$/.exec(t);
  if (match) {
    const found = rooms(match[1]);
    if (found.length) return { type: "rooms.move", rooms: found };
  }

  // "play this in the basement", "move the music to the patio", "take it to the kitchen instead"
  match = new RegExp(String.raw`^(?:play|put|move|take|send|switch|bring) ${IT} (?:in|on|to|into|over to|over in) (.+?)(?: instead| only| now)?$`).exec(t)
    ?? /^(?:move|switch) (?:the )?(?:music|it) (?:to )?(.+?)(?: instead| only)?$/.exec(t);
  if (match) return action(rooms(match[1]), found => ({ type: "rooms.move", rooms: found }));

  // "stop the music upstairs", "turn off the kitchen", "remove the basement", "take the patio out"
  match = /^(?:stop|pause|turn off|switch off|end|kill|silence) (?:the )?(?:music |playback |it |the music )?(?:in |on |at |for )?(.+)$/.exec(t)
    ?? /^(?:remove|drop|ungroup) (.+?)(?: from (?:the )?(?:music|group|it))?$/.exec(t)
    ?? /^take (.+?) out(?: of (?:the )?(?:music|group|it))?$/.exec(t)
    ?? /^(?:no more music|no music) (?:in )?(.+)$/.exec(t);
  if (match && !/^(?:music|it|everything|the music|playback|everywhere)$/.test(match[1])) {
    return action(rooms(match[1]), found => ({ type: "rooms.stop", rooms: found }));
  }

  // "turn the kitchen down", "turn up the basement", "make the patio louder", "the kitchen is too loud"
  const louder = String.raw`(?:louder|up)`;
  const quieter = String.raw`(?:quieter|softer|down|too loud)`;
  const volume = new RegExp(String.raw`^turn (?:the music |it )?(?:in )?(.+?) (up|down)(?: a (?:little|bit|lot))?$`).exec(t)
    ?? /^turn (up|down) (?:the )?(?:music |volume |sound )?(?:in |on )?(.+?)$/.exec(t)
    ?? new RegExp(String.raw`^(?:make )?(.+?) (?:is )?(${louder}|${quieter})$`).exec(t);
  if (volume) {
    const [spoken, direction] = /^(up|down)$/.test(volume[1]) && volume[2] && !/^(up|down)$/.test(volume[2]) ? [volume[2], volume[1]] : [volume[1], volume[2]];
    const change = /^(louder|up)$/.test(direction) ? "up" : "down";
    const found = /^(?:make )?(?:it|the music|music|the volume|volume|sound)$/.test(words(spoken)) ? [] : rooms(spoken);
    const lot = /\blot\b/.test(t);
    return action(found, list => ({ type: "rooms.volume", rooms: list, change, percent: lot ? ROOM_VOLUME_STEP * 2 : ROOM_VOLUME_STEP }));
  }
  return null;
}

/**
 * True when what was said has a whole word from the room's name ("upstairs"
 * for "Upstairs Bath"), so an AI-picked room is one the person named. Whole
 * words only: a room "Den" isn't named by "dentist".
 */
export function roomNamedIn(roomName: string, said: string): boolean {
  const spoken = ` ${words(said)} `;
  return words(roomName).split(" ").some(word => {
    if (word.length < 3 || /^(room|the|and|our|my)$/.test(word)) return false;
    const stem = word.replace(/s$/, "");
    return spoken.includes(` ${stem} `) || spoken.includes(` ${stem}s `);
  });
}

const SPOKEN_ROOMS_MAX = 6;

/**
 * Joins names for speech: "the Kitchen", "the Kitchen and the Basement".
 * Room names come from the Sonos app (anyone on the home Wi-Fi can rename a
 * room), so each is clipped and the list capped before it's read aloud.
 */
function spokenRooms(names: string[]): string {
  const clipped = names.slice(0, SPOKEN_ROOMS_MAX).map(name => name.replace(/[\u0000-\u001f\u007f<>]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 40));
  const said = clipped.map(name => (/^(the |my |our )/i.test(name) ? name : `the ${name}`));
  if (names.length > SPOKEN_ROOMS_MAX) said.push(`${names.length - SPOKEN_ROOMS_MAX} more`);
  return said.length <= 1 ? said.join("") : `${said.slice(0, -1).join(", ")} and ${said[said.length - 1]}`;
}

/** Words that can be about where music plays; anything else (timers, chores…) doesn't need Sonos looked up. */
const ROOMISH = /\b(add|include|join|group|move|take|send|switch|bring|put|play|playing|stop|pause|turn|remove|drop|ungroup|louder|quieter|softer|loud|everywhere|whole house|rooms?|music|kill|end|silence|volume|speakers?)\b/;

/** True when a transcript might be about rooms, so the voice route only asks Sonos for room names when it could matter. */
export function mightBeAboutRooms(text: string): boolean {
  return ROOMISH.test(words(text));
}

/** The kiosk commands an action becomes, in order. Rooms are named; this looks up their ids. */
export function roomCommands(action: RoomVoiceAction, rooms: Pick<SonosRoom, "id" | "name">[]): SonosCommand[] {
  if (action.type === "rooms.everywhere") return [{ kind: "everywhere", roomId: null }];
  const ids = action.rooms.map(name => rooms.find(room => room.name === name)?.id).filter((id): id is string => !!id);
  switch (action.type) {
    case "rooms.add": return ids.map(roomId => ({ kind: "add", roomId, toRoomId: null }));
    case "rooms.move": return ids.length
      ? [{ kind: "move", toRoomId: ids[0], fromRoomId: null }, ...ids.slice(1).map(roomId => ({ kind: "add" as const, roomId, toRoomId: ids[0] }))]
      : [];
    case "rooms.stop": return ids.map(roomId => ({ kind: "remove", roomId }));
    case "rooms.volume": return ids.map(roomId => ({ kind: "volumeBy", roomId, delta: action.change === "up" ? action.percent : -action.percent }));
  }
}

export function roomReply(action: RoomVoiceAction): string {
  switch (action.type) {
    case "rooms.everywhere": return "Playing everywhere.";
    case "rooms.add": return `Playing in ${spokenRooms(action.rooms)} too.`;
    case "rooms.move": return `Playing in ${spokenRooms(action.rooms)}.`;
    case "rooms.stop": return `Stopped the music in ${spokenRooms(action.rooms)}.`;
    case "rooms.volume": return `Turned ${spokenRooms(action.rooms)} ${action.change}.`;
  }
}

/** What to say when Sonos said no, in words that fit being spoken. */
export function roomProblemReply(error: unknown): string {
  if (error instanceof SonosError) {
    if (error.problem === "failed") return "Nothing's playing to share yet. Pick some music first.";
    return sonosProblemMessage(error.problem);
  }
  return sonosProblemMessage("unavailable");
}

/** Runs a rooms action through the same commands the screen uses. Resolves to what to say. */
export async function runRoomAction(
  householdId: number,
  action: RoomVoiceAction,
  rooms: Pick<SonosRoom, "id" | "name">[],
  config: SonosAppConfig,
  store: SonosTokenStore,
  spotify: SpotifyLink | null = null,
): Promise<{ ok: boolean; reply: string }> {
  const commands = roomCommands(action, rooms);
  if (commands.length === 0) return { ok: false, reply: "I don't know that room." };
  try {
    for (const command of commands) await runSonosCommand(householdId, command, config, store, spotify);
    return { ok: true, reply: roomReply(action) };
  } catch (error) {
    return { ok: false, reply: roomProblemReply(error) };
  }
}
