// The robot vacuum by voice at the wall screen (AJ's ask, 2026-12-18): start
// it, clean rooms, pause it, send it home, and ask how it's doing. Pattern
// matching only here; the AI's `vacuum` tool (lib/voiceAi.ts) becomes the
// same actions. Nothing else: never settings, schedules, maps, the camera or
// driving it. Kept free of database imports (lib/vacuums.ts runs the
// commands, routes/kioskVoice.ts calls both).

import { LOOSE_ROOM_SCORE, placeFit, placeNamedIn, placeParts } from "./musicPlaces";
import { pickSoundAlike } from "./soundAlike";
import { roomList } from "./vacuumState";
import type { VacuumCard, VacuumCommandResult, VacuumsAnswer } from "./vacuums";

/** A vacuum as the voice parser sees it: its name and the room names it knows. */
export interface VoiceVacuum { name: string; rooms: string[] }

export type VacuumVoiceCommand = "start" | "pause" | "home" | "rooms";

export type VacuumVoiceAction =
  // vacuum: the name said, when one was (or the only vacuum with those rooms).
  | { type: "vacuum.command"; command: VacuumVoiceCommand; rooms: string[]; vacuum: string | null }
  | { type: "vacuum.status"; vacuum: string | null };

type Parsed = VacuumVoiceAction | { type: "refused"; reply: string };

// ---------------------------------------------------------------------------
// Words

