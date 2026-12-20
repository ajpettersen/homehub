/**
 * Who a voice reminder is for (AJ, 2026-12-15: "if it doesn't know who
 * asked for the reminder, it can ask a follow-up question").
 *
 * - A name said ("remind Holden to …", "remind Holden and Daphne …", "the
 *   kids") is that family member, by exact first name (pickAsker; parents
 *   too, never a pet): one reminder per person, so each shows in that
 *   person's colour and picture on the wall screen.
 * - "Remind me", "remind us" or no name: the screen can't tell who's
 *   talking, so the reminder is saved for the whole family at once and Homie
 *   asks "Who's the reminder for?". The answer ("Holden", "me, AJ", "the
 *   kids", "everyone") moves it to that person. No answer, or one that names
 *   nobody in the family, leaves it for everyone and says so: a reminder is
 *   never lost because nobody answered.
 * - No time said: "What time?" first, and nothing is saved until there is
 *   one (a reminder needs a time). At most two follow-ups.
 *
 * Pattern only, like the grocery ask's "Who's asking?". What's kept between
 * turns is in memory only, per household, for two minutes: the reminder's
 * row id and how to confirm it. Never in the database or logs.
 */
import { joinNames, parseReminderPeople, pickAsker, type ReminderWho } from "./voiceCommands";

export interface HouseholdPerson { id: number; name: string; role: string }

export interface ReminderPeople {
  /** One reminder each. */
  members: HouseholdPerson[];
  /** Also one for the whole family (no member): "everyone", or a stand-in until "Who's it for?" is answered. */
  family: boolean;
  /** Ask "Who's the reminder for?" (nobody named, or "me"/"us"). */
  ask: boolean;
  /** Names said that aren't family members ("Grandma"): kept in the words, as before. */
  unknown: string[];
}

/** At most this many reminders from one sentence ("remind the kids…"). */
export const MAX_PEOPLE_PER_REMINDER = 6;

/** Who the words mean, among the household's parents and children (never pets). */
export function resolveReminderPeople(who: ReminderWho | undefined, people: HouseholdPerson[]): ReminderPeople {
  const family = people.filter(person => person.role === "parent" || person.role === "child");
  if (who?.family) return { members: [], family: true, ask: false, unknown: [] };
  const members: HouseholdPerson[] = [];
  const add = (person: HouseholdPerson) => {
    if (!members.some(member => member.id === person.id) && members.length < MAX_PEOPLE_PER_REMINDER) members.push(person);
  };
  if (who?.kids) family.filter(person => person.role === "child").forEach(add);
  const unknown: string[] = [];
  for (const name of who?.names ?? []) {
    const person = pickAsker(family, name);
    if (person) add(person);
    else unknown.push(name);
  }
  // Nobody we know, or "me"/"us" (who is that?): saved for everyone for now, and asked.
  const ask = members.length === 0 || who?.self === true;
  return { members, family: ask, ask, unknown };
}

/**
 * Whether a sure guess at whose voice said the wake name may stand in for
 * "me" or no name (lib/voiceSpeakerGuess.ts). Never for "us"/"we" (more than
 * the one talking), never when a name was said that isn't the family's
 * ("remind Grandma…": she isn't the one talking), and never when everyone
 * named is already known.
 */
export function guessMayFill(who: ReminderWho | undefined, people: ReminderPeople): boolean {
  return people.ask && people.unknown.length === 0 && who?.us !== true;
}

/** The first name a person is spoken of by. */
export function firstName(name: string): string {
  return name.trim().split(/\s+/)[0] || name;
}

/**
 * The words as the screen says them to that one person ("Holden, take your
 * library book"): his/her own → your own. `self`: "remind me to take my
 * pills", now known to be AJ's. Only pronouns change, so the moderated words
 * stay the same words.
 */
