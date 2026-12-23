// Homie learns on its own (the owner, 2026-12-23: "Voice still not good, can
// it be self learning?"). He chose this: when the AI step can't tell what was
// asked ("didn't catch that") and what's said in the follow-up listen right
// after it, on the same screen within 45 seconds, works, Homie remembers that
// the first wording meant the second. Parents see and delete what it learned
// (Settings → Voice → What Homie learned) and get an Activity item when it
// learns something. He accepted that this keeps words (nothing else in
// HomeHub keeps what was said to the screen) and that kids could teach it odd
// things.
//
// Only the AI step's own "unclear" is a miss. The patterns' "didn't catch
// that" (the AI couldn't run: its cap, an error, a timeout) is not: the AI
// might well have understood it, and a wrong pair would then take its place
// for good. And only a follow-up turn (heard without the wake name, right
// after the miss) is a fix: a later tap or wake can't be told from a new,
// unrelated request.
//
// This file is the rules, with no database: what a miss and a fix are, what
// is never learned, the form a wording is kept and matched by, and when a
// learned wording is used. lib/voiceLearnedStore.ts keeps them (sealed);
// routes/kioskVoice.ts wires both in.
//
// A learned wording never acts by itself. Said again, its rephrasing is what
// goes through the patterns, the AI step and every check, as if it had been
// said now: cue words, moderation, limits and refusals all apply to it, so a
// learned wording can only ever do what voice already can. It never touches
// the speaker guess: a learned wording runs as if the screen had been
// tapped, and nothing here knows who said anything.

import { NOT_UNDERSTOOD_REPLY, keptRefused, normalizeTranscript, parseVoiceCommand, type VoiceAction } from "./voiceCommands";

/** How soon after a miss the request that worked must come. */
export const LEARN_WINDOW_MS = 45_000;
/** Longer wordings (either side) are never kept. */
export const LEARNED_TEXT_MAX = 120;
/** New ones a household can learn in a day (24 hours). */
export const LEARNED_PER_DAY = 20;
/** Kept per household; past it, the least recently used go. */
export const LEARNED_KEEP = 200;
/** One nobody has said for this long is deleted. */
export const LEARNED_UNUSED_DAYS = 90;
/** How many the AI step sees as examples. */
export const LEARNED_AI_EXAMPLES = 20;

/**
 * A request the screen answered "didn't catch that", kept on its exchange in
 * the route's two-minute memory (never sent to a model, never logged).
 */
export interface MissedTurn {
  /** What was said, the wake name taken off (stripWakeName). */
  text: string;
  /** When it was answered (ms). */
  at: number;
  /** Which screen heard it (null: one paired before screens had ids). */
  screen: string | null;
  /** It was a learned wording already: never learned again. */
  learned: boolean;
}

/** One learned wording: `said` (in its kept form) now means `meant` (as it was said). */
export interface LearnedPair { said: string; meant: string }

/**
 * How the meaning ran when it was learned: a free pattern, an AI action that
 * worked, or an AI answer (words only). Only patterns and actions go to the
 * AI step as examples: an answer-only meaning could steer what Homie says.
 */
export const MEANING_KINDS = ["pattern", "action", "answer"] as const;
export type MeaningKind = typeof MEANING_KINDS[number];
/** The kinds the AI step sees as examples. */
export const AI_EXAMPLE_KINDS: readonly MeaningKind[] = ["pattern", "action"];

/**
 * The form a wording is kept and matched by: lower case, no punctuation,
 * number words as digits, and the filler around a request ("um", "please",
 * "can you", a trailing "thanks") taken off (normalizeTranscript). Only an
 * exact match on this form uses a learned wording: anything looser could
 * swallow a different request. The AI step sees the pairs as examples, for
 * wordings that are only like one.
 */
export function learnedForm(text: string): string {
  return normalizeTranscript(typeof text === "string" ? text : "");
}

/** "No, I said play Frozen" → "play Frozen": what worked, without the correction in front. */
export function rephrasingText(text: string): string {
  return text.replace(/\s+/g, " ").trim()
    .replace(/^(?:(?:no|nope|nah)[\s,.!]+)?(?:i said|i meant|i mean|i was saying)\b[\s,.:!-]*/i, "")
    .trim();
}