/** Lowercase words, as normalizeTranscript leaves what was said. */
function plain(text: string): string {
  return text.toLowerCase().replace(/[^a-z0-9'\s]/g, " ").replace(/\s+/g, " ").trim();
}

function escape(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** "Roborock S8" as said: "roborock s8", "roborock s 8". */
function namePattern(name: string): string | null {
  const words = plain(name);
  if (words.length < 2) return null;
  // A vacuum called "Rosie" when a family member or pet is too: only "the vacuum" counts then.
  if (sharedNames.has(words)) return null;
  // …or called like a speaker or room ("Upstairs", "Kitchen"): "stop upstairs" stays music's.
  if (placeNames.some(place => ` ${place} `.includes(` ${words} `))) return null;
  return escape(words).replace(/([a-z])(\d)/g, "$1 ?$2").replace(/(\d)([a-z])/g, "$1 ?$2").replace(/ /g, " ?");
}

/** Family members' and pets' first names (lowercase), set for one sentence. */
let sharedNames = new Set<string>();
/** Sonos rooms, Spotify speakers and music places (lowercase words), set for one sentence. */
let placeNames: string[] = [];

function peopleNames(people: string[]): Set<string> {
  return new Set(people.flatMap(name => [plain(name), plain(name).split(" ")[0]]).filter(Boolean));
}

/** The names a vacuum's own name mustn't take over: family and pets, rooms and speakers. */
function takeNames(people: string[], places: string[]): void {
  sharedNames = peopleNames(people);
  placeNames = places.map(place => plain(place.replace(/\s*\+\s*\d+\s*$/, ""))).filter(Boolean);
}

const GENERIC = String.raw`robot vacuum(?: cleaner)?|robot vac|robo ?vac|vacuum cleaner|robot cleaner|robo ?rock|roborock|robot|vacuum`;

/** "the vacuum", "my roborock", or a vacuum's own name. The name is group 1 when said. */
function nounPattern(vacuums: VoiceVacuum[]): string {
  const names = vacuums.map(vacuum => namePattern(vacuum.name)).filter((item): item is string => item !== null)
    .sort((a, b) => b.length - a.length);
  const named = names.length ? `(${names.join("|")})|` : "()";
  return String.raw`(?:the |my |our |your )?(?:${named}(?:${GENERIC}))`;
}

function whichVacuum(said: string | undefined, vacuums: VoiceVacuum[]): VoiceVacuum | null {
  if (!said) return null;
  return vacuums.find(vacuum => {
    const pattern = namePattern(vacuum.name);
    return pattern !== null && new RegExp(`^${pattern}$`).test(said);
  }) ?? null;
}

/** True when a sentence is about the vacuum at all (a cue for the AI's tool, and for loading its rooms). */
export function mightBeAboutVacuum(text: string, names: string[] = [], people: string[] = [], places: string[] = []): boolean {
  const said = ` ${plain(text)} `;
  takeNames(people, places);
  if (/ (?:vacuum|vacuums|vacuuming|robot|robots|roborock|robo rock|robovac|robo vac) /.test(said)) return true;
  return names.some(name => {
    const pattern = namePattern(name);
    return pattern !== null && new RegExp(` ${pattern} `).test(said);
  });
}

/** True when this vacuum's own name was said (not just "the vacuum"). */
export function vacuumNameSaid(text: string, name: string, people: string[] = [], places: string[] = []): boolean {
  takeNames(people, places);
  const pattern = namePattern(name);
  return pattern !== null && new RegExp(` ${pattern} `).test(` ${plain(text)} `);
}

// ---------------------------------------------------------------------------
// The AI's vacuum tool needs a word for its action, not just a vacuum word:
// "is the robot vacuum done?" next to a calendar title saying "start the
// vacuum" must never start it (security review, 2026-12-18).

/** Words that open a question; a name in front ("Homie, is…") is skipped. */
const QUESTION_START = new Set([
  "is", "isn't", "isnt", "are", "aren't", "arent", "was", "wasn't", "wasnt", "were", "has", "hasn't", "hasnt", "haven't",
  "does", "doesn't", "doesnt", "did", "didn't", "didnt", "how", "how's", "hows", "what", "what's", "whats", "where", "where's", "wheres",
  "when", "when's", "whens", "why", "which", "who", "who's", "whose",
]);
/** "Do you…" asks; "do it again" doesn't. */
const PRONOUNS = new Set(["you", "we", "i", "they", "ya", "y'all"]);
/** "Vacuum" after these is the machine, not the verb ("the vacuum", "robot vacuum", "Rosie's vacuum"). */
const NOUN_BEFORE = new Set(["the", "a", "an", "my", "our", "your", "his", "her", "their", "this", "that", "robot", "robo", "roborock", "rock"]);
/** …and before these too ("vacuum is stuck", "vacuum battery"). */
const NOT_AN_OBJECT = new Set(["is", "isn't", "was", "wasn't", "has", "hasn't", "does", "doesn't", "did", "didn't", "status", "battery", "cleaner", "robot", "done", "still", "stuck"]);

/** "Will the vacuum…", "should the robot…": a question. "Can you…", "could we…" before a pronoun are requests. */
const MODALS = new Set(["will", "would", "should", "could", "can", "won't", "wont", "wouldn't", "wouldnt", "shouldn't", "shouldnt", "couldn't", "couldnt", "can't", "cant", "might", "may", "shall"]);
/** Said in front of a request ("hey, …", "okay so…"): skipped before looking for a question word. */
const FILLERS = new Set(["hey", "hi", "ok", "okay", "so", "um", "uh", "oh", "well", "yo"]);
/** Asking anywhere in the sentence: "can you tell me if…", "do you know if…", "is the vacuum going to…". */
const ASKS_ANYWHERE = / (?:tell me|let me know|do you know|you know|wondering|wonder) (?:if|whether) | is (?:it |the (?:[a-z']+ ){1,4}?)(?:going to|gonna) /;

/**
 * A question ("is the vacuum running?", "did it start?", "will the robot
 * clean today?"), not a request. "Why don't you…", "how about…" and "can
 * you…" are requests. `words` should have the wake name taken off already
 * (stripWakeName); a name or filler in front is skipped anyway.
 */
function asksAQuestion(words: string[]): boolean {
  if (ASKS_ANYWHERE.test(` ${words.join(" ")} `)) return true;
  let from = 0;
  while (from < words.length - 1 && FILLERS.has(words[from])) from++;
  for (const at of [from, from + 1]) {
    const word = words[at];
    if (!word) return false;
    const next = words[at + 1] ?? "";
    if ((word === "why" && (next === "don't" || next === "dont" || next === "not")) || ((word === "how" || word === "what") && next === "about")) return false;
    if (QUESTION_START.has(word)) return true;
    // "Do you know if…" and "have you…" ask; "do the kitchen" and "have the robot…" don't.
    if ((word === "do" || word === "have" || word === "had") && PRONOUNS.has(next)) return true;
    // "Will the vacuum run today?" asks; "can you start the vacuum" doesn't.
    if (MODALS.has(word) && next !== "" && !PRONOUNS.has(next) && next !== "please") return true;
  }
  return false;
}

function vacuumAsVerb(words: string[]): boolean {
  return words.some((word, at) => {
    if (word !== "vacuum") return false;
    const before = words[at - 1] ?? "";
    if (NOUN_BEFORE.has(before) || before.endsWith("'s")) return false;
    return !NOT_AN_OBJECT.has(words[at + 1] ?? "");
  });
}

/**
 * True when what was said asks for this action, in words: start (or clean
 * rooms) needs start, go, run, clean, do, resume, continue, turn on or
 * "vacuum" as a verb, and never in a question; home needs home, dock, base,
 * charge or back; pause needs stop, pause, halt, hold, wait or freeze.
 */
export function vacuumActionSaid(action: "start" | "pause" | "home", text: string): boolean {
  const said = ` ${plain(text)} `;
  const words = said.trim().split(" ");
  if (action === "pause") return / (?:stop|stopping|pause|halt|hold|wait|freeze) /.test(said);
  if (action === "home") return / (?:home|dock|docks|docked|docking|base|charg[a-z]*|recharg[a-z]*|back) /.test(said);
  if (asksAQuestion(words)) return false;
  return / (?:start|go|going|run|clean|do|resume|continue|begin) /.test(said)
    || / (?:turn|switch) (?:[a-z']+ ){0,3}on /.test(said)
    || vacuumAsVerb(words);
}

const EVERYWHERE = /^(?:the )?(?:whole house|whole home|house|home|everywhere|everything|all (?:the )?rooms|every room|all over(?: the house)?|the whole place)$/;

/** "while I'm out" and the like after a room: not part of the room's name. */
function trimRoomWords(text: string): string {
  return text.replace(/ (?:now|right now|please|for me|again|too|while (?:i'm|we're|i am|we are) (?:out|gone|away))$/, "").trim();
}

type RoomMatch = { kind: "rooms"; rooms: string[]; vacuum: string | null } | { kind: "everywhere"; vacuum: string | null } | { kind: "unknown" } | { kind: "ambiguous"; options: string[] };

function matchVacuumRooms(spoken: string, vacuums: VoiceVacuum[], named: VoiceVacuum | null): RoomMatch {
  const text = trimRoomWords(spoken);
  if (EVERYWHERE.test(text)) return { kind: "everywhere", vacuum: named?.name ?? null };
  const pool: string[] = [];
  for (const vacuum of named ? [named] : vacuums) {
    for (const room of vacuum.rooms) if (!pool.some(item => item.toLowerCase() === room.toLowerCase())) pool.push(room);
  }
  const chosen: string[] = [];
  const add = (room: string) => { if (!chosen.some(item => item.toLowerCase() === room.toLowerCase())) chosen.push(room); };
  const parts = placeParts(text);
  if (parts.length === 0 || parts.length > 8) return { kind: "unknown" };
  for (const part of parts) {
    const exact = pool.filter(room => placeFit(part, room) === "exact");
    if (exact.length) { exact.forEach(add); continue; }
    // "Upstairs" for every room with that word, like music rooms; a handful at most.
    const partial = pool.filter(room => placeFit(part, room) === "partial");
    if (partial.length > 0 && partial.length <= 4) { partial.forEach(add); continue; }
    if (partial.length > 4) return { kind: "ambiguous", options: partial.slice(0, 4) };
    const loose = pickSoundAlike(part, pool, room => room, { minScore: LOOSE_ROOM_SCORE });
    if (loose.kind === "match") { add(loose.item); continue; }
    if (loose.kind === "ambiguous") return { kind: "ambiguous", options: loose.options.slice(0, 4) };
    return { kind: "unknown" };
  }
  if (chosen.length === 0) return { kind: "unknown" };
  if (named) return { kind: "rooms", rooms: chosen, vacuum: named.name };
  // Several vacuums: the one that knows all those rooms, when only one does.
  const knows = vacuums.filter(vacuum => chosen.every(room => vacuum.rooms.some(item => item.toLowerCase() === room.toLowerCase())));
  return { kind: "rooms", rooms: chosen, vacuum: vacuums.length > 1 && knows.length === 1 ? knows[0].name : null };
}

function roomsAction(spoken: string, vacuums: VoiceVacuum[], named: VoiceVacuum | null, explicit: boolean): Parsed | null {
  const match = matchVacuumRooms(spoken, vacuums, named);
  if (match.kind === "everywhere") return { type: "vacuum.command", command: "start", rooms: [], vacuum: match.vacuum };
  if (match.kind === "rooms") return { type: "vacuum.command", command: "rooms", rooms: match.rooms, vacuum: match.vacuum };
  // "Vacuum the car": not a room, and the vacuum wasn't named, so it isn't about the vacuum.
  if (!explicit) return null;
  if (vacuums.length === 0) return { type: "vacuum.command", command: "rooms", rooms: [], vacuum: null };
  const known = (named ? named.rooms : vacuums.flatMap(vacuum => vacuum.rooms)).slice(0, 8);
  // The next turn needs "vacuum" in it again (a bare room isn't about the vacuum), so say so.
  if (match.kind === "ambiguous") return { type: "refused", reply: `${WHICH_ROOM_START}: ${orList(match.options)}.` };
  return { type: "refused", reply: known.length ? `${VACUUM_UNKNOWN_ROOM_REPLY} It knows ${roomList(known)}.` : "The vacuum hasn't told me its rooms yet." };
}

function orList(rooms: string[]): string {
  if (rooms.length <= 1) return roomList(rooms);
  return `the ${rooms.slice(0, -1).join(", the ")} or the ${rooms[rooms.length - 1]}`;
}

/**
 * The vacuum phrases: "start the vacuum", "vacuum the kitchen", "pause the
 * vacuum", "send the vacuum home", "where's the vacuum", "is the vacuum
 * stuck". `text` is the normalized transcript; `raw` is what was heard
 * (so "I need to vacuum the kitchen", which normalizing shortens, stays
 * someone talking). Rooms must be ones the vacuum knows. A vacuum's own name
 * counts only when it isn't also a family member's, a pet's (`people`), a
 * speaker's or a room's (`places`); "the vacuum" and "the robot" always do.
 */
export function parseVacuumPhrase(text: string, raw: string, vacuums: VoiceVacuum[] = [], people: string[] = [], places: string[] = []): Parsed | null {
  const said = plain(text);
  takeNames(people, places);
  if (!said || said.length > 160) return null;
  const NOUN = nounPattern(vacuums);
  const re = (body: string) => new RegExp(`^${body}$`);
  let m: RegExpMatchArray | null;

  // Status first: "is the vacuum done", "where's the robot".
  if ((m = said.match(re(String.raw`(?:where's|wheres|where is) ${NOUN}(?: at| now| right now)?`)))
    || (m = said.match(re(String.raw`(?:is|has) ${NOUN} (?:done|finished|stuck|still (?:going|running|cleaning|vacuuming|on|out)|running|going|on|cleaning|vacuuming|working|charging|charged|home|docked|back|ok|okay|alright|all right|broken|lost|dead|full|out|busy)(?: yet| now)?`)))
    || (m = said.match(re(String.raw`(?:what's|whats|what is|how's|hows|how is) ${NOUN}(?:'s)? (?:doing|up to|status|battery|battery at|at)(?: now| right now)?`)))
    || (m = said.match(re(String.raw`(?:what's|whats|what is) (?:the )?(?:status of|battery (?:on|of|level of)) ${NOUN}`)))
    || (m = said.match(re(String.raw`how much (?:battery|charge) (?:does|has) ${NOUN}(?: have| got)?(?: left)?`)))
    || (m = said.match(re(String.raw`did ${NOUN} (?:finish|get stuck|go home|go back|get done)(?: yet)?`)))
    || (m = said.match(re(String.raw`(?:check on|check) ${NOUN}`)))
    || (m = said.match(re(String.raw`${NOUN}(?:'s)? status`)))) {
    return { type: "vacuum.status", vacuum: whichVacuum(m[1], vacuums)?.name ?? null };
  }

  // Back to the dock: "send the vacuum home", "vacuum go home", "stop the vacuum and send it home".
  if ((m = said.match(re(String.raw`(?:send|bring|take|return|call|tell|get|make|have|ask) ${NOUN} (?:to )?(?:go )?(?:back )?(?:home|to (?:the |its |his |her )?(?:dock|base|charger|charging station)|to (?:re)?charge|back)(?: now)?`)))
    || (m = said.match(re(String.raw`${NOUN} (?:go |return |head |come )?(?:back )?(?:home|to (?:the |its )?(?:dock|base|charger))(?: now)?`)))
    || (m = said.match(re(String.raw`(?:dock|recharge|charge) ${NOUN}`)))
    || (m = said.match(re(String.raw`(?:stop|pause) ${NOUN} and (?:send|bring|take) it (?:back )?(?:home|to (?:the |its )?(?:dock|base))`)))) {
    return { type: "vacuum.command", command: "home", rooms: [], vacuum: whichVacuum(m[1], vacuums)?.name ?? null };
  }

  // Pause: "stop the vacuum", "pause the robot", "vacuum stop", "stop vacuuming".
  if ((m = said.match(re(String.raw`(?:stop|pause|halt|turn off|switch off|shut off|shut down|cancel|hold)(?: up)? ${NOUN}(?: now| right now| cleaning| vacuuming)?`)))
    || (m = said.match(re(String.raw`${NOUN} (?:stop|pause|halt|hold on|wait|freeze|stop cleaning|stop vacuuming)(?: now| right now)?`)))
    || (m = said.match(re(String.raw`(?:tell|make|have|ask) ${NOUN} (?:to )?(?:stop|pause|halt|wait)(?: cleaning| vacuuming)?`)))) {
    return { type: "vacuum.command", command: "pause", rooms: [], vacuum: whichVacuum(m[1], vacuums)?.name ?? null };
  }
  if (/^(?:stop|pause|quit) (?:the )?vacuuming$/.test(said)) return { type: "vacuum.command", command: "pause", rooms: [], vacuum: null };

  // Start, or clean rooms, with the vacuum named: "start the vacuum (in the kitchen)", "have the robot clean the hallway".
  if ((m = said.match(re(String.raw`(?:start|run|turn on|switch on|begin|go)(?: up)? ${NOUN}(?: now| right now| cleaning| vacuuming)?`)))
    || (m = said.match(re(String.raw`${NOUN} (?:start|go|go clean|start cleaning|start vacuuming|clean|clean up|get to work|do your thing)(?: now| right now)?`)))
    || (m = said.match(re(String.raw`(?:have|make|get|tell|ask) ${NOUN} (?:to )?(?:start|clean|vacuum|go)(?: up| now| cleaning| vacuuming)?`)))) {
    return { type: "vacuum.command", command: "start", rooms: [], vacuum: whichVacuum(m[1], vacuums)?.name ?? null };
  }
  if ((m = said.match(re(String.raw`(?:start|run|send|turn on|have|make|get|tell|ask|use) ${NOUN} (?:to )?(?:(?:clean|vacuum|do)(?: up)? |(?:in|on|for|to|into|through|around) )(?:the )?(.+)`)))
    || (m = said.match(re(String.raw`${NOUN} (?:clean|vacuum|do)(?: up)? (?:the )?(.+)`)))) {
    return roomsAction(m[2], vacuums, whichVacuum(m[1], vacuums), true);
  }
  if ((m = said.match(re(String.raw`(?:vacuum|clean)(?: up)? (?:the )?(.+?) with ${NOUN}`)))) {
    return roomsAction(m[1], vacuums, whichVacuum(m[2], vacuums), true);
  }
  if (/^(?:start|begin) (?:vacuuming|the vacuuming)$/.test(said)) return { type: "vacuum.command", command: "start", rooms: [], vacuum: null };

  // Just the verb: "vacuum the kitchen", "start vacuuming the hallway". Only rooms the vacuum knows,
  // and not someone talking about their own job ("I need to vacuum the kitchen").
  if ((m = said.match(/^(?:start |go )?vacuum(?:ing)? (?:the |my |our )?(.+)$/))) {
    if (/\b(?:i|we|you)(?: still)? (?:need|have|got|should|gotta|ought|want|wanna|forgot)(?: to)? (?:go )?vacuum|\b(?:i'm|we're|you're|i am|we are|you are) (?:going to |gonna )?(?:go )?vacuum/i.test(raw)) return null;
    // "Vacuum the living room, done": a chore checked off, not the robot.
    if (/\b(?:done|finished|did|completed|already|chore)\b/.test(said)) return null;
    if (vacuums.length === 0) return null;
    return roomsAction(m[1], vacuums, null, false);
  }
  return null;
}

// ---------------------------------------------------------------------------
// Follow-ups (heard without the wake name: maybe a TV). The owner's default,
// 2026-12-18: starting or cleaning rooms only right after an exchange about
// the vacuum ("and the living room too"); pausing and sending it home always.

/** A start or clean-rooms the pattern matched in a follow-up that didn't come right after talk about the vacuum. */
export function vacuumNeedsEarlierTalk(action: { type: string; command?: string }, followUp: boolean, afterVacuumTalk: boolean): boolean {
  return followUp && !afterVacuumTalk && action.type === "vacuum.command" && (action.command === "start" || action.command === "rooms");
}

/**
 * The words an AI vacuum call is checked against, or null when it's refused.
 * `before` is the previous request, when it was about the vacuum and this is
 * a follow-up: its words count for the vacuum and its name ("and the living
 * room too" after "vacuum the kitchen"), but the action still needs its own
 * word now, except more rooms named now after a request that started it.
 */
export function vacuumWordsFor(action: "start" | "pause" | "home", rooms: string[], said: string, opts: { followUp: boolean; before: string | null }): string | null {
  const before = opts.followUp ? opts.before : null;
  if (opts.followUp && action === "start" && before === null) return null;
  const text = before !== null ? `${before}\n${said}` : said;
  if (vacuumActionSaid(action, said)) return text;
  if (before !== null && action === "start" && rooms.length > 0 && vacuumActionSaid("start", before) && rooms.some(room => placeNamedIn(room, said))) return text;
  return null;
}

// ---------------------------------------------------------------------------
// The night rule (the owner may change it): no starting between 10 PM and 6 AM.

export const VACUUM_NIGHT_REPLY = "I don't start the vacuum at night.";
export const VACUUM_NIGHT_FROM_HOUR = 22;
export const VACUUM_NIGHT_UNTIL_HOUR = 6;

/** True when it's night on the screen's own clock ("HH:MM"). */
export function vacuumNight(localTime: string | null | undefined): boolean {
  const hour = typeof localTime === "string" && /^\d{2}:\d{2}$/.test(localTime) ? Number(localTime.slice(0, 2)) : null;
  if (hour === null) return false;
  return hour >= VACUUM_NIGHT_FROM_HOUR || hour < VACUUM_NIGHT_UNTIL_HOUR;
}

/**
 * Whose clock the night rule reads: the household's stored zone (Settings →
 * Notifications, else Workouts; `householdZones`), so a screen can't send a
 * zone where it's daytime. The screen's own zone only when none is stored
 * (householdZones answers "UTC" then).
 */
export function vacuumNightZone(stored: string | null | undefined, screenZone: string): string {
  return stored && stored !== "UTC" ? stored : screenZone;
}

// ---------------------------------------------------------------------------
// What Homie says. Lines that say only "the vacuum" are fixed wording
// (lib/voiceOwnLines.ts); a vacuum's name or a room makes them moderated.

/** What's kept for follow-ups after "how's the vacuum doing": never its words (they hold its name and rooms). */
export const VACUUM_STATUS_MEMORY = "(I said how the vacuum is doing.)";
export const VACUUM_UNKNOWN_ROOM_REPLY = "The vacuum doesn't know that room.";
const WHICH_ROOM_START = 'Which room? Say "vacuum" and the room';
const WHICH_VACUUM_START = "Which vacuum? Say its name too";

/**
 * A vacuum reply as it's kept for follow-ups: the lists of rooms or vacuum
 * names left off ("The vacuum doesn't know that room."). Null for anything
 * else, which is kept as it was said.
 */
export function vacuumReplyForMemory(reply: string): string | null {
  if (reply.startsWith(VACUUM_UNKNOWN_ROOM_REPLY)) return VACUUM_UNKNOWN_ROOM_REPLY;
  if (reply.startsWith(WHICH_ROOM_START)) return `${WHICH_ROOM_START}.`;
  if (reply.startsWith(WHICH_VACUUM_START)) return `${WHICH_VACUUM_START}.`;
  return null;
}

export const VACUUM_NOT_CONNECTED_REPLY = "There's no vacuum connected. A parent can connect one in the HomeHub app.";
export const VACUUM_RECONNECT_REPLY = "The vacuum needs a parent to reconnect it in HomeHub.";
export const VACUUM_UNAVAILABLE_REPLY = "I can't reach the vacuum right now. Try again in a little while.";
export const VACUUM_NO_ANSWER_REPLY = "The vacuum isn't answering. It may be off or out of Wi-Fi.";
export const VACUUM_REFUSED_REPLY = "The vacuum can't do that right now.";
export const VACUUM_LIMIT_REPLY = "That's a lot of vacuum commands. Try again later, or use the HomeHub app.";

export function vacuumCommandReply(result: VacuumCommandResult): string {
  if (result.ok) {
    const subject = result.onlyOne ? "the vacuum" : result.name;
    if (result.action === "pause") return `Okay, pausing ${subject}.`;
    if (result.action === "home") return `Okay, sending ${subject} home.`;
    if (result.rooms.length) return result.onlyOne ? `Okay, vacuuming ${roomList(result.rooms)}.` : `Okay, ${result.name} is vacuuming ${roomList(result.rooms)}.`;
    return `Okay, starting ${subject}.`;
  }
  switch (result.problem) {
    case "not_connected": return VACUUM_NOT_CONNECTED_REPLY;
    case "reconnect": return VACUUM_RECONNECT_REPLY;
    case "no_vacuum": return "I can't find that vacuum.";
    case "which_vacuum": return `${WHICH_VACUUM_START}: ${(result.names ?? []).slice(0, 4).join(" or ")}.`;
    case "unknown_room": return result.rooms?.length ? `${VACUUM_UNKNOWN_ROOM_REPLY} It knows ${roomList(result.rooms.slice(0, 8))}.` : "The vacuum hasn't told me its rooms yet.";
    case "not_supported": return "I can't control that vacuum yet.";
    case "no_answer": return VACUUM_NO_ANSWER_REPLY;
    case "vacuum_refused": return VACUUM_REFUSED_REPLY;
    case "rate_limited": return VACUUM_LIMIT_REPLY;
    default: return VACUUM_UNAVAILABLE_REPLY;
  }
}

function lowerFirst(text: string): string {
  return text.charAt(0).toLowerCase() + text.slice(1);
}

/** One spoken sentence about one vacuum. */
function statusSentence(subject: string, card: VacuumCard): string {
  const battery = card.battery !== null ? `, with ${card.battery}% battery` : "";
  switch (card.phase) {
    case "offline": return `${subject} isn't answering. It may be off or out of Wi-Fi.`;
    case "unknown": return card.supported ? `I couldn't check ${subject === "The vacuum" ? "the vacuum" : subject} just now.` : `I can't read ${subject === "The vacuum" ? "the vacuum" : subject} yet.`;
    case "stuck": return `${subject} needs help: ${card.text.replace(/^Stuck: /, "")}.`;
    case "returning": return `${subject} is going back to the dock.`;
    case "charging": return `${subject} is charging on the dock${card.battery !== null ? `, at ${card.battery}%` : ""}.`;
    case "docked": return card.text === "Docked" ? `${subject} is on the dock${battery}.` : `${subject} is ${lowerFirst(card.text)}.`;
    case "idle": return `${subject} is stopped, off the dock${battery}.`;
    case "paused": return `${subject} is paused${battery}.`;
    case "cleaning": return `${subject} is ${lowerFirst(card.text)}${battery}.`;
    default: return `${subject} is ${lowerFirst(card.text)}.`;
  }
}

/** How old the oldest of these readings is, in ms, or null when none has a time. */
function readingAge(cards: VacuumCard[], now: number): number | null {
  const times = cards.map(card => (card.readAt ? Date.parse(card.readAt) : NaN)).filter(Number.isFinite);
  return times.length ? Math.max(0, now - Math.min(...times)) : null;
}

/** Readings this old, when Roborock didn't answer just now, are said to be old. */
const OLD_READING_MS = 60_000;

/** "The vacuum is on the dock, with 100% battery." For one vacuum, or each one; an old reading says how old. */
export function vacuumStatusReply(answer: VacuumsAnswer, name: string | null, now = Date.now()): string {
  if (answer.status === "not_connected") return VACUUM_NOT_CONNECTED_REPLY;
  if (answer.status === "reconnect") return VACUUM_RECONNECT_REPLY;
  if (answer.status === "unavailable" || answer.vacuums.length === 0) return VACUUM_UNAVAILABLE_REPLY;
  const picked = name ? answer.vacuums.filter(card => card.name.toLowerCase() === name.toLowerCase()) : [];
  const cards = (picked.length ? picked : answer.vacuums).slice(0, 4);
  const onlyOne = answer.vacuums.length === 1;
  const said = cards.map(card => statusSentence(onlyOne ? "The vacuum" : card.name, card)).join(" ");
  const age = answer.stale ? readingAge(cards, now) : null;
  // Short, so a one-vacuum line stays the server's own wording (isOwnLine's 80 characters).
  return age !== null && age >= OLD_READING_MS ? `${said} That was ${ago(age)}.` : said;
}

/** For the AI's household_info "vacuum": names, state, battery, when it last cleaned and its rooms. Named fields only. */
export function formatVacuums(answer: VacuumsAnswer, now: number): string {
  if (answer.status === "not_connected") return "Robot vacuum: none connected.";
  if (answer.status === "reconnect") return "Robot vacuum: needs a parent to reconnect it in HomeHub.";
  if (answer.vacuums.length === 0) return "Robot vacuum: couldn't reach it just now.";
  const lines = ["Robot vacuum (you can start it, clean rooms, pause it or send it home with the vacuum tool; nothing else):"];
  for (const card of answer.vacuums.slice(0, 4)) {
    const parts = [card.supported ? card.text : "this model can't be read or controlled yet"];
    if (card.battery !== null) parts.push(`${card.battery}% battery`);
    if (card.lastCleanedAt) parts.push(`last cleaned ${ago(now - Date.parse(card.lastCleanedAt))}`);
    if (card.rooms.length) parts.push(`rooms: ${card.rooms.slice(0, 24).join(", ")}`);
    lines.push(`- ${card.name}: ${parts.join("; ")}`);
  }
  if (answer.stale || answer.status === "unavailable") {
    const age = readingAge(answer.vacuums.slice(0, 4), now);
    lines.push(`(Roborock didn't answer just now: this is the last reading${age !== null ? `, from ${ago(age)}` : ""}.)`);
  }
  return lines.join("\n");
}

function ago(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return "recently";
  const minutes = Math.round(ms / 60_000);
  if (minutes < 60) return minutes <= 1 ? "a minute ago" : `${minutes} minutes ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 48) return hours === 1 ? "an hour ago" : `${hours} hours ago`;
  return `${Math.round(hours / 24)} days ago`;
}

/** The AI's vacuum tool: rooms only when the person named them (a calendar title can't pick one). */
export function vacuumRoomsSaid(rooms: string[], vacuums: VoiceVacuum[], said: string): string[] | null {
  const known = vacuums.flatMap(vacuum => vacuum.rooms);
  const out: string[] = [];
  for (const raw of rooms.slice(0, 8)) {
    const name = known.find(room => room.toLowerCase() === raw.trim().toLowerCase());
    if (!name || !placeNamedIn(name, said)) return null;
    if (!out.some(item => item.toLowerCase() === name.toLowerCase())) out.push(name);
  }
  return out;
}