export function titleForOne(title: string, self: boolean): string {
  let out = title
    .replace(/\b(his|their)\b/gi, match => (match[0] === match[0].toUpperCase() ? "Your" : "your"))
    .replace(/\b(himself|herself|themselves|themself)\b/gi, match => (match[0] === match[0].toUpperCase() ? "Yourself" : "yourself"));
  if (self) {
    out = out
      .replace(/\bmy\b/gi, match => (match[0] === "M" ? "Your" : "your"))
      .replace(/\bmyself\b/gi, match => (match[0] === "M" ? "Yourself" : "yourself"))
      // "Remind me I have Wings": "Holden, you have Wings".
      .replace(/\bi am\b/gi, "you are")
      .replace(/\bi'(m|ve|ll|d)\b/gi, (_match, rest: string) => (rest.toLowerCase() === "m" ? "you're" : `you'${rest.toLowerCase()}`))
      .replace(/\bi\b/gi, "you")
      .replace(/^you\b/, "You");
  }
  return out;
}

/** "Grandma, bring the pie": a name we don't know stays in the words, as before. */
export function titleWithUnknown(title: string, unknown: string[]): string {
  if (unknown.length === 0) return title;
  const names = joinNames(unknown.map(name => name.charAt(0).toUpperCase() + name.slice(1)));
  return `${names}, ${title.charAt(0).toLowerCase()}${title.slice(1)}`;
}

// ---------------------------------------------------------------------------
// Between turns: the reminder that's waiting for "Who's it for?".

export interface PendingWho {
  /** The reminder saved for everyone, which the answer moves. */
  reminderId: number;
  /** As saved (no pronoun changes yet). */
  title: string;
  day: number;
  time: string;
  onDate: string;
  toDo: boolean;
  /** "me"/"us" was said: "my" in the words is the answerer's. */
  self: boolean;
  /** What was heard on the turn that asked: only an answer right after that turn counts. */
  heard: string;
  at: number;
}

const PENDING_MS = 2 * 60_000;
const pending = new Map<number, PendingWho>();

export function holdReminderWho(householdId: number, item: Omit<PendingWho, "at">, now = Date.now()): void {
  pending.set(householdId, { ...item, at: now });
}

/** The reminder waiting on this answer, if the last turn asked for it; taken once. */
export function takeReminderWho(householdId: number, lastHeard: string | undefined, now = Date.now()): PendingWho | null {
  const item = pending.get(householdId);
  if (!item) return null;
  if (now - item.at > PENDING_MS) {
    pending.delete(householdId);
    return null;
  }
  if (lastHeard === undefined || item.heard !== lastHeard) return null;
  pending.delete(householdId);
  return item;
}

/** Peek without taking (to tell whether this request asked). */
export function pendingReminderWho(householdId: number): PendingWho | null {
  return pending.get(householdId) ?? null;
}

export function forgetReminderWho(householdId: number): void {
  pending.delete(householdId);
}

/**
 * An answer to "Who's the reminder for?": "Holden", "it's for Holden",
 * "me, AJ", "AJ and Emily", "the kids", "everyone". Null when it doesn't
 * sound like an answer at all (then it's an ordinary request).
 */
export function parseWhoAnswer(said: string): ReminderWho | null {
  const text = said.toLowerCase().trim()
    .replace(/[.!?]+$/, "")
    .replace(/^(?:um+|uh+|oh|okay|ok|so|well)[, ]+/, "")
    .replace(/^(?:it'?s|it is|that'?s|that is|this is|make it|put it|the reminder'?s|the reminder is)\s+/, "")
    .replace(/^(?:for|to)\s+/, "")
    .replace(/\s+(?:please|thanks|thank you)$/, "")
    .trim();
  if (!text) return null;
  const who = parseReminderPeople(text);
  if (!who) return null;
  // "me, AJ" / "it's me, Emily": the name is who "me" was.
  if (who.self && (who.names.length > 0 || who.kids)) who.self = false;
  return who;
}

export const WHO_UNCLEAR_REPLY = "I didn't catch who, so it's for everyone.";
export const WHO_FAMILY_REPLY = "Okay, it's for everyone.";

/** "Okay, I'll remind Holden tomorrow at 7:30 PM to take his library book." is reminderReply; names here are first names. */
export function namesOf(members: HouseholdPerson[]): string[] {
  return members.map(member => firstName(member.name));
}

// ---------------------------------------------------------------------------
// "What time?" answered: the reminder said again with the time.

const TIME_WORDS = /\b(\d|noon|midnight|o'?clock|morning|afternoon|evening|tonight|tomorrow|half|quarter|minutes?|hours?|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|am|pm|a\.m\.|p\.m\.)\b/i;

/**
 * "Remind me to call Grandma" → "What time?" → "at 5" / "5 PM" / "tomorrow
 * at 7:30": the earlier words with the answer added, for the ordinary
 * reminder pattern and all its checks. `undefined` when the last reply
 * didn't ask for a time; `null` when it did but this doesn't sound like a
 * time (then it's an ordinary request); a string to parse otherwise.
 */
export function answerToReminderTime(last: { heard: string; reply: string } | undefined, said: string, timeReply: string): string | null | undefined {
  if (!last || last.reply !== timeReply) return undefined;
  const answer = said.trim()
    .replace(/[.!?]+$/, "")
    .replace(/^(?:um+|uh+|oh|okay|ok|so|well)[, ]+/i, "")
    .replace(/^(?:make it|how about|let'?s say|let'?s do|maybe|around|about)\s+/i, "")
    .trim();
  if (!answer || answer.split(/\s+/).length > 6 || !TIME_WORDS.test(answer)) return null;
  const earlier = last.heard.trim().replace(/[.!?]+$/, "");
  const joiner = /^(?:at|in|on|by|tomorrow|today|tonight|this|next|the day|(?:sun|mon|tues|wednes|thurs|fri|satur)day)\b/i.test(answer) ? " " : " at ";
  return `${earlier}${joiner}${answer}`;
}

export const TIME_UNCLEAR_REPLY = "I didn't catch a time, so I didn't save the reminder. Say it again with a time, like \"remind me at 4 PM to start dinner\".";

/** The turn that asked: set once the request's `heard` is remembered, so only the very next follow-up can answer. */
export function claimReminderWho(householdId: number, heard: string): void {
  const item = pending.get(householdId);
  if (item && item.heard === "") item.heard = heard;
}

/** At the start of each request: one the last request saved but never answered with a question is let go. */
export function dropUnclaimedReminderWho(householdId: number): void {
  if (pending.get(householdId)?.heard === "") pending.delete(householdId);
}