// ---------------------------------------------------------------------------
// Never learned

/** Why a pair wasn't learned: a fixed code for the log (never the words). */
export type NotLearned =
  | "no_miss" | "not_follow_up" | "too_late" | "other_screen" | "learned_miss" | "fix_was_learned"
  | "empty" | "too_long" | "too_short" | "same" | "cut_off" | "not_plain" | "digits" | "code"
  | "closing" | "noise" | "kept_refused" | "refused"
  | "flagged" | "moderation_down";

/** Four or more digits in a row, spaces or dashes between them or not ("1 2 3 4", "555-0199"). */
const DIGIT_RUN = /\d(?:[\s.,-]*\d){3,}/;
/** Words for codes, PINs and passwords, as normalizeTranscript leaves them. */
const CODE_WORDS = /\b(?:pin|pins|passcodes?|passwords?|passphrases?|codes?|combo|combination|wi ?fi|logins?|log ?in|sign ?in|secrets?|account number|card number|security question)\b/;
/** Letters and digits mixed in one word ("a1b2", "x7k9q"), except times, ordinals and decades ("10pm", "3rd", "90s"). */
function codeShaped(word: string): boolean {
  if (word.length < 4 || !/[a-z]/.test(word) || !/\d/.test(word)) return false;
  return !/^\d{1,2}(?::\d{2})?(?:am|pm)$|^\d+(?:st|nd|rd|th|s)$/.test(word);
}

/** Plain words, as a kid's typed reminder (cleanScreenText in lib/kidScreenRequests.ts): no links, emails, markup or emoji. */
function plainWords(text: string): boolean {
  const value = text.normalize("NFKC");
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f<>{}[\]\\`|^~]/.test(value)) return false;
  if (/(https?:|www\.|@)/i.test(value)) return false;
  if (/[\p{L}\p{N}]\.[a-z]{2,}(\/|\b)/iu.test(value)) return false;
  if (!/^[\p{L}\p{N} .,'’!?&()%+\-/:#*"]+$/u.test(value)) return false;
  return /[\p{L}\p{N}]/u.test(value);
}

/** Ends on a word that leads into more: "set a timer for", "remind me to". */
const TRAILS_OFF = /\b(?:for|to|the|a|an|and|or|of|in|on|at|my|our|your|with|about|from|is|are|was|like|that|then|also|but|so)$/;

/**
 * Why one side of a pair may not be kept, or null. `parse` is the pattern
 * matcher with the household's context (names, rooms): a wording it refuses
 * is never learned, whatever the AI later did with it.
 */
export function whyNotKeep(text: string, parse: (text: string) => VoiceAction = raw => parseVoiceCommand(raw)): NotLearned | null {
  const trimmed = typeof text === "string" ? text.replace(/\s+/g, " ").trim() : "";
  if (!trimmed) return "empty";
  if (trimmed.length > LEARNED_TEXT_MAX) return "too_long";
  const form = learnedForm(trimmed);
  if (!form) return "empty";
  if (!plainWords(trimmed)) return "not_plain";
  if (DIGIT_RUN.test(trimmed) || DIGIT_RUN.test(form)) return "digits";
  if (CODE_WORDS.test(form) || form.split(" ").some(codeShaped)) return "code";
  if (closesConversation(trimmed)) return "closing";
  if (notForScreen(trimmed)) return "noise";
  if (keptRefused(trimmed)) return "kept_refused";
  if (parse(trimmed).type === "refused") return "refused";
  return null;
}

/**
 * Why a missed wording and the one that worked after it may not be learned
 * as a pair, or null. Besides each side's own rules: the same words (nothing
 * to learn), and a miss that was only cut off ("set a timer for", then "set a
 * timer for 10 minutes"): learning that would run the whole request the next
 * time someone is cut off. And a single word ("hey", "Holden"): said for
 * all sorts of reasons, it would run the same request every time.
 */
export function whyNotLearn(first: string, meant: string, parse?: (text: string) => VoiceAction): NotLearned | null {
  const why = whyNotKeep(first, parse) ?? whyNotKeep(meant, parse);
  if (why) return why;
  const said = learnedForm(first);
  const fix = learnedForm(meant);
  if (said.split(" ").length < 2) return "too_short";
  if (said === fix) return "same";
  if (fix.startsWith(`${said} `) || TRAILS_OFF.test(said)) return "cut_off";
  return null;
}

// ---------------------------------------------------------------------------
// Misses and fixes

export type TurnKind = "miss" | "fix" | "other";

/**
 * What the AI step's answer was. A miss: on a tap or wake turn, it couldn't
 * tell what they wanted ("unclear": "didn't catch that"); never in a
 * follow-up, which is heard without the name (a TV, the room). A fix: it
 * answered without asking anything back, or every action it tried worked.
 * Refusals, "can't answer right now", failed lookups and anything that
 * didn't work are neither. `actionsOk`: each action it tried, worked or not.
 */
export function aiTurnKind(result: { type: string; asks: boolean }, actionsOk: boolean[], followUp = false): TurnKind {
  if (result.type === "not_understood") return followUp ? "other" : "miss";
  if (result.type === "answer") return result.asks ? "other" : "fix";
  if (result.type === "done") return actionsOk.length > 0 && actionsOk.every(Boolean) ? "fix" : "other";
  return "other";
}

/** How an AI-step fix ran: an action, when it took any (all of which worked), else an answer (words only). */
export function aiMeaningKind(actionsOk: boolean[]): MeaningKind {
  return actionsOk.length > 0 && actionsOk.every(Boolean) ? "action" : "answer";
}

/** Matched actions that never teach anything: not understood, refusals, a question back, and the speaker guess's own. */
const NOT_A_FIX = new Set<VoiceAction["type"]>(["not_understood", "refused", "timer.which", "speaker.who"]);

/**
 * What a matched (free pattern) request was: never a miss. Its "didn't catch
 * that" means the AI step couldn't run (its cap, an error, a timeout), and
 * the AI might have understood those words: learning them would put a wrong
 * meaning ahead of the AI for good. A fix: its action worked without asking
 * anything back; a grocery ask or reminder that worked and then asks who
 * it's for still worked.
 */
export function matchedTurnKind(action: VoiceAction, ok: boolean, asks: boolean): Exclude<TurnKind, "miss"> {
  if (NOT_A_FIX.has(action.type) || !ok) return "other";
  if (asks && action.type !== "grocery.ask" && action.type !== "reminder.add") return "other";
  return "fix";
}

/**
 * The pair a request that worked teaches, from the exchange just before it
 * (the route's memory), or why it teaches nothing. Only the follow-up turn
 * right after the miss counts (the screen listens after "didn't catch
 * that"), within 45 seconds: anything remembered in between replaces the
 * miss, and a later tap or wake may be a new request.
 */
export function pairToLearn(
  previous: { missed?: MissedTurn } | undefined,
  fix: { text: string; at: number; screen: string | null; usedLearned: boolean; followUp: boolean },
  parse?: (text: string) => VoiceAction,
): { pair: LearnedPair } | { why: NotLearned } {
  const missed = previous?.missed;
  if (!missed) return { why: "no_miss" };
  if (!fix.followUp) return { why: "not_follow_up" };
  if (fix.at - missed.at > LEARN_WINDOW_MS || fix.at < missed.at) return { why: "too_late" };
  if (missed.screen !== fix.screen) return { why: "other_screen" };
  if (missed.learned) return { why: "learned_miss" };
  if (fix.usedLearned) return { why: "fix_was_learned" };
  const meant = rephrasingText(fix.text);
  const why = whyNotLearn(missed.text, meant, parse);
  if (why) return { why };
  return { pair: { said: learnedForm(missed.text), meant } };
}

export type SaveOutcome = "learned" | "exists" | "daily_cap" | "off";

/**
 * Checks a pair with moderation (both sides at once; flagged or no answer
 * means it isn't kept: fails closed) and keeps it. Never throws.
 */
export async function learnPair(
  pair: LearnedPair,
  deps: { moderate: (texts: string[]) => Promise<boolean>; save: (pair: LearnedPair) => Promise<SaveOutcome> },
): Promise<SaveOutcome | "flagged" | "moderation_down" | "failed"> {
  let flagged: boolean;
  try {
    flagged = await deps.moderate([pair.said, pair.meant]);
  } catch {
    return "moderation_down";
  }
  if (flagged) return "flagged";
  return deps.save(pair).catch(() => "failed" as const);
}

/**
 * Whether a request's words may be looked up among the learned ones: only
 * words nothing matched ("didn't catch that"), before the AI step, and never
 * an answer to something the screen just asked or a follow-up (heard without
 * the wake name: room or TV talk there ends quietly, and must never run a
 * learned meaning). So a learned wording never replaces a pattern that works.
 * The route passes `answering` true for follow-ups.
 */
export function mayUseLearned(matched: VoiceAction, answering: boolean): boolean {
  return !answering && matched.type === "not_understood" && matched.reply === NOT_UNDERSTOOD_REPLY;
}

// ---------------------------------------------------------------------------
// Closing words and TV noise: a copy of the screen's own rules
// (home-hub-web/src/lib/kioskConversation.ts, kept equal by
// test:voice-learned). The screen never sends these, but a stored wording
// must never be one.

const CLOSERS = [
  "thanks", "thank you", "thank you so much", "thank you very much", "thanks so much", "thanks a lot", "thank u", "ty",
  "that's all", "thats all", "that is all", "that's it", "thats it", "that is it",
  "never mind", "nevermind", "nothing", "nothing else", "no", "nope", "nah", "no thanks", "no thank you", "not now",
  "all done", "i'm done", "im done", "i'm good", "im good", "i'm all set", "im all set", "we're done", "were done", "we're good", "were good", "we're all done", "we're all set", "i'm all done",
  "bye", "goodbye", "bye bye", "good night", "goodnight", "night night", "see you", "see ya", "got it", "gotcha",
];
const ACKS = [
  "ok", "okay", "k", "kk", "okey dokey", "cool", "great", "perfect", "awesome", "nice", "good", "fine", "alright", "all right",
  "sounds good", "wonderful", "excellent", "sweet", "oh", "oh ok", "oh okay", "ah", "hmm", "mm", "huh", "wow",
];
const PHRASES = [...CLOSERS, ...ACKS].map(text => text.split(" ")).sort((a, b) => b.length - a.length);

function words(text: string): string[] {
  return text.toLowerCase().replace(/[’‘]/g, "'").replace(/[^a-z' ]+/g, " ").replace(/\s+/g, " ").trim().split(" ").filter(Boolean);
}

function onlyClosingWords(text: string): boolean {
  const list = words(text);
  if (list.length === 0 || list.length > 8) return false;
  let i = 0;
  while (i < list.length) {
    const phrase = PHRASES.find(item => item.every((word, k) => list[i + k] === word));
    if (!phrase) return false;
    i += phrase.length;
  }
  return true;
}

/** Only closing words or a bare "okay": the screen's closesConversation, as if nothing had been asked. */
export function closesConversation(text: string): boolean {
  const versions = [text, text.replace(/^\s*(?:hey\s+)?[a-z']{2,20}\s*,\s*/i, ""), text.replace(/,\s*[a-z']{2,20}[\s.!]*$/i, "")];
  return versions.some(onlyClosingWords);
}

const TO_SOMEONE_ELSE = /^\s*(?:mom|mommy|mum|mummy|mama|momma|dad|daddy|papa|honey|hon|babe|baby|sweetie|sweetheart|guys|you guys|dude|bro|buddy|kids)\b\s*(?:[,!.?]|$)/i;
const NOISE = /^\s*(?:(?:thanks|thank you) for watching|please subscribe|like and subscribe|subscribe|you|\.+|[♪♫\s]+|\[[^\]]*\]|\([^)]*\))[\s.!]*$/i;

/** Talk to someone else in the room, or what transcription makes of a TV: the screen's notForScreen. */
export function notForScreen(text: string): boolean {
  return TO_SOMEONE_ELSE.test(text) || NOISE.test(text);
}

/** For test:voice-learned, which checks these against the screen's copy. */
export const SCREEN_RULES = { CLOSERS, ACKS, TO_SOMEONE_ELSE, NOISE };
