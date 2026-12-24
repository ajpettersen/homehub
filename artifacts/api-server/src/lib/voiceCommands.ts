// Voice commands for the wall screen (/kiosk). Turns what someone said into
// exactly one of the few things the screen is allowed to do, or a polite
// refusal. Kept free of database imports so it can be unit tested on its own.
//
// The wall screen has no sign-in, so this is deliberately a small, separate
// handler: plain pattern matching, no AI, and never the signed-in assistant's
// tools in routes/ai.ts. Anything it doesn't recognise is refused.

import { THERMOSTAT_CHANGE_REPLY, parseThermostatPhrase, type ThermostatPlace } from "./voiceThermostats";
import { REMINDER_TITLE_MAX } from "./reminders";
import { parseRoomPhrase, type RoomVoiceAction } from "./voiceSonos";
import { parseCameraPhrase, type CameraVoiceAction, type VoiceCamera } from "./voiceCameras";
import { placeNotFoundReply } from "./musicPlaces";
import { pickSoundAlike } from "./soundAlike";
import { SCHOOL_DAY_PHRASE, SCHOOL_DAY_WORDS } from "./schoolCalendar";
import { parseVacuumPhrase, type VacuumVoiceAction, type VoiceVacuum } from "./voiceVacuum";
import { gameQuestion, type SportsTeam } from "./voiceGames";

export const VOICE_TEXT_MAX = 300;
export const MAX_TIMER_SECONDS = 24 * 60 * 60;

export type ReadTopic = "today" | "calendar" | "chores" | "meals" | "school_day" | "weather" | "wear" | "reminders" | "fantasy" | "points" | "time" | "date" | "departures" | "tablet_heat" | "weather_alerts" | "thermostats";
export type MealType = "breakfast" | "lunch" | "dinner" | "snack";
export type MusicControl = "play" | "pause" | "next" | "previous";
/** What kind of thing someone asked to hear, when they said ("the album…", "songs by…"). Same names as lib/musicSearch.ts. */
export type MusicKind = "track" | "artist" | "album" | "playlist";
/** How far "turn it up" moves the volume, in percent. */
export const VOLUME_STEP = 10;

export type VoiceAction =
  // The robot vacuum (lib/voiceVacuum.ts): start, clean rooms, pause, send home, or how it's doing. AJ's ask, 2026-12-18.
  | VacuumVoiceAction
  // A Ring camera's live view, opened by the screen (lib/voiceCameras.ts): only cameras a parent allowed there.
  | CameraVoiceAction
  // Sonos rooms: where the music plays (lib/voiceSonos.ts), only when the household connected Sonos.
  | RoomVoiceAction
  // Timers live only on the screen, so these are handed back for it to run.
  // number: "pasta 2", "timer 2" (the second timer with that name), when said.
  | { type: "timer.start"; seconds: number; label: string | null }
  // timerId: one exact timer, when the AI picked it from the screen's list.
  // ringing: only a timer that's ringing ("turn it off" while the alarm sounds).
  | { type: "timer.cancel"; label: string | null; all: boolean; timerId?: string; number?: number; ringing?: boolean }
  | { type: "timer.check"; label: string | null; number?: number }
  // "Add 2 minutes to the pasta timer": time on a running (or ringing) timer.
  | { type: "timer.add"; seconds: number; label: string | null; timerId?: string; number?: number }
  // Several timers and no name ("cancel the timer"): the reply asks "Which timer?",
  // and the answer in the follow-up ("the pasta") finishes it (answerToWhichTimer).
  | { type: "timer.which"; reply: string }
  // These happen on the server.
  // day: how many days from today (0 today, 1 tomorrow … REMINDER_DAYS_AHEAD).
  // who: who it's for, as said (lib/voiceReminderWho.ts turns it into family members);
  // missing or empty means nobody was named, and the screen asks "Who's the reminder for?".
  // rotationDay: "…on Day 3": the route turns it into `day`, the next date this week whose school
  // rotation day is 3 (still one-off; voice never makes a repeating reminder).
  | { type: "reminder.add"; title: string; day: number; time: string; who?: ReminderWho; toDo?: boolean; rotationDay?: number }
  | { type: "chore.complete"; choreName: string; person: string | null }
  // "Add Takis to the grocery list for Holden": an ask that waits for a parent
  // in the app, exactly like a kid's typed Grocery ask. Never touches a list.
  // person: the first name said, or null when nobody was named.
  | { type: "grocery.ask"; item: string; person: string | null }
  // "Make a coloring page of a dragon playing hockey": the screen opens Kids → Coloring and asks for it
  // there (POST /api/kiosk/coloring), with that route's own checks. The words "coloring page" must be said.
  | { type: "coloring.make"; subject: string }
  // "Who am I?", "do you know who's talking?": whose taught voice said the
  // wake name, read out (lib/voiceSpeakerGuess.ts whoIsTalking). Nothing is
  // saved or changed. Pattern only; the AI has no such tool.
  | { type: "speaker.who" }
  // "Is there a Wolves game tonight?", "did the Wild win?": a pro or college team's games, scores,
  // standings or TV channel (lib/voiceGames.ts). The AI step looks `question` up online without
  // asking the model first (runVoiceAi's lookupFirst), since the family calendar rarely lists those games.
  | { type: "sports.lookup"; question: string }
  // person: whose fantasy team was asked about ("Liam" in "how's Liam's team doing"), for topic "fantasy",
  // or whose chore points ("how many points does Emma have"), for topic "points".
  | { type: "read"; topic: ReadTopic; mealType: MealType | null; person?: string | null; day?: "today" | "tomorrow"; place?: ThermostatPlace }
  // Music: only playback on the household's Spotify speakers (lib/kioskMusic.ts).
  | { type: "music.control"; command: MusicControl; speaker: string | null }
  | { type: "music.volume"; change: "up" | "down" | "set"; percent: number | null; speaker: string | null }
  // One of the household's playlists if the name matches one, otherwise the best Spotify search result.
  // `shuffle`: "shuffle Holden's playlist": the songs in a random order, with shuffle left on.
  | { type: "music.playlist"; name: string; speaker: string | null; prefer: MusicKind | null; shuffle?: boolean }
  | { type: "music.status" }
  // "Shuffle" / "stop shuffling": Spotify's shuffle for what's playing (playback state only).
  | { type: "music.shuffle"; on: boolean }
  // "Repeat this song" / "repeat all" / "stop repeating": repeat for what's playing (playback state only).
  | { type: "music.repeat"; mode: "off" | "all" | "one" }
  // "Play more like this": more by whoever is playing now.
  | { type: "music.more" }
  // "Turn it off in 20 minutes": the screen pauses the music then (a sleep timer; it runs on the screen, like timers).
  | { type: "music.sleep"; seconds: number }
  // Only from the AI (lib/voiceAi.ts): a short spoken answer, about the
  // household's own day or (if a parent allows it) a simple general question.
  | { type: "answer"; reply: string; general: boolean }
  // Nothing happens; `reply` says why.
  | { type: "refused"; reply: string }
  | { type: "not_understood"; reply: string };

export interface VoiceContext {
  /** The screen's wall-clock time, "HH:MM". Needed for "in 20 minutes" and for guessing am/pm. */
  localTime?: string | null;
  /** The screen's day of the week today, 0 = Sunday. Needed for "on Friday". */
  weekday?: number | null;
  /** The household's Sonos room names, when Sonos is connected; "add the kitchen" only means something with these. */
  roomNames?: string[];
  /** The Ring cameras a parent allowed on the wall screen; "show me the sport court" only means something with these. */
  cameras?: VoiceCamera[];
  /** The camera this screen showed in the last few minutes (its key), for "show it again". */
  lastCameraKey?: string | null;
  /**
   * The screen's timers, as it sent them: "turn it off" stops one that's
   * ringing, and "cancel the cookies" (no word "timer") counts only when it
   * names one that's running.
   */
  timers?: ContextTimer[];
  /**
   * Heard in the seconds after a reply, without the name: it may be talk in
   * the kitchen. Then a bare "we need milk" isn't taken as a grocery ask
   * (the AI decides); "add milk to the list" still is.
   */
  followUp?: boolean;
  /**
   * The household's family members' names (pets too), so "remind Dad to pick
   * up Daphne" stays a reminder while "remind Dad to pick up eggs" is a
   * grocery ask, and "buy Takis for Holden" is Holden's ask. Without them,
   * a bare "get X" is never taken as groceries.
   */
  familyNames?: string[];
  /** Which of those are pets: never who's asking ("buy food for Biscuit" is food for Biscuit). */
  petNames?: string[];
  /** The household's robot vacuums and their rooms, when one is connected: "vacuum the kitchen" only means something with these. */
  vacuums?: VoiceVacuum[];
  /** Spotify speakers and other music places (Sonos rooms are `roomNames`): a vacuum named like one is only "the vacuum". */
  placeNames?: string[];
  /** The household's Sports news teams (Settings → Wall screen), for game questions; the default Minnesota teams when not given. */
  sportsTeams?: SportsTeam[];
}

export interface ContextTimer { label: string; number?: number; ringing: boolean }

export const NOT_ALLOWED_REPLY = "Sorry, I can't do that from the wall screen. You can do it in the HomeHub app.";
// Short on purpose (the family's survey, 2026-12-15: "fussier than Alexa"). One example at most,
// and only when what was heard sounded like a question (notUnderstoodReply).
export const NOT_UNDERSTOOD_REPLY = "Sorry, I didn't catch that.";
export const NOT_UNDERSTOOD_QUESTION_REPLY = "Sorry, I didn't catch that. Try asking like \"what's for dinner?\"";

/** The "didn't get that" line for what was heard: the short one, or with one example for a question. */
export function notUnderstoodReply(said: string): string {
  const text = normalizeTranscript(said);
  const question = /\?\s*$/.test(said.trim()) || /^(what|what's|whats|when|where|who|who's|whos|why|how|how's|hows|is|are|do|does|did|can|could|will|would|should|which)\b/.test(text);
  return question ? NOT_UNDERSTOOD_QUESTION_REPLY : NOT_UNDERSTOOD_REPLY;
}

export const ONE_AT_A_TIME_REPLY = "One thing at a time, please. Ask me again with just one request.";
export const MUSIC_ACCOUNT_REPLY = "From the wall screen I can only play and control music. Saving songs or changing playlists happens in Spotify.";

// ---------------------------------------------------------------------------
// Text clean-up

const NUMBER_WORDS: Record<string, number> = {
  zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9,
  ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16,
  seventeen: 17, eighteen: 18, nineteen: 19,
};
const TENS_WORDS: Record<string, number> = {
  twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90,
};

/** "twenty five" → "25", "three thirty" → "3 30". Leaves "for", "to" and "a" alone. */
export function numbersToDigits(text: string): string {
  const words = text.split(" ");
  const out: string[] = [];
  for (let i = 0; i < words.length; i++) {
    const word = words[i];
    if (word in TENS_WORDS) {
      const next = words[i + 1];
      const unit = next !== undefined ? NUMBER_WORDS[next] : undefined;
      if (unit !== undefined && unit >= 1 && unit <= 9) {
        out.push(String(TENS_WORDS[word] + unit));
        i++;
      } else {
        out.push(String(TENS_WORDS[word]));
      }
    } else if (word in NUMBER_WORDS) {
      out.push(String(NUMBER_WORDS[word]));
    } else {
      out.push(word);
    }
  }
  return out.join(" ");
}

/** Lower-case, spell-out-free, punctuation-free text with wake words and "please" removed. */
export function normalizeTranscript(raw: string): string {
  let text = raw.toLowerCase().slice(0, VOICE_TEXT_MAX);
  text = text.replace(/[’‘]/g, "'");
  text = text.replace(/\b([ap])\.\s?m\.?/g, "$1m");
  text = text.replace(/\b([ap]) m\b/g, "$1m");
  text = text.replace(/-/g, " ");
  // Keep ":" inside times like 3:30 and "'" inside words; drop everything else.
  text = text.replace(/(\d):(\d)/g, "$1\u0000$2").replace(/[^a-z0-9'\u0000\s.]/g, " ").replace(/\u0000/g, ":");
  text = text.replace(/(\d)\.(\d)/g, "$1\u0000$2").replace(/\./g, " ").replace(/\u0000/g, ".");
  text = text.replace(/\s+/g, " ").trim();
  text = numbersToDigits(text);
  // Things people say around a command that don't change it.
  const fillers = [
    /^(hey |ok |okay |hi )?(home ?hub|alexa|computer)\b ?/,
    /^(um+|uh+|so|ok|okay|hey|please|and)\b ?/,
    /^(can|could|would|will) you (please )?/,
    /^(i want you to|i'd like you to|i need you to|i want to|i'd like to|i need to|let's|lets) /,
    /^please /,
  ];
  for (let pass = 0; pass < 3; pass++) {
    for (const filler of fillers) text = text.replace(filler, "");
  }
  text = text.replace(/ (please|thanks|thank you)$/, "").replace(/ (please|thanks|thank you)$/, "");
  return text.trim();
}

// ---------------------------------------------------------------------------
// Questions. A question about the world ("how did John D. Rockefeller die",
// "who sings Let It Go", "how many stars are on the flag") is never one of the
// screen's actions or fixed read-outs: the free patterns below skip these
// shapes, so they reach the AI step, which answers from what it knows
// (test:voice-questions has 400+ of them, 2026-12-22).

/** Words a kid starts with that don't change the question: "like, who sings…", "wait, what's a…". */
const QUESTION_LEAD = /^(?:(?:like|well|wait|oh|hmm+|actually|so|um+|uh+|ok|okay|hey|and|but|i wonder|i was wondering|i have a question|quick question|question) )+/;
/** A question word first ("who", "what's", "how"), never "how about" / "what about", which suggest something. */
const WH_START = /^(?:who|who's|whos|whom|whose|what|what's|whats|when|when's|whens|where|where's|wheres|why|how|how's|hows|which|in what|in which)\b(?! about\b)/;
/** A question's helping verb first: "do fish sleep", "is Pluto a planet", "can dogs eat grapes". */
const AUX_START = /^(?:do|does|did|didn't|don't|doesn't|is|isn't|are|aren't|was|wasn't|were|weren't|can|could|will|would|should|has|have|had|am)\b/;

function questionBody(text: string): string {
  return text.replace(QUESTION_LEAD, "");
}

/** Starts with a question word: "who…", "how…", "what's…". */
function whQuestion(text: string): boolean {
  return WH_START.test(questionBody(text));
}

/** Asks whether something already happened: "did you set a timer…", "(wait,) did Holden feed the dog". Never a request to do it. */
const PAST_START = /^(?:did|didn't|didnt|have (?:you|we|i|they)|haven't|hasn't|has|had|was|wasn't|were|weren't)\b/;
function asksAboutPast(text: string): boolean {
  return PAST_START.test(questionBody(text));
}

/** Starts with a question word or a question's helping verb ("do…", "is…", "can…"). */
function asksQuestion(text: string): boolean {
  const body = questionBody(text);
  return WH_START.test(body) || AUX_START.test(body);
}

/**
 * Asking what something is or means: "what is a tornado watch", "what does
 * fantasy mean", "what's the difference between a frog and a toad". Never a
 * command or a fixed read-out, whatever words it uses.
 */
const DEFINITION = /^(?:what is|what's|whats|what are) (?:a|an) (?!(?:good|best|better|great|fair|nice|easy|fun|quick|smart|safe|right|way|amount|lot|little|bit)\b)[a-z]|^what (?:does|do|did) .+ (?:mean|stand for)$|^(?:(?:what is|what's|whats|tell me|explain)(?: the)? )?difference between\b|^(?:define|definition of|meaning of)\b|^(?:what is|what's|whats) the (?:meaning|definition) of\b/;

// ---------------------------------------------------------------------------
// Durations ("10 minutes", "an hour and a half", "1 hour 30 minutes")

const UNIT_SECONDS: Array<[RegExp, number]> = [
  [/^(hours?|hrs?|h)$/, 3600],
  [/^(minutes?|mins?|m)$/, 60],
  [/^(seconds?|secs?|s)$/, 1],
];

function unitSeconds(word: string): number | null {
  for (const [pattern, seconds] of UNIT_SECONDS) if (pattern.test(word)) return seconds;
  return null;
}

const DURATION_PATTERN = new RegExp(
  String.raw`(?:\b(?:\d+(?:\.\d+)?|a|an|a couple of|a couple|a few|half an?|half a)\s*(?:hours?|hrs?|minutes?|mins?|seconds?|secs?)\b(?:\s*and a half)?(?:\s*(?:and|,)?\s*)?)+`,
  "g",
);

/** Finds a duration in the text. Returns its length and the exact words used, so they can be removed. */
export function parseDuration(text: string): { seconds: number; matched: string } | null {
  const candidates = text.match(DURATION_PATTERN);
  if (!candidates) return null;
  const matched = candidates.map(match => match.trim()).sort((a, b) => b.length - a.length)[0];
  let seconds = 0;
  const parts = matched.matchAll(
    /(\d+(?:\.\d+)?|a couple of|a couple|a few|half an?|half a|an|a)\s*(hours?|hrs?|minutes?|mins?|seconds?|secs?)\b(\s*and a half)?/g,
  );
  for (const part of parts) {
    const unit = unitSeconds(part[2]);
    if (unit === null) continue;
    const amountWord = part[1];
    let amount: number;
    if (/^half/.test(amountWord)) amount = 0.5;
    else if (amountWord === "a" || amountWord === "an") amount = 1;
    else if (amountWord.startsWith("a couple")) amount = 2;
    else if (amountWord === "a few") amount = 3;
    else amount = Number(amountWord);
    if (part[3]) amount += 0.5;
    seconds += amount * unit;
  }
  seconds = Math.round(seconds);
  if (!Number.isFinite(seconds) || seconds <= 0) return null;
  return { seconds, matched };
}

/** "1 hour 30 minutes", "5 minutes", "45 seconds" for speaking. */
export function describeDuration(totalSeconds: number): string {
  const seconds = Math.max(0, Math.round(totalSeconds));
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const rest = seconds % 60;
  const parts: string[] = [];
  if (hours) parts.push(`${hours} ${hours === 1 ? "hour" : "hours"}`);
  if (minutes) parts.push(`${minutes} ${minutes === 1 ? "minute" : "minutes"}`);
  if (rest && hours === 0) parts.push(`${rest} ${rest === 1 ? "second" : "seconds"}`);
  if (parts.length === 0) return "0 seconds";
  return parts.length === 1 ? parts[0] : `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}`;
}

// ---------------------------------------------------------------------------
// Clock times ("at 3:30 pm", "at 7 in the morning", "at noon")

function toMinutes(time: string): number | null {
  const match = /^(\d{1,2}):(\d{2})$/.exec(time);
  if (!match) return null;
  return Number(match[1]) * 60 + Number(match[2]);
}

function formatHHMM(minutes: number): string {
  const h = Math.floor(minutes / 60) % 24;
  const m = minutes % 60;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
}

/** "19:30" → "7:30 PM", for speaking. */
export function speakTime(time: string): string {
  const minutes = toMinutes(time);
  if (minutes === null) return time;
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  if (h === 12 && m === 0) return "noon";
  if (h === 0 && m === 0) return "midnight";
  const hour12 = h % 12 === 0 ? 12 : h % 12;
  return `${hour12}${m ? `:${String(m).padStart(2, "0")}` : ""} ${h < 12 ? "AM" : "PM"}`;
}

const CLOCK_PATTERN = /\b(?:at|for|by) (?:(noon|midday|midnight)|(\d{1,2})(?::(\d{2})| (\d{2})(?! (?:minutes?|mins?|hours?|seconds?)))?(?: ?(am|pm|o'?clock|in the morning|in the afternoon|in the evening|at night|tonight))?)(?=\s|$)/;

interface ClockTime {
  matched: string;
  hour: number;
  minute: number;
  /** "am"/"pm" when the speaker said so, otherwise null. */
  meridiem: "am" | "pm" | null;
}

function findClockTime(text: string): ClockTime | null {
  for (const match of text.matchAll(new RegExp(CLOCK_PATTERN.source, "g"))) {
    const clock = readClockMatch(match);
    if (clock) return clock;
  }
  return null;
}

function readClockMatch(match: RegExpExecArray | RegExpMatchArray): ClockTime | null {
  if (match[1]) {
    return { matched: match[0], hour: match[1] === "midnight" ? 0 : 12, minute: 0, meridiem: match[1] === "midnight" ? "am" : "pm" };
  }
  const hour = Number(match[2]);
  const minute = Number(match[3] ?? match[4] ?? 0);
  if (hour > 23 || minute > 59) return null;
  const suffix = match[5] ?? "";
  let meridiem: "am" | "pm" | null = null;
  if (suffix === "am" || suffix === "in the morning") meridiem = "am";
  else if (suffix === "pm" || /afternoon|evening|night|tonight/.test(suffix)) meridiem = "pm";
  if (hour > 12 || hour === 0) meridiem = null; // already 24-hour
  // "for 5" without am/pm is more likely a quantity than a time.
  if (match[0].startsWith("for ") && !suffix && match[3] === undefined) return null;
  return { matched: match[0], hour, minute, meridiem };
}

/** Turns a spoken clock time into "HH:MM", guessing am/pm when it wasn't said. */
function resolveClockTime(clock: ClockTime, day: "today" | "tomorrow", nowMinutes: number | null, saidTonight: boolean): string {
  let hour = clock.hour;
  if (clock.meridiem === "pm" && hour < 12) hour += 12;
  else if (clock.meridiem === "am" && hour === 12) hour = 0;
  else if (clock.meridiem === null && hour >= 1 && hour <= 12) {
    const morning = (hour % 12) * 60 + clock.minute;
    const afternoon = morning + 12 * 60;
    if (saidTonight) hour = hour === 12 ? 12 : hour + 12;
    else if (day === "today" && nowMinutes !== null) {
      // The next time it'll be that o'clock today.
      hour = morning > nowMinutes ? hour % 12 : afternoon > nowMinutes ? (hour % 12) + 12 : hour % 12;
    } else {
      // Tomorrow, or no clock to go by: 7–11 is morning, 12 is noon, 1–6 is afternoon.
      hour = hour >= 7 && hour <= 11 ? hour : hour === 12 ? 12 : hour + 12;
    }
  }
  return formatHHMM((hour % 24) * 60 + clock.minute);
}

// ---------------------------------------------------------------------------
// Coloring pages. Saying "coloring page" (or sheet/picture) is the cue; the
// subject is whatever follows "of" / "with" ("a coloring page of a dragon"),
// or comes before the cue ("make a dragon coloring page"). Nothing is drawn
// here: the screen asks the coloring route, which checks the words, the
// household's setting and the limits (lib/coloringPages.ts).

export const COLORING_SUBJECT_SAID_MAX = 60;
export const COLORING_HELP_REPLY = "Say what to draw, like \"make a coloring page of a dragon playing hockey\".";
const COLORING_CUE = String.raw`colou?ring (?:page|sheet|picture)s?`;
const COLORING_AFTER = new RegExp(String.raw`\b${COLORING_CUE} (?:of|with|about|showing) (.+)$`);
const COLORING_BEFORE = new RegExp(String.raw`^(?:(?:please |can you |could you |will you |i want (?:you to )?|let's )?(?:make|draw|print|create|give|get|do)(?: me| us)? )?(?:an? |some )?(.+?) ${COLORING_CUE}(?: please)?$`);

function parseColoring(text: string): VoiceAction | null {
  if (!new RegExp(String.raw`\b${COLORING_CUE}\b`).test(text)) return null;
  // "Where can I print a coloring page?", "how do I make a coloring page?", "did you make a coloring page?": asking about them, not for one.
  if (whQuestion(text) || asksAboutPast(text)) return null;
  const said = COLORING_AFTER.exec(text)?.[1] ?? COLORING_BEFORE.exec(text)?.[1] ?? null;
  const subject = said?.replace(/ please$/, "").trim() ?? "";
  // "Make a coloring page", "a coloring page of something": nothing to draw yet.
  if (!subject || /^(?:(?:a|an|the|some|me|us|my|our|new|another|it|that|this|something|anything|one|make|print|draw)\b ?)+$/.test(subject)) {
    return { type: "refused", reply: COLORING_HELP_REPLY };
  }
  if (subject.length > COLORING_SUBJECT_SAID_MAX) {
    return { type: "refused", reply: "That's a lot for one picture. Say it in a few words." };
  }
  return { type: "coloring.make", subject };
}

// ---------------------------------------------------------------------------
// Grocery asks. The wall screen never changes a grocery list: an ask waits
// for a parent to add or decline it in the app (lib/kidScreenRequests.ts),
// the same as a kid's typed one. Kids say it loosely (the owner's ask,
// 2026-12-17, after "add a reminder for Emily to add skinny popcorn to the
// list" was refused), so all of these count, by pattern only:
// - "add X to the list" (the/our/my/Mom's list, grocery or shopping list,
//   "the shopping"), "put X on the list", "buy X", "get X at the store",
//   "I want X from the store", "Holden wants X on the list";
// - "we need X", "we're out of X", "there's no more X", "can we get X", but
//   not in a follow-up, where that may be talk in the kitchen (the AI then
//   decides, and it has a tool for it);
// - any of those after "remind Mom to…", "a reminder for Emily to…" (only
//   with no time said: with a time it's a reminder), "tell Dad (that)…",
//   "ask Mom to…", "let Mom know…", "Holden says…", or "next time you go to
//   the store, get X"; told to someone, also a bare "get/pick up X" unless
//   it fetches a person, a pet or someone's things ("pick up Daphne").
// Who's asking is a family member only when it's who wants it ("for Holden",
// "Holden wants…", "Holden says…"). The one told or reminded is who'd act on
// it, so the ask is filed as from "Wall screen", like one with no name.

export const GROCERY_ASK_MAX = 60;
export const GROCERY_HELP_REPLY = "I can't change the grocery list from here, but I can ask a parent. Say it like \"add milk to the grocery list\".";
// Answered with just a name in the follow-up listen (answerToWhosAsking in lib/voiceConversation.ts).
export const GROCERY_WHO_REPLY = "Who's asking? Just say your name.";
export const GROCERY_WHAT_REPLY = "What should I ask for? Say it like \"add milk to the grocery list for Sam\".";
export const GROCERY_TOO_LONG_REPLY = "That's a lot for one ask. Ask for one thing at a time, in a few words.";

// "the list", "our list", "Mom's list", "the grocery list", "the shopping", "groceries". Never "the to do list" or a playlist.
const LIST = String.raw`(?:(?:the|our|my|your|a|[a-z]+'s) )?(?:(?:grocery|groceries|shopping|food) )?list|(?:the )?(?:grocery|groceries|shopping)`;
const STORE = String.raw`(?:the )?(?:grocery store|store|supermarket|market|grocery|groceries)`;
// Who's told or reminded: "mom", "my dad", "mom and dad", "emily".
const TOLD = String.raw`(?:(?:my|the|our) )?[a-z']+(?: and (?:(?:my|the|our) )?[a-z']+)?`;
const GET = String.raw`(?:get|grab|pick up|bring home|bring)`;
const TRIP = String.raw`(?:next time|when|whenever|if) (?:you|someone|somebody|anyone|mom|dad|you guys|we|they) (?:go|goes|are going|is going|stop|stops)(?: to| at| by)? (?:${STORE}|shopping|grocery shopping)(?: next)?`;

/** Words that are never "who's asking": the speaker, a parent who'd buy it, or what it's for. */
const NOT_ASKER = new Set([
  "i", "me", "my", "mine", "we", "our", "us", "myself", "everyone", "everybody", "all", "you",
  "mom", "dad", "mommy", "daddy", "mama", "papa", "mother", "father", "parents", "grownups",
  "breakfast", "lunch", "lunches", "dinner", "supper", "snack", "snacks", "dessert", "school", "today", "tonight", "tomorrow",
  "later", "now", "home", "house", "party", "baking", "cooking", "christmas", "thanksgiving", "halloween", "easter", "birthday",
  "weekend", "morning", "camping", "cabin", "sleepover", "him", "her", "them", "it", "that", "this",
]);
const PARENT_OR_SELF = /^(?:i|me|myself|us|we|everyone|everybody|all of us|the family|the house|mom|dad|mommy|daddy|mama|papa|mother|father|parents|grownups|my (?:mom|dad|parents))$/;
/** Not something to buy, whatever the shape: "we need to leave", "we're out of time", "can we get going". */
const NOT_AN_ITEM = /^(?:to|you|him|her|me|us|them)\b|\b(?:timers?|reminders?|minutes?|hours?|seconds?|time|help|music|songs?|playlists?|volume|stars?|points?|chores?|money|dollars?|allowance|cash|a break|room|space|here|there|ride|weather|calendar|camera|coloring|order)\b|^(?:going|ready|started|home|outside|inside|dressed|moving|out|back|up|down|done|lost|together|along|it|that|this|them|those|these|dog|puppy|cat|kitten|pet|hamster|bunny|horse|pony|sleepover|playdate|movie|school|homework)$/;
const VAGUE_ITEM = /^(?:it|that|this|them|those|these|something|stuff|things?|everything|anything|some|more|one|any)$/;

/** The household's first names, lowercased; null when the screen didn't say. */
type Family = Set<string> | null;

function familySet(names: string[] | undefined): Family {
  if (!names) return null;
  return new Set(names.map(name => name.trim().toLowerCase().split(/\s+/)[0] ?? "").filter(Boolean));
}

// Who or what "get"/"pick up" means when it isn't shopping: people, pets,
// someone's things, things that aren't bought at a store.
const NOT_SHOPPING_OBJECT = /^(?:(?:the|a|an|some) )?(?:kids?|children|boys|girls|baby|babies|brother|sister|son|daughter|grandma|grandpa|grandparents|nana|papa|granny|friends?|cousins?|neighbors?|dog|dogs|cat|cats|puppy|him|her|them|me|us|everyone|everybody|mom|dad|mail|packages?|car|truck|keys|laundry|dry cleaning|prescriptions?|haircut|gas|tickets?|homework|lunch ?box|backpack|coat|jacket|shoes|boots)\b/;

/**
 * "pick up Daphne", "get Holden from practice", "get his library book",
 * "pick up the mail": who or what a parent fetches, not something to buy.
 */
function fetchesSomeoneOrSomething(object: string, family: Set<string>): boolean {
  if (/\b(?:from|at|after|before|on the way)\b/.test(object)) return true;
  if (/^(?:his|her|my|your|their|our|[a-z]+'s) /.test(object)) return true;
  if (NOT_SHOPPING_OBJECT.test(object)) return true;
  const first = object.replace(/^(?:the|a|an|some) /, "").split(" ")[0] ?? "";
  return family.has(first.replace(/'s$/, ""));
}

interface GroceryFound {
  item: string;
  /** Who's asking, as said ("holden"), or null. */
  person: string | null;
  /** The words named a list or a store, or asked outright ("buy …"): a vague item gets "what should I ask for?" rather than nothing. */
  explicit: boolean;
  /**
   * A list or a store was named ("… to the list", "… from the store"): then a
   * trailing "for Holden" is who's asking, as in "add Takis to the grocery
   * list for Holden". Otherwise it stays part of the item ("sprinkles for
   * cupcakes"), so a word that isn't anyone's name never makes it ask "Who's asking?".
   */
  listed: boolean;
}

/**
 * The item as said, without fillers ("some more popcorn please" → "popcorn"),
 * and who's asking from a trailing "for Holden" when a list or store was
 * named or Holden is one of the family ("buy Takis for Holden"). "For the
 * dog", "for dinner" stay part of the item; "for me" and "for Mom" are dropped.
 */
function groceryItem(raw: string, person: string | null, explicit: boolean, listed = false, family: Family = null): GroceryFound {
  let item = raw.trim();
  let asker = person;
  for (let pass = 0; pass < 3; pass++) {
    item = item
      .replace(/\s+(?:please|too|also|as well|again|soon|right now|now|next time|asap)$/, "")
      .replace(/\s+(?:for )?(?:today|tonight|tomorrow|this week|the weekend|this weekend)$/, "")
      .replace(new RegExp(String.raw`\s+(?:(?:from|at|for) ${STORE}|(?:on|to|onto) (?:${LIST}))$`), "")
      .trim();
  }
  const forTail = /^(.+?) for ((?:the |my |our |a |his |her |their )?[a-z']+(?: [a-z']+){0,2})$/.exec(item);
  if (forTail) {
    const tail = forTail[2].replace(/'s$/, "");
    if (PARENT_OR_SELF.test(tail)) item = forTail[1];
    else if ((listed || family?.has(tail)) && !asker && /^[a-z']+$/.test(tail) && !NOT_ASKER.has(tail)) {
      asker = tail;
      item = forTail[1];
    }
  }
  item = item.replace(/^(?:(?:some|more|any|a few|a|an|the|another|extra|me|us)\s+)+/, "").trim();
  const said = asker?.replace(/'s$/, "") ?? null;
  return { item, person: said && !NOT_ASKER.has(said) ? said : null, explicit, listed };
}

/**
 * How a grocery clause was said, which decides the shapes that count:
 * - `plain`: on its own ("add popcorn to the list", "buy popcorn", "we need milk");
 * - `told`: for someone else to do ("remind Mom to…", "tell Dad…", "Daphne
 *   says…", "next time you go to the store…"), so a bare "add popcorn" or
 *   "get more milk" counts too;
 * - `self`: a reminder for me or no one ("remind me to…", "set a reminder
 *   to…"): only with a list or a store said, or a plain "we're out of milk",
 *   so "remind me to buy a present" stays a reminder.
 */
type GroceryMode = "plain" | "told" | "self";

/**
 * The grocery part of what was said: "add X to the list", "buy X", "we need
 * X"… `loose`: not a follow-up, so the shapes that are only statements ("we
 * need X", "can we get X") count on their own.
 */
function groceryClause(clause: string, mode: GroceryMode, options: { loose: boolean; storeTrip?: boolean; family?: Family }): GroceryFound | null {
  const { loose } = options;
  const family = options.family ?? null;
  const told = mode === "told";
  // Statements ("we need milk") count when said to someone, in a reminder, or not in a follow-up.
  const statements = mode !== "plain" || loose;
  let m: RegExpExecArray | null;
  // "add skinny popcorn to the list (for holden)", "put milk on our shopping list", "write down eggs on the list"
  if ((m = new RegExp(String.raw`^(?:add|put|write|stick) (?:down )?(.+?) (?:to|on|onto|in|into) (?:${LIST})(?: for (.+))?$`).exec(clause))) {
    return groceryItem(m[2] ? `${m[1]} for ${m[2]}` : m[1], null, true, true, family);
  }
  // "put on the list popcorn"
  if ((m = new RegExp(String.raw`^(?:add|put|write) (?:to|on|onto) (?:${LIST}) (.+)$`).exec(clause))) return groceryItem(m[1], null, true, true, family);
  // "get popcorn at the store", "buy milk at the store", "pick up milk from the store", "pick milk up at the store"
  if ((m = new RegExp(String.raw`^(?:${GET}|buy) (.+?) (?:up )?(?:at|from|on the way home from) ${STORE}$`).exec(clause))) return groceryItem(m[1], null, true, true, family);
  if ((m = new RegExp(String.raw`^pick (.+?) up (?:at|from) ${STORE}$`).exec(clause))) return groceryItem(m[1], null, true, true, family);
  // "buy skinny popcorn", "buy me some takis"
  if (mode !== "self" && (m = /^(?:buy|purchase) (.+)$/.exec(clause))) return groceryItem(m[1], null, true, false, family);
  // "next time you go to the store, get popcorn": the store is already said.
  if (options.storeTrip && (m = new RegExp(String.raw`^${GET} (.+)$`).exec(clause))) return groceryItem(m[1], null, true, false, family);
  // Told to someone: "remind mom to add popcorn", "tell dad to get more milk".
  if (told && (m = /^add (.+)$/.exec(clause)) && !/ (?:to|on|onto|in|into) /.test(m[1])) return groceryItem(m[1], null, true, false, family);
  if (told && (m = new RegExp(String.raw`^${GET} (?:some )?more (.+)$`).exec(clause))) return groceryItem(m[1], null, true, false, family);
  // "remind Mom to get milk", "tell Dad to pick up eggs": shopping, unless it's
  // fetching someone or something ("pick up Daphne", "get Holden from practice",
  // "get his library book", "pick up the mail"). Only when the family's names are known.
  if (told && family && (m = new RegExp(String.raw`^${GET} (.+)$`).exec(clause)) && !fetchesSomeoneOrSomething(m[1], family)) {
    return groceryItem(m[1], null, true, false, family);
  }
  // "holden wants takis on the list / from the store"
  if ((m = new RegExp(String.raw`^([a-z']+) (?:wants|needs|would like|asked for|is asking for|asks for) (.+?) (?:on|from|added to|to|at) (?:${LIST}|${STORE})$`).exec(clause))) {
    return groceryItem(m[2], m[1], true, true, family);
  }
  // "i want takis from the store", "we'd like grapes on the list", "i need cereal from the store"
  if ((m = new RegExp(String.raw`^(?:i|we) (?:really |still |also )?(?:want|would like|'d like|need|needs) (.+?) (?:(?:from|at) ${STORE}|(?:on|added to|to) (?:${LIST}))$`).exec(clause))) {
    return groceryItem(m[1], null, true, true, family);
  }
  // "we need popcorn", "we need to get milk", "we need more eggs"
  if (statements && (m = /^we (?:really |still |also )?(?:need to get|need to buy|need more|gotta get|have to get|should get|should buy|needs|need) (.+)$/.exec(clause))) {
    return groceryItem(m[1], null, false, false, family);
  }
  // "we're out of popcorn", "we ran out of milk", "out of eggs", "we're running low on bread"
  if (statements && (m = /^(?:(?:we're|we are|were|we|we've|we have|we just|we've just|we have just) )?(?:(?:all|almost|nearly|completely|totally|kind of|pretty much) )?(?:out of|run out of|ran out of|running out of|running low on|low on|getting low on) (.+)$/.exec(clause))) {
    return groceryItem(m[1], null, false, false, family);
  }
  // "there's no more popcorn", "there's no milk left", "we don't have any more cereal"
  if (statements && (m = /^(?:there's|there is|there are|theres|we have|we've got|we got) no more (.+?)(?: left)?$|^(?:there's|there is|there are|theres) no (.+?) left$|^we (?:don't|do not) have any (?:more )?(.+?)(?: left)?$/.exec(clause))) {
    return groceryItem(m[1] ?? m[2] ?? m[3], null, false, false, family);
  }
  // "can we get takis", "could we buy popcorn at the store" (not "can we get pizza tonight": that's takeout)
  if ((m = new RegExp(String.raw`^(?:can|could|will|may) we (?:please )?(?:get|buy|grab|pick up) (.+?)( (?:at|from) ${STORE})?$`).exec(clause))
    && (m[2] || (statements && !/\b(?:tonight|for (?:dinner|lunch|breakfast|supper))$/.test(m[1])))) {
    return groceryItem(m[1], null, Boolean(m[2]), Boolean(m[2]), family);
  }
  return null;
}

/** A clock time or "in 20 minutes": then "remind Mom to buy milk" is a reminder, not an ask. */
function saysTime(text: string): boolean {
  return findClockTime(text) !== null || /\bin (?:\d+|a|an|half an?|a couple of|a few) ?(?:hours?|hrs?|minutes?|mins?)\b/.test(text)
    || /\b(?:at|by) (?:noon|midnight|lunch ?time|dinner ?time|bed ?time)\b/.test(text);
}

const SELF_TOLD = /^(?:me|us|myself|ourselves)$/;

/**
 * Never taken as a name or greeting in front of an ask: "don't add milk to the
 * list" isn't one, and neither is a question's first word ("will we need
 * sunscreen at the beach" isn't "Will, we need sunscreen").
 */
const NOT_A_VOCATIVE = /^(?:don't|dont|do|does|did|didn't|never|not|no|stop|cancel|remove|delete|take|undo|who|what|what's|whats|why|how|when|where|which|whose|is|are|was|were|if|can't|cant|won't|wont|will|would|should|could|can|shall|may|might|must|have|has|had|am)$/;

/** A grocery ask from what was said, any of the shapes above, or null. */
function findGroceryAsk(text: string, followUp: boolean, family: Family): GroceryFound | null {
  // "… for Holden" at the end names who's asking when Holden is one of the
  // family, or the rest named a list or store or who wants it ("Holden wants
  // Takis from the store for Holden", after "Who's asking?"); otherwise it's
  // part of the item ("we need sprinkles for cupcakes").
  const forName = /^(.+) for ([a-z']+)$/.exec(text);
  const asker = forName?.[2].replace(/'s$/, "");
  if (forName && asker && !NOT_ASKER.has(asker)) {
    const found = groceryWithLead(forName[1], followUp, family);
    if (found && (found.listed || found.person || family?.has(asker))) return { ...found, person: asker };
  }
  return groceryWithLead(text, followUp, family);
}

function groceryWithLead(text: string, followUp: boolean, family: Family): GroceryFound | null {
  const found = groceryShapes(text, followUp, family);
  if (found) return found;
  // A name or greeting in front ("Homey, add popcorn to the list" when the wake
  // name was heard another way, "Emily, we need popcorn", "hey mom remind…"):
  // the ask is what follows. Whoever is addressed isn't who's asking.
  const lead = /^(?:(?:hey|hi|ok|okay|yo|so|and|um|uh) )?([a-z']+) (?:(?:please|can you|could you|will you|would you) )*(.+)$/.exec(text);
  // A family member called Will or May is still someone to talk to.
  if (!lead || (NOT_A_VOCATIVE.test(lead[1]) && !family?.has(lead[1]))) return null;
  return groceryShapes(lead[2], followUp, family);
}

function groceryShapes(text: string, followUp: boolean, family: Family): GroceryFound | null {
  const loose = !followUp;
  let m: RegExpExecArray | null;
  // "next time you go to the store, get popcorn", "get popcorn next time you go shopping"
  if ((m = new RegExp(String.raw`^${TRIP} (?:can you |could you |please |will you )?(.+)$`).exec(text))) {
    const found = groceryClause(m[1], "told", { loose, storeTrip: true, family });
    if (found) return found;
  }
  if ((m = new RegExp(String.raw`^(.+?) ${TRIP}$`).exec(text))) {
    const found = groceryClause(m[1], "told", { loose, storeTrip: true, family });
    if (found) return found;
  }
  // "remind emily to add skinny popcorn to the list", "add a reminder for emily to …", "remind mom we need milk".
  // With a time said it's a reminder (parseReminder), never an ask.
  const reminder = new RegExp(String.raw`^(?:remind|(?:(?:add|set|make|create|put|write|do|leave) (?:a |an |up a |up an )?)?reminders?(?: for| to)?) (?:(${TOLD}) )?(?:(?:to|that) )?(.+)$`).exec(text);
  if (reminder && !saysTime(text)) {
    const who = reminder[1];
    const found = who && !SELF_TOLD.test(who)
      ? groceryClause(reminder[2], "told", { loose, family })
        // The first word may have been the clause's own ("set a reminder to add popcorn to the list").
        ?? groceryClause(`${who} ${reminder[2]}`, "self", { loose, family })
      : groceryClause(reminder[2], "self", { loose, family });
    if (found) return found;
  }
  // "tell dad we're out of milk", "ask mom to buy popcorn", "let mom know we need eggs"
  if ((m = new RegExp(String.raw`^(?:tell|ask|let) (${TOLD}) (?:know )?(?:(?:that|to) )?(.+)$`).exec(text)) && !/^(?:to|that|we|i|me|us)$/.test(m[1])) {
    const found = groceryClause(m[2], "told", { loose, family });
    if (found) return found;
  }
  // "daphne says to put popcorn on the list", "holden said we need takis": who wants it is who said so.
  // ("Mom says we need milk": filed as from the wall screen, like any ask with no one's name.)
  if ((m = /^([a-z']+) (?:says|said|wants to say) (?:that |to )?(.+)$/.exec(text))) {
    const found = groceryClause(m[2], "told", { loose, family });
    const said = m[1].replace(/'s$/, "");
    if (found) return { ...found, person: found.person ?? (NOT_ASKER.has(said) || ["she", "he", "they"].includes(said) ? null : said) };
  }
  return groceryClause(text, "plain", { loose, family });
}

/**
 * Turns a found ask into the action, or a reply when it can't be one. Null
 * when what was found isn't something to buy after all ("we need to leave").
 */
function groceryAction(found: GroceryFound | null): VoiceAction | null {
  if (!found) return null;
  const item = found.item;
  if (!item || VAGUE_ITEM.test(item)) return found.explicit ? { type: "not_understood", reply: GROCERY_WHAT_REPLY } : null;
  if (NOT_AN_ITEM.test(item)) return null;
  if (item.length > GROCERY_ASK_MAX) return { type: "refused", reply: GROCERY_TOO_LONG_REPLY };
  return { type: "grocery.ask", item, person: found.person };
}

function parseGroceryAsk(text: string, context: VoiceContext = {}): VoiceAction | null {
  const found = findGroceryAsk(text, context.followUp === true, familySet(context.familyNames));
  return groceryAction(withoutPetAsker(found, familySet(context.petNames)));
}

/**
 * A pet is never who's asking: "buy food for Biscuit" and "Biscuit wants
 * treats on the list" are asks from the wall screen for "food for biscuit"
 * and "treats for biscuit".
 */
function withoutPetAsker(found: GroceryFound | null, pets: Family): GroceryFound | null {
  if (!found?.person || !pets?.has(found.person)) return found;
  return { ...found, item: `${found.item} for ${found.person}`, person: null };
}

/**
 * The AI's ask_for_grocery, through the same cleanup and limits as a spoken
 * ask ("some more popcorn" → "popcorn"; nothing vague or not for sale). Null
 * when it isn't something to ask for.
 */
export function groceryAskFromAi(item: string, person: string | null): VoiceAction | null {
  return groceryAction(groceryItem(normalizeTranscript(item), person, true));
}

/**
 * Who a spoken first name means, among the household's own family members.
 * Exact first name (or whole name) only, never a guess: an ask is shown to a
 * parent under this person's name. The same first name twice (a duplicate
 * parent record) is the lowest id.
 */
export function pickAsker<T extends { id: number; name: string; role?: string | null }>(members: T[], person: string | null): T | null {
  const said = (person ?? "").toLowerCase().replace(/[^a-z' ]/g, "").trim();
  if (!said) return null;
  const plain = (name: string) => name.toLowerCase().replace(/[^a-z' ]/g, " ").replace(/\s+/g, " ").trim();
  const matches = members.filter(member => {
    // Never a pet, whatever list a caller passes.
    if (member.role === "pet") return false;
    const name = plain(member.name);
    return name === said || name.split(" ")[0] === said;
  });
  return matches.sort((a, b) => a.id - b.id)[0] ?? null;
}

export function groceryAskReply(item: string, name: string | null): string {
  if (!name) return `Okay, I asked a parent to add ${item}.`;
  return `Okay, I asked a parent to add ${item} for ${name}.`;
}

// ---------------------------------------------------------------------------
// Refusals: things the signed-in app can do but the wall screen must not.

export const CANT_ADD_REPLY = "I can't add that from the wall screen. You can do it in the HomeHub app.";

/** Money talk: the money refusal's words (pay, salary, cards and accounts too). Not "bills": the Buffalo Bills. */
const MONEY_WORDS = /\b(money|allowance|pay|paid|payment|paycheck|paychecks|salary|wallet|cash|dollars?|cents|bank|bank accounts?|account numbers?|credit cards?|debit cards?|mortgage|transfer|reward)\b/;

/**
 * `question`: what a question that matches gets. "ask": it goes on to the
 * reads and the AI ("how does a furnace work", "where can I buy a puppy",
 * "what's a good recipe for cookies": nothing to refuse); "wh": the same, but
 * only for a question word first ("what can I add to my lunch to make it
 * healthy"), so "can we swap dinner" is still refused here; "world": "ask",
 * but only when it isn't about the family's own ("how much is a million
 * dollars", never "how much allowance do I have"). Unmarked ones are refused
 * whatever the shape (locks, doors, codes, settings: KEEP_REFUSED).
 */
const REFUSALS: Array<[RegExp, string, ("ask" | "wh" | "world")?]> = [
  [/\b(grocer(y|ies)|shopping|pantry|inventory)\b/, GROCERY_HELP_REPLY],
  [/\b(recipes?|cookbook)\b/, "I can't change recipes from the wall screen. You can do that in the HomeHub app.", "ask"],
  [/\b(meal plan|meals?|dinner|lunch|breakfast)\b.*\b(add|change|swap|move|remove|delete|replace|make it)\b|\b(add|plan|change|swap|move|remove|delete|replace)\b.*\b(meal plan|meals?|dinner|lunch|breakfast)\b/,
    "I can only read out the meal plan from the wall screen. You can change it in the HomeHub app.", "wh"],
  [/\b(maintenance|furnace|filter)\b/, "I can't change maintenance tasks from the wall screen. You can do that in the HomeHub app.", "ask"],
  [MONEY_WORDS, "I can't do anything with money from the wall screen. A parent can do that in the HomeHub app.", "world"],
  // "Order" as a verb only: "order pizza", "we should order more", never "list the presidents in order".
  [/\b(buy|purchase)\b|(?:^|\b(?:to|we|i|you|us|and|then|please|just|should|could|can|will|gonna|wanna|let's|lets) )order\b/, NOT_ALLOWED_REPLY, "wh"],
  [/\b(lock|unlock|door|garage|alarm system|password|sign in|log in|settings?|pair|unpair)\b/, NOT_ALLOWED_REPLY],
  [/\b(delete|remove|erase|clear|wipe|reset|undo|uncheck|cancel|turn off|edit|change|update|rename|move|reschedule|snooze|skip|assign|approve|reject)\b.*\b(chores?|reminders?|calendar|events?|appointments?|tasks?|to ?dos?|lists?)\b/,
    "I can't change or remove that from the wall screen. You can do it in the HomeHub app.", "wh"],
  [/\b(add|create|make|new|schedule)\b.*\b(chores?|events?|appointments?|tasks?|to ?dos?|lists?)\b/, CANT_ADD_REPLY, "wh"],
  [/^(add|put|create|delete|remove|send|text|email|message|call)\b/, NOT_ALLOWED_REPLY],
];

/**
 * The family's own: I/my/we, everyone, the kids, chores and stars; the
 * grown-ups of the house (PARENT_OR_SELF's words plus grandparents, the
 * babysitter and the cleaner); the house's allowance, wallet, account, card,
 * cash or mortgage; who has the most money; or a family member's name.
 * "The babysitter", never "a babysitter" or "babysitters", and not a bare
 * "allowance": "how much do babysitters get paid" and "what's a fair
 * allowance for a ten year old" are about the world. Not "the bills" (the
 * Buffalo Bills) or "the money" ("what's the money in Japan called").
 */
const OUR_OWN = new RegExp([
  String.raw`\b(?:i|i'm|i've|me|my|mine|myself|we|we're|we've|us|our|ours|everyone|everyone's|everybody|everybody's|all of us|the kids|the kids'|chores?|stars?|points?)\b`,
  String.raw`\b(?:mom|mom's|mommy|mommy's|mama|mama's|dad|dad's|daddy|daddy's|papa|papa's|parents|parents'|grownups|grandma|grandma's|grandpa|grandpa's|grandparents|grandparents'|nana|nana's|the family|the family's|the house|the house's)\b`,
  String.raw`\bthe (?:babysitter|babysitter's|sitter|sitter's|nanny|nanny's|cleaner|cleaner's|cleaners|cleaning lady)\b`,
  String.raw`\bthe (?:allowance|allowances|wallet|wallets|bank account|bank accounts|account|accounts|account number|card|credit card|debit card|cash|savings|mortgage)\b`,
  String.raw`\bwho(?:'s| has| is|s)?(?: got)? (?:the )?(?:most|more|less|least) (?:money|cash|dollars|allowance)\b(?!.*\b(?:in the world|in history|ever|on earth|alive|in america)\b)`,
].join("|"));

/** Judged without the lead words, so "I wonder how much money a dentist makes" is about the world. */
function aboutUs(text: string, family: Family): boolean {
  const body = questionBody(text);
  if (OUR_OWN.test(body)) return true;
  if (family === null) return true;
  return body.split(/\s+/).some(word => family.has(word.replace(/'s$/, "")));
}

function refusalFor(text: string, family: Family = null): string | null {
  // Locks, doors, codes, passwords, settings and pairing are refused whatever the shape, and never reach the AI.
  const kept = KEEP_REFUSED.test(text);
  for (const [pattern, reply, question] of REFUSALS) {
    if (!pattern.test(text)) continue;
    if (!kept && question === "ask" && asksQuestion(text)) continue;
    if (!kept && question === "wh" && whQuestion(text)) continue;
    if (!kept && question === "world" && asksQuestion(text) && !aboutUs(text, family)) continue;
    return reply;
  }
  return null;
}

// ---------------------------------------------------------------------------
// Timers

const TIMER_WORD = /\b(timers?|countdown)\b/;

/**
 * A timer's name from what was said ("the pasta", "my cookies one"), and its
 * number when one was said ("pasta 2", "timer 2"). Names are short words only:
 * no digits other than that trailing number.
 */
function timerName(words: string): { label: string | null; number?: number } {
  let text = words
    // "the eggs one" (digits by now): a trailing 1 is the word "one", not a number.
    .replace(/\s1$/, " ")
    .replace(/\b(the|my|a|an|all|of|called|named|labeled|labelled|for|one|ones|timers?|countdown|please|on|thing)\b/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  let number: number | undefined;
  const numbered = /^(.*?)\s*(?:number |#)?([2-9])$/.exec(text);
  if (numbered) { number = Number(numbered[2]); text = numbered[1].trim(); }
  const label = text && text.length <= 40 && !/\d/.test(text) ? text : null;
  if (text && !label) return { label: null };
  return number ? { label, number } : { label };
}

function cleanLabel(words: string): string | null {
  const { label, number } = timerName(words);
  return number ? null : label;
}

const SECONDS_WORD = String.raw`(?:\d+(?:\.\d+)?|a|an|a couple of|a couple|a few|half an?|half a)\s*(?:hours?|hrs?|minutes?|mins?|seconds?|secs?)(?:\s*and a half)?`;

/** True when `name` is a running timer's name ("cookie" for "Cookies", "pasta 2"). */
function namesTimer(name: { label: string | null; number?: number }, timers: ContextTimer[]): boolean {
  if (!name.label) return false;
  const wanted = name.label.toLowerCase().replace(/s$/, "");
  return timers.some(timer => {
    const label = timer.label.toLowerCase().replace(/s$/, "");
    return (label === wanted || label.includes(wanted) || wanted.includes(label)) && (!name.number || (timer.number ?? 1) === name.number);
  });
}

// "How much time is left?" on its own: the screen's timers, even with none running (it says so).
const TIME_LEFT = /^how (?:much|long)(?: more)?(?: time)? (?:is |do (?:we|i|you) have |have (?:we|i) got |(?:we|i)(?:'ve)? got )?(?:left|remaining)(?: (?:on it|on that|on this|on them|now|right now|still|please))*$/;
// With a timer running, these too: "how much longer", "how much time", "what's left".
const TIME_LEFT_ALONE = /^(?:how much longer|how much more time|how much time|how long now|how long left|how much time left|what's left|whats left|what is left|time left)(?: (?:is there|is it|now|right now|still|on it|on that|on this|on them|to go|please))*$/;

// Said while a timer rings: it stops the ringing (only then: otherwise "turn it off" is the music's).
const STOP_RINGING = /^(?:(?:ok|okay|alright|all right|yes|yeah|hey)\s+)*(?:stop|silence|quiet|shush|hush|shut up|enough|that's enough|thats enough|dismiss|off|i'm coming|im coming|i'm here|im here|i got it|we got it|got it|turn (?:it|that|this|the alarm|the timer|the timers|the beeping|the noise) off|turn off(?: the)? (?:alarm|timers?|beeping|noise|ringing)|shut (?:it|that|this) off|switch (?:it|that) off|cancel(?: it| that)?)(?:\s+(?:it|that|now|please|already|the alarm|the timer|the timers|the beeping|the noise|the ringing))*$/;

function parseTimer(text: string, context: VoiceContext): VoiceAction | null {
  const mentionsTimer = TIMER_WORD.test(text);
  const timers = context.timers ?? [];
  const ringing = timers.some(timer => timer.ringing);

  // While one rings: "stop", "turn it off", "okay, I'm coming" stop the ringing (nothing else).
  if (ringing && STOP_RINGING.test(text)) return { type: "timer.cancel", label: null, all: false, ringing: true };

  // Cancel: "cancel the pasta timer", "stop all timers", "stop" (while one rings).
  // With two or more running and none ringing, a bare "stop" is the music's ("stop the timer" still asks which).
  if (timers.length >= 2 && /^(stop|stop it|stop that)$/.test(text)) return { type: "music.control", command: "pause", speaker: null };
  if (/^(stop|silence|quiet|shut up|enough|dismiss)( (it|that|the alarm|the timer|the beeping|the noise))?$/.test(text)) {
    return { type: "timer.cancel", label: null, all: false };
  }

  // Add time: "add 2 minutes to the pasta timer", "give the cookies 5 more minutes", "add a minute".
  // "5 more minutes" reads as "5 minutes more".
  const addText = text.replace(/\b(\d+(?:\.\d+)?|a|an|a few|a couple(?: of)?) more (hours?|hrs?|minutes?|mins?|seconds?|secs?)\b/, "$1 $2 more");
  const addMatch = new RegExp(String.raw`^(?:add|put|add on|put on)\s+(?:another\s+)?(${SECONDS_WORD})(?:\s+more)?(?:\s+(?:to|on|onto)\s+(.+?))?$`).exec(addText);
  const giveMatch = new RegExp(String.raw`^give\s+(.+?)\s+(?:another\s+)?(${SECONDS_WORD})(?:\s+more)?$`).exec(addText);
  const addTo = addMatch ? [addMatch[1], addMatch[2]] : giveMatch ? [giveMatch[2], giveMatch[1]] : null;
  if (addTo) {
    const duration = parseDuration(addTo[0]);
    const target = addTo[1] ?? "";
    const name = timerName(target);
    // Only about a timer: the word "timer", a running timer's name, or nothing more ("add 2 minutes").
    if (duration && (!target.trim() || /\b(it|that|this)\b/.test(target) || TIMER_WORD.test(target) || namesTimer(name, timers))) {
      if (duration.seconds > MAX_TIMER_SECONDS) return { type: "not_understood", reply: "Timers can be up to 24 hours long." };
      return { type: "timer.add", seconds: duration.seconds, label: /^\s*(?:it|that|this)\s*$/.test(target) ? null : name.label, ...(name.number ? { number: name.number } : {}) };
    }
  }

  const cancel = /^(?:cancel|stop|clear|delete|remove|turn off|end|dismiss|kill|reset)\s+(.*?)\b(timers?|countdown)\b(.*)$/.exec(text);
  if (cancel) {
    const all = /\ball\b|\btimers\b|\bevery\b|\bboth\b/.test(cancel[1] + cancel[2]);
    if (all) return { type: "timer.cancel", label: null, all: true };
    const name = timerName(`${cancel[1]} ${cancel[3]}`);
    return { type: "timer.cancel", label: name.label, all: false, ...(name.number ? { number: name.number } : {}) };
  }
  // "Cancel the cookies", "stop the pasta": only when it names a running timer.
  const cancelNamed = /^(?:cancel|stop|clear|delete|remove|turn off|end|dismiss|kill)\s+(.+)$/.exec(text);
  if (cancelNamed && timers.length) {
    const name = timerName(cancelNamed[1]);
    if (namesTimer(name, timers)) return { type: "timer.cancel", label: name.label, all: false, ...(name.number ? { number: name.number } : {}) };
  }

  // Check: "how much time is left", "how long on the pasta timer", "how much longer on the cookies".
  if (/^(how (much|long)|what's left|whats left|what is left|time left|check|is the .*timer)\b/.test(text)
    && (mentionsTimer || /\b(time|left|remaining|longer)\b/.test(text))
    && !/\b(today|tomorrow|calendar|chores?|dinner|weather|school|bus|game)\b/.test(text)) {
    const labelMatch = /\b(?:on|for|in) (?:the |my )?(.+?) (?:timer|countdown)\b/.exec(text) ?? /\b(?:the|my) (.+?) (?:timer|countdown)\b/.exec(text);
    if (labelMatch) {
      const name = timerName(labelMatch[1]);
      return { type: "timer.check", label: name.label, ...(name.number ? { number: name.number } : {}) };
    }
    // No word "timer": "on the pasta" counts when it names a running timer, else it reads them all.
    const loose = /\b(?:on|for|in) (?:the |my )?(.+?)$/.exec(text);
    const name = loose ? timerName(loose[1]) : { label: null };
    if (loose && namesTimer(name, timers)) return { type: "timer.check", label: name.label, ...(name.number ? { number: name.number } : {}) };
    // Otherwise only the plain question, nothing about something else: "how much longer is the movie",
    // "how long is left until summer" and "how much is left if you take 3 from 10" go to the AI (which sees the timers too).
    if (mentionsTimer || (timers.length > 0 && TIME_LEFT_ALONE.test(text)) || TIME_LEFT.test(text)) return { type: "timer.check", label: null };
  }

  // Start: "set a timer for 10 minutes", "10 minute pasta timer", "timer 5 minutes for eggs".
  if (!mentionsTimer) return null;
  // "How do I set a 5 minute timer on my phone?" asks how, and "did you set a timer for 10 minutes?" asks whether: neither sets one.
  if (whQuestion(text) || asksAboutPast(text)) return null;
  const duration = parseDuration(text);
  if (!duration) {
    if (mentionsTimer && /^(set|start|make|create|add|put|begin|timer)\b/.test(text)) {
      return { type: "not_understood", reply: "How long should the timer be? Say something like \"set a timer for 10 minutes\"." };
    }
    return null;
  }
  if (duration.seconds > MAX_TIMER_SECONDS) {
    return { type: "not_understood", reply: "Timers can be up to 24 hours long." };
  }
  // Label: whatever's left once the verb, duration and filler words are gone.
  let rest = text.replace(duration.matched, " ");
  rest = rest.replace(/^(?:please )?(?:set|start|make|create|add|put on|put|begin|give me|count ?down)\b/, " ");
  rest = rest.replace(/\b(?:on|in)\b/g, " ");
  let label: string | null = null;
  const named = /\b(?:called|named|labeled|labelled)\s+(.+)$/.exec(rest);
  if (named) label = cleanLabel(named[1]);
  else {
    const forWhat = /\bfor (?:the |my )?([a-z' ]+?)\s*$/.exec(rest);
    const beforeTimer = /^(?:\s*(?:a|an|the|my)\s+)?([a-z' ]*?)\s*(?:timer|countdown)\b/.exec(rest.trim());
    label = cleanLabel(forWhat?.[1] ?? "") ?? cleanLabel(beforeTimer?.[1] ?? "");
  }
  return { type: "timer.start", seconds: duration.seconds, label };
}

// ---------------------------------------------------------------------------
// Music ("pause", "skip", "turn it up in the kitchen", "play the dinner playlist")

const MUSIC_NOUN = String.raw`(?:the |some |my |this |that )?(?:music|songs?|tracks?|spotify|tunes|playback|playlist|it|this|that)`;
const NOT_A_SPEAKER = /^(\d+(?: percent)?|music|songs?|tracks?|spotify|tunes|it|this|that|repeat|shuffle|loud|full|blast|max|maximum|background|again|now|please)$/;

/** "play music in the kitchen" → speaker "kitchen". */
function splitSpeaker(text: string): { rest: string; speaker: string | null } {
  // "play Kidz Bop everywhere", "… all over the house"
  const everywhere = /^(.+?)\s+(?:everywhere|all over the house|throughout the house)$/.exec(text);
  if (everywhere && !/^(turn|switch|put|carry|keep|go)$/.test(everywhere[1])) return { rest: everywhere[1].trim(), speaker: "everywhere" };
  // The last "in/on …" is the place: "put on some Taylor Swift in the kitchen".
  const match = /^(.+)\s+(?:in|on|through) (?:the )?([a-z0-9' ]+?)(?: speakers?| room| tv)?$/.exec(text);
  if (!match || NOT_A_SPEAKER.test(match[2].trim()) || /^(turn|switch|put|carry|keep|go)$/.test(match[1])) return { rest: text, speaker: null };
  return { rest: match[1].trim(), speaker: match[2].trim() };
}

// Anything that would change the Spotify account is refused outright. "Make" and "create" only with a playlist,
// the library or favorites: "make up a song about dogs" is for the AI. Questions ("do you like Taylor Swift songs",
// "how do you make a song") aren't asks to change anything (musicAccountChange).
const MUSIC_ACCOUNT_CHANGE = /\b(like|love|heart|save|follow|unfollow|add|remove|delete|rename|edit|share|download|subscribe)\b.*\b(songs?|tracks?|playlists?|albums?|artists?|library|podcasts?|episodes?|favou?rites?)\b|\b(create|make)\b.*\b(playlists?|library|favou?rites?)\b|^(like|love|heart|save|favou?rite) (this|it|that)( song| track)?$|\b(spotify) (account|password|plan|premium|subscription|settings?)\b/;

/** What's playing, asked as just that: "what's playing", "who sings this", "what song is this". */
const MUSIC_STATUS = new RegExp(`^(?:${[
  "(?:what's|what is|whats) (?:playing|this song|that song|the song|this track|that track)",
  // A place in the house, not the movies or TV: "what's playing in the kitchen".
  "(?:what's|what is|whats|what song is) playing (?:in|on) (?:the )?(?!(?:movies?|theaters?|theatres?|cinemas?|tv|television|netflix|disney|hulu|youtube|radio|news|town|world|channel)\\b)[a-z']+(?: [a-z']+)?",
  "what song is (?:this|that|playing|on)",
  "what song's playing",
  "(?:who|what band) (?:sings|sang|made|wrote|is singing|is playing|does) (?:this|that|it|this song|that song|this one)",
  "(?:who|what band) is (?:this|that) (?:song|band|singer)",
  "who is (?:this|that) by",
  "(?:who|what band) (?:is singing|is playing)",
  "(?:who's|whos) (?:singing|singing this|singing this song)",
  "what (?:are we|am i) listening to",
].join("|")})(?: (?:now|right now|on spotify|in here|called|by))*$`);

/** A request to change the Spotify account, not a question about music ("do you like this song?" goes to the AI). */
function musicAccountChange(text: string): boolean {
  // "Like, can you sing a song?": the lead word isn't "like this song". Without a question after it, "like this song" is.
  const body = questionBody(text);
  if (!MUSIC_ACCOUNT_CHANGE.test(body !== text && asksQuestion(text) ? body : text)) return false;
  return !whQuestion(text) && !/^(?:do|does|did|are|is) (?:you|they|people|kids)\b/.test(questionBody(text));
}

/** "Turn it off in 20 minutes", "stop the music in an hour", "sleep timer for 30 minutes". */
function parseSleep(text: string): VoiceAction | null {
  const sleep = /^(?:(?:turn|switch) (?:it|the music|this|that|music)(?: off)?|stop (?:it|the music|this|music|playing)|pause (?:it|the music|this|music)|(?:set |start )?(?:a )?sleep timer|music off)\b(?: off)? (?:in|for|after) (.+)$/.exec(text);
  if (!sleep) return null;
  const duration = parseDuration(sleep[1]);
  if (!duration || duration.seconds < 60 || duration.seconds > 4 * 3600) return null;
  return { type: "music.sleep", seconds: Math.round(duration.seconds) };
}

function parseMusic(text: string): VoiceAction | null {
  if (/^(?:(?:play )?(?:more|something|some more|songs|music) (?:like (?:this|that|this song|this one|that song))|more (?:of )?(?:this|that|like this)|play more(?: songs)?(?: (?:by|from) (?:them|this artist|this band|her|him|this singer))?|more (?:songs )?(?:by|from) (?:them|this artist|this band|her|him))$/.test(text)) {
    return { type: "music.more" };
  }
  if (/^(?:shuffle|shuffle (?:it|this|the music|this playlist|these|the songs|songs|on)|turn on shuffle|turn shuffle on|mix it up)$/.test(text)) return { type: "music.shuffle", on: true };
  if (/^(?:stop shuffling|unshuffle|turn off shuffle|turn shuffle off|shuffle off|no shuffle|play (?:it )?in order)$/.test(text)) return { type: "music.shuffle", on: false };
  // Not a bare "repeat" (that's "say it again"): it has to say what.
  if (/^(?:repeat|loop) (?:this|the|that) (?:song|track|one)(?: on repeat)?$|^(?:put|keep|play) (?:this|the|that) (?:song|track) on (?:repeat|loop)$|^repeat one$|^(?:turn on|set) repeat (?:one|song)$|^play (?:this|that|it) again and again$/.test(text)) return { type: "music.repeat", mode: "one" };
  if (/^(?:repeat|loop) (?:all|everything|the playlist|this playlist|the album|this album|the queue)$|^(?:put|keep) (?:it|this|the music|the playlist|this playlist) on (?:repeat|loop)$|^turn (?:on repeat|repeat on)$|^repeat on$/.test(text)) return { type: "music.repeat", mode: "all" };
  if (/^(?:stop repeating|stop looping|turn off repeat|turn repeat off|repeat off|no repeat|no more repeat|don't repeat|dont repeat)(?: (?:this|the|that) (?:song|track|playlist))?$/.test(text)) return { type: "music.repeat", mode: "off" };
  // What's playing here, said as that alone: "who sings Let It Go", "who is playing in the Super Bowl", "what's playing
  // at the movies" and "what's the song from Frozen called" are questions for the AI.
  if (MUSIC_STATUS.test(text)) return { type: "music.status" };

  const { rest, speaker } = splitSpeaker(text);
  const noun = MUSIC_NOUN;
  const exact = (pattern: string) => new RegExp(`^(?:${pattern})$`).test(rest);

  if (exact(String.raw`(?:pause|stop|halt|turn off|switch off|kill)(?: ${noun})?|${noun} (?:off|stop)|pause (?:it|this)(?: for a (?:second|minute))?|turn (?:it|this|that) off`)
    && rest !== "stop" && !(rest === "turn off" && !speaker)) {
    return { type: "music.control", command: "pause", speaker };
  }
  if (exact(String.raw`(?:play|resume|unpause|continue|start|turn on|switch on|keep playing|put on)(?: ${noun})?(?: again| back on)?|(?:resume|start|continue) playing(?: ${noun})?`)) {
    return { type: "music.control", command: "play", speaker };
  }
  if (exact(String.raw`(?:skip|next|skip ahead|skip forward)(?: (?:this|the|to the next|ahead))?(?: (?:song|track|one))?|(?:next|another|different) (?:song|track)|(?:change|switch) (?:the )?(?:song|track)|play (?:the )?next(?: song| track| one| 1)?|next (?:one|1)`)) {
    return { type: "music.control", command: "next", speaker };
  }
  if (exact(String.raw`(?:previous|go back|back|last)(?: (?:a |one ))?(?: (?:song|track|one))?|(?:play|go to) (?:the )?(?:previous|last)(?: (?:song|track|one))?|(?:replay|restart) (?:this|the) (?:song|track)`)) {
    return { type: "music.control", command: "previous", speaker };
  }

  const amount = String.raw`(?: (?:a |just a )?(?:little|bit|little bit|touch|notch|lot|lot more|lot less))?`;
  const up = String.raw`turn (?:it|the music|the volume|this|that|the sound) up|turn up (?:the )?(?:music|volume|sound|it)|(?:volume|sound) up|louder|(?:make it |a bit |a little )?louder|(?:raise|increase|boost) (?:the )?volume|crank it(?: up)?|pump it up`;
  const down = String.raw`turn (?:it|the music|the volume|this|that|the sound) down|turn down (?:the )?(?:music|volume|sound|it)|(?:volume|sound) down|(?:make it |a bit |a little )?(?:quieter|softer)|quieter|softer|(?:lower|decrease|reduce) (?:the )?volume|not so loud|too loud`;
  if (new RegExp(`^(?:${up})${amount}(?: please)?$`).test(rest)) {
    return { type: "music.volume", change: "up", percent: /\blot\b/.test(rest) ? VOLUME_STEP * 2 : VOLUME_STEP, speaker };
  }
  if (new RegExp(`^(?:${down})${amount}(?: please)?$`).test(rest)) {
    return { type: "music.volume", change: "down", percent: /\blot\b/.test(rest) ? VOLUME_STEP * 2 : VOLUME_STEP, speaker };
  }
  if (/^(mute|silence the music|mute (it|the music|the speaker))$/.test(rest)) {
    return { type: "music.volume", change: "set", percent: 0, speaker };
  }
  const setVolume = /^(?:set |turn |change |put )?(?:the )?(?:volume|sound)(?: to| at| level)? (\d{1,3})( percent| %)?$|^volume (\d{1,3})( percent| %)?$/.exec(rest);
  if (setVolume) {
    const value = Number(setVolume[1] ?? setVolume[3]);
    const saidPercent = !!(setVolume[2] ?? setVolume[4]);
    // "Volume 5" means 5 out of 10, the way speakers usually count.
    const percent = !saidPercent && value <= 10 ? value * 10 : value;
    if (percent > 100) return { type: "not_understood", reply: "Volume goes from 0 to 10, or 0 to 100 percent." };
    return { type: "music.volume", change: "set", percent, speaker };
  }

  // "play the dinner playlist", "put on chill vibes", "play my road trip playlist on spotify"
  const play = /^(?:play|put on|shuffle|shuffle play|play me|i want to hear|let's hear|lets hear|listen to)\s+(.+)$/.exec(rest);
  if (play) {
    // "shuffle Holden's playlist", "play the dinner playlist on shuffle", "shuffle play road trip".
    const shuffle = /^shuffle\b/.test(rest) || /\s+(?:on|in) shuffle$|\s+shuffled$/.test(play[1]);
    if (shuffle) play[1] = play[1].replace(/\s+(?:on|in) shuffle$|\s+shuffled$/, "");
    let said = play[1].replace(/\s+(?:on|from) spotify$/, "").trim();
    let prefer: MusicKind | null = null;
    // "songs by Taylor Swift", "some music from Queen"
    const by = /^(?:some |any |a few )?(?:songs?|music|tracks?|something|anything|stuff|hits) (?:by|from) (.+)$/.exec(said);
    // "the song Shake It Off", "the Shake It Off song"
    const song = /^(?:the |a )?(?:song|track) (?:called |named )?(.+)$/.exec(said) ?? /^(?:the )?(.+?) (?:song|track)$/.exec(said);
    // "the album 1989", "the 1989 album"
    const album = /^(?:the |an )?(?:album|record) (?:called |named )?(.+)$/.exec(said) ?? /^(?:the )?(.+?) (?:album|record)$/.exec(said);
    // "taylor swift music", "some kidz bop songs": the artist.
    const artistMusic = /^(?:some |a few )?(.+?) (?:music|songs|tunes)$/.exec(said);
    if (by) [said, prefer] = [by[1], "artist"];
    else if (artistMusic && !/^(?:some|any|the|my|our|this|that|more|other|good|new|relaxing|happy|quiet|calm|chill|chilled|fun|party|dance|dancing|christmas|holiday|kids|kid|bedtime|sleep|sleepy|dinner|background|workout|exercise|running|study|studying|focus|homework|cleaning|morning|road trip|summer|upbeat|sad|loud|soft|rock|pop|jazz|classical|country|rap|hip hop|lullaby|lullabies)$/.test(artistMusic[1]) && !/\b(?:something|anything)\b/.test(artistMusic[1])) [said, prefer] = [artistMusic[1], "artist"];
    else if (song && !/^(?:a|any|some|this|that|another|next|new)$/.test(song[1])) [said, prefer] = [song[1], "track"];
    else if (album) [said, prefer] = [album[1], "album"];
    else if (/\bsoundtrack\b/.test(said)) prefer = "album";
    else if (/\b(?:playlist|play list|mix)\b/.test(said)) prefer = "playlist";
    const name = said
      .replace(/^(?:the |my |our |some |a )?(?:playlist |list )?(?:called |named )?/, "")
      .replace(/\s+(?:playlist|play list|mix)$/, "")
      .replace(/^(?:the |my |our |some )/, "")
      .trim();
    // "1989" is a fine album name, but "play 50" isn't asking for one.
    const named = prefer && prefer !== "playlist";
    if (!name || (!named && NOT_A_SPEAKER.test(name)) || /^(music|some music|a song|something|anything|songs)$/.test(name)) {
      return { type: "music.control", command: "play", speaker };
    }
    return shuffle && prefer !== "track" ? { type: "music.playlist", name, speaker, prefer, shuffle: true } : { type: "music.playlist", name, speaker, prefer };
  }
  return null;
}

// ---------------------------------------------------------------------------
// Reminders ("remind me to take out the trash at 7 pm", "remind me tomorrow at 8 to call grandma")

/**
 * Wall-screen reminders (voice, and a kid's "My reminder") are one-off and at
 * most this many days ahead: today and the next six days, the week the kids'
 * day buttons show.
 */
export const REMINDER_DAYS_AHEAD = 6;
export const WEEKDAY_NAMES = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
const WEEKDAY = "(sunday|monday|tuesday|wednesday|thursday|friday|saturday)";
// Things voice can't do: repeating reminders, or dates further away than a week.
const OTHER_DAY = /\b(next month|every ?day|every|each|weekly|daily|weekdays|weekends|on the \d+(st|nd|rd|th)?|in (\d+|two|three) weeks|(january|february|march|april|june|july|august|september|october|november|december) \d+)\b/;
const FAR_REPLY = "From the wall screen I can set one-off reminders for today and the next six days. You can set others, and repeating ones, in the HomeHub app.";

// School rotation days ("Day 3", 1–6; lib/schoolRotation.ts). "Remind me I have Wings on Day 3", "…next Day 3 at
// 7:30": a one-off reminder on the next Day 3 this week, which the route works out. Never a repeating one: that's
// a parent's, in the app (owner's rule: no new wall-screen powers without his yes).
const ROTATION_NUMBER: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, "1": 1, "2": 2, "3": 3, "4": 4, "5": 5, "6": 6 };
// "On Day 3", "next Day 3", "for rotation day three", or "Day 3" first thing: never "plan the day 2 of the trip".
// After a weekday or "tomorrow" too, so "Friday Day 3" is caught as both and refused.
const ROTATION_SAID = /(?:^ |\b(on|for|by|next|this|coming|it'?s|it is|is|rotation|school|specials|tomorrow|today|tonight|(?:sun|mon|tues|wednes|thurs|fri|satur)day) )(?:(?:the|a|this|next|coming|rotation|school|specials) )*day (?:number )?(one|two|three|four|five|six|[1-6])\b(?! (?:days?|weeks?|minutes?|hours?|of)\b| ?(?:am|pm|a\.m|p\.m|o'?clock)\b|:\d)/;
// "Every Day 3", "each rotation day 3", "whenever it's Day 3", "on Day 3s": a repeat, which is a parent's to set.
const ROTATION_REPEATS = /\b(?:every|each|any|all|whenever|every time|each time)(?: (?:it'?s|it is|there'?s|there is|we have|i have|he has|she has|they have))?(?: (?:other|single|the|a))? (?:(?:rotation|school|specials) )?day (?:number )?(?:one|two|three|four|five|six|[1-6])\b(?! ?(?:am|pm|a\.m|p\.m|o'?clock)\b|:\d)|\bday (?:number )?(?:[1-6]'?s|ones|twos|threes|fours|fives|sixes)\b/;
export const ROTATION_REPEAT_REPLY = "I can only set one-off reminders. A parent can make one repeat on a rotation day in the HomeHub app.";
export const ROTATION_AND_DAY_REPLY = "Say a day or a rotation day, not both, like \"remind me on Day 3 at 7:30 to bring my gym shoes\".";
/** No rotation day is known this week (no "Day N" school calendar events, no parent's "today is Day N"). */
export function rotationUnknownReply(day: number): string {
  return `I don't know when Day ${day} is this week.`;
}
/** The rotation day is known, but that Day isn't in the next week (or only today's, and its time has passed). */
export function rotationNotThisWeekReply(day: number): string {
  return `The next Day ${day} isn't this week. From the wall screen I can set reminders for the next six days.`;
}

/**
 * Which day was said, as days from today: "tomorrow", "the day after
 * tomorrow", "in 3 days", "Friday", "on Friday", "this Friday", "next Friday"
 * (the coming one). Null: nothing said (today); "far": past
 * REMINDER_DAYS_AHEAD ("next week", today's own weekday, which means a week
 * from today) or a weekday without knowing today's.
 */
function saidDay(rest: string, weekday: number | null | undefined): { days: number; matched: string } | "far" | null {
  const after = /\b(the )?day after tomorrow\b/.exec(rest);
  if (after) return { days: 2, matched: after[0] };
  if (/\btomorrow\b/.test(rest)) return { days: 1, matched: "" };
  const inDays = /\bin (\d+|a|one|two|three|four|five|six|seven) days?\b/.exec(rest);
  if (inDays) {
    const words: Record<string, number> = { a: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7 };
    const days = words[inDays[1]] ?? Number(inDays[1]);
    return days > REMINDER_DAYS_AHEAD ? "far" : { days, matched: inDays[0] };
  }
  const nextWeek = /\b(a week from (today|now)|next week|in a week|a week today)\b/.exec(rest);
  if (nextWeek) return "far";
  const named = new RegExp(`\\b(?:on |this |next |this coming |coming )?${WEEKDAY}('?s)?\\b`).exec(rest);
  if (named) {
    if (weekday === null || weekday === undefined) return "far";
    const target = WEEKDAY_NAMES.indexOf(named[1]);
    // The coming one; said on that day, it means a week from today, which is too far.
    const days = (target - weekday + 7) % 7;
    if (days === 0) return "far";
    return { days, matched: named[0] };
  }
  return null;
}

/**
 * Who a reminder is for, as said: first names ("Holden", "Daphne"), "me" or
 * "us" (self: the screen can't tell who's talking, so it asks), "everyone" /
 * "the family" (family), "the kids" (kids). Names are matched against the
 * household later (lib/voiceReminderWho.ts); nothing here is trusted.
 */
export interface ReminderWho {
  names: string[]; self: boolean; family: boolean; kids: boolean;
  /** "us", "we", "both of us": more than the one talking, so a guess at whose voice it was can't fill it in. */
  us?: boolean;
}

export const NOBODY_NAMED: ReminderWho = { names: [], self: false, family: false, kids: false };
/** Nobody named, or only "me"/"us": the screen asks who it's for. */
export function whoUnknown(who: ReminderWho | undefined): boolean {
  return !who || (who.names.length === 0 && !who.family && !who.kids);
}

const FAMILY_WORDS = /^(?:everyone|everybody|all of us|all|the family|the whole family|our family|family|the house|the whole house)$/;
const KIDS_WORDS = /^(?:the kids|kids|all the kids|the children|all three kids|both kids|the boys and daphne)$/;
const SELF_REMINDER_WORDS = /^(?:me|us|myself|ourselves|i|we|both of us|the two of us)$/;
// Day and time words are never names ("remind tomorrow at 8 to…").
const NOT_A_NAME = /^(?:to|about|that|at|in|on|next|this|tomorrow|today|tonight|the day|every|each|later|again|for|a|an|the)$/;

/**
 * "Holden and Brody", "me and Daphne", "the kids", "everyone": who a
 * reminder (or an answer to "Who's the reminder for?") names. Null when a
 * part isn't one of those shapes (then it's not a list of people).
 */
export function parseReminderPeople(said: string): ReminderWho | null {
  const parts = said.toLowerCase().replace(/[.!?]+$/, "").split(/\s*(?:,|&|\band\b|\bplus\b)\s*/).map(part => part.trim()).filter(Boolean);
  if (parts.length === 0 || parts.length > 6) return null;
  const who: ReminderWho = { names: [], self: false, family: false, kids: false };
  for (const part of parts) {
    if (SELF_REMINDER_WORDS.test(part)) {
      who.self = true;
      if (!/^(?:me|myself|i)$/.test(part)) who.us = true;
    }
    else if (FAMILY_WORDS.test(part)) who.family = true;
    else if (KIDS_WORDS.test(part)) who.kids = true;
    else if (/^[a-z][a-z'-]{0,29}$/.test(part) && !NOT_A_NAME.test(part)) {
      const name = part.replace(/'s$/, "");
      if (!who.names.includes(name)) who.names.push(name);
    } else return null;
  }
  return who;
}

function parseReminder(text: string, context: VoiceContext): VoiceAction | null {
  const start = /^(?:remind|set (?:a |an |up a )?reminder|add (?:a |an )?reminder|create (?:a |an )?reminder|make (?:a |an )?reminder|new reminder|reminder)\b\s*(.*)$/.exec(text);
  if (!start) return null;
  // "Remind me what a noun is", "remind me who won the Super Bowl": asking to be told again, not a reminder.
  if (/^remind (?:me|us) (?:what|what's|whats|who|who's|whos|how|why|where|which|whose)\b/.test(text)) return null;
  let rest = ` ${start[1]} `;

  // Who it's for: "remind holden and daphne to …", "remind me …", "remind the kids …".
  let who: ReminderWho | undefined;
  const PEOPLE = "(?:the |all the |all of |both )?[a-z']+(?:(?:,| and|,? &| plus)(?: the| all the)? [a-z']+){0,5}";
  // Transcription often drops the commas: "holden brody and daphne".
  const LOOSE = "[a-z']+(?: [a-z']+){1,4} and [a-z']+";
  const AFTER = "(?=to |about |that |at |in |on |next |the next |tomorrow|today|tonight|this |the day |day |(?:i|we) (?!to )|(sun|mon|tues|wednes|thurs|fri|satur)day)";
  for (const shape of text.startsWith("remind ") ? [PEOPLE, LOOSE] : []) {
    const named = new RegExp(`^ (${shape}) ${AFTER}`).exec(rest);
    const said = shape === LOOSE && named ? named[1].replace(/\b(?<!\b(?:the|all|both|of|and)) (?!and\b)/g, ", ") : named?.[1];
    const people = said ? parseReminderPeople(said) : null;
    if (named && people) {
      who = people;
      rest = rest.slice(named[0].length - 1);
      break;
    }
  }

  // "On Day 3": taken out before anything reads a time or a day ("three" isn't 3 o'clock).
  if (ROTATION_REPEATS.test(rest)) return { type: "refused", reply: ROTATION_REPEAT_REPLY };
  const rotation = ROTATION_SAID.exec(rest);
  let rotationDay: number | undefined;
  if (rotation) {
    if (/^(?:tomorrow|today|tonight|(?:sun|mon|tues|wednes|thurs|fri|satur)day)$/.test(rotation[1] ?? "")) {
      return { type: "refused", reply: ROTATION_AND_DAY_REPLY };
    }
    rotationDay = ROTATION_NUMBER[rotation[2]];
    rest = rest.replace(rotation[0], " ");
  }
  if (OTHER_DAY.test(rest)) return { type: "refused", reply: FAR_REPLY };
  const namedDay = saidDay(rest, context.weekday);
  if (namedDay === "far") return { type: "refused", reply: rotationDay ? ROTATION_AND_DAY_REPLY : FAR_REPLY };
  if (rotationDay && (namedDay !== null || /\b(tomorrow|today|tonight|this (morning|afternoon|evening))\b/.test(rest))) {
    return { type: "refused", reply: ROTATION_AND_DAY_REPLY };
  }
  let day = namedDay?.days ?? 0;
  if (namedDay?.matched) rest = rest.replace(namedDay.matched, " ");
  const daySaid = namedDay !== null || /\b(tomorrow|today|tonight|this (morning|afternoon|evening))\b/.test(rest);
  const saidTonight = /\b(tonight|this evening)\b/.test(rest);
  // "Friday morning at 8": a part of the day said next to the time, not part of what to remind.
  const PART = /\b(?:in the )?(morning|afternoon|evening|night)\b(?=\s+(?:at|to|about|that|\d)|\s*$)/;
  const part = namedDay ? PART.exec(rest) : null;
  const saidMorning = /\b(in the morning|this morning|tomorrow morning)\b/.test(rest) || part?.[1] === "morning";
  const saidAfternoon = /\b(this afternoon|tomorrow afternoon|in the afternoon|this evening|tomorrow evening|tomorrow night)\b/.test(rest) || (!!part && part[1] !== "morning");
  if (part) rest = rest.replace(part[0], " ");
  rest = rest.replace(/\b(tomorrow|today|tonight)( (morning|afternoon|evening|night))?\b/g, " ")
    .replace(/\bthis (morning|afternoon|evening)\b/g, " ");

  const nowMinutes = context.localTime ? toMinutes(context.localTime) : null;
  let time: string | null = null;

  const relative = /\bin (\d+(?:\.\d+)?|a|an|half an?|a couple of|a few) ?(hours?|hrs?|minutes?|mins?)( and a half)?\b/.exec(rest);
  if (relative && rotationDay) return { type: "refused", reply: ROTATION_AND_DAY_REPLY };
  if (relative) {
    const duration = parseDuration(relative[0].replace(/^in /, ""));
    if (!duration) return null;
    if (nowMinutes === null) {
      return { type: "not_understood", reply: "Tell me a time, like \"remind me at 4 PM to start dinner\"." };
    }
    const due = nowMinutes + Math.ceil(duration.seconds / 60);
    if (day > 0 || due >= 24 * 60 * 2) {
      return { type: "not_understood", reply: "Tell me a day and a time, like \"remind me Friday at 3 to call grandma\"." };
    }
    if (due >= 24 * 60) day = 1;
    time = formatHHMM(due % (24 * 60));
    rest = rest.replace(relative[0], " ");
  } else {
    const clock = findClockTime(rest);
    if (clock) {
      if (clock.meridiem === null && clock.hour >= 1 && clock.hour <= 12) {
        if (saidMorning) clock.meridiem = "am";
        else if (saidAfternoon) clock.meridiem = "pm";
      }
      // A rotation day is found later (usually not today): read the hour like a day ahead's (7–11 morning, 1–6 afternoon).
      time = resolveClockTime(clock, day === 0 && !rotationDay ? "today" : "tomorrow", nowMinutes, saidTonight);
      rest = rest.replace(clock.matched, " ");
    }
  }

  // What to be reminded of: after "to", "about" or "that".
  rest = rest.replace(/\s+/g, " ").trim();
  let toDo = /^(?:and\s+)?to\s/.test(rest);
  let title = rest.replace(/^(?:and\s+)?(?:to|about|that|of|for)\s+/, "").replace(/\s+(?:at|on|in|by)$/, "").trim();
  if (/^(?:me|us|i|we) (?:to |need to |have to |should )/.test(title)) toDo = true;
  title = title.replace(/^(?:me|us|i|we) (?:to |need to |have to |should )/, "");
  title = title.replace(/^(?:to|about|that)\s+/, "").trim();

  if (!title) {
    return { type: "not_understood", reply: "What should I remind you about? Say something like \"remind me at 4 PM to start dinner\"." };
  }
  // No time: ask (answerToReminderTime in lib/voiceReminderWho.ts finishes it from the answer).
  if (!time) return { type: "not_understood", reply: REMINDER_TIME_REPLY };
  // Which date is Day N (and whether today's time has passed) is the route's to work out.
  if (rotationDay) {
    const titled = (title.charAt(0).toUpperCase() + title.slice(1)).slice(0, REMINDER_TITLE_MAX);
    return { type: "reminder.add", title: titled, day: 0, time, who: who ?? NOBODY_NAMED, rotationDay, ...(toDo ? { toDo: true } : {}) };
  }
  if (day === 0 && nowMinutes !== null && toMinutes(time)! <= nowMinutes) {
    // No day said and the time has passed: the next one, tomorrow, like a kid's preset.
    if (!daySaid) day = 1;
    else return { type: "not_understood", reply: `It's already past ${speakTime(time)}. Say "tomorrow" if you mean tomorrow.` };
  }
  const finalTitle = (title.charAt(0).toUpperCase() + title.slice(1)).slice(0, REMINDER_TITLE_MAX);
  // toDo: said as "to …", so the confirmation can say "remind Holden to take his library book".
  return { type: "reminder.add", title: finalTitle, day, time, who: who ?? NOBODY_NAMED, ...(toDo ? { toDo: true } : {}) };
}

/** Asked when a reminder has no time; the follow-up answer ("at 5") completes it. */
export const REMINDER_TIME_REPLY = "What time?";

// ---------------------------------------------------------------------------
// Checking off a chore ("I finished the dishes", "mark take out the trash as done")

const PAST_TENSE: Record<string, string> = {
  fed: "feed", walked: "walk", cleaned: "clean", emptied: "empty", "took out": "take out", made: "make",
  vacuumed: "vacuum", swept: "sweep", mopped: "mop", folded: "fold", washed: "wash", unloaded: "unload",
  loaded: "load", cleared: "clear", watered: "water", practiced: "practice", practised: "practise",
  brushed: "brush", tidied: "tidy", wiped: "wipe", dusted: "dust", mowed: "mow", raked: "rake",
  scooped: "scoop", changed: "change", picked: "pick", put: "put", read: "read",
};

/**
 * A question is never a check-off: "how did John D. Rockefeller die" once
 * matched "<name> did <chore>" (2026-12-22), and the screen said there was no
 * such chore instead of answering. Questions go on to the reads and the AI.
 */
const CHORE_QUESTION = /^(?:how|how's|hows|what|what's|whats|who|who's|whos|why|when|where|which|whose|did|didn't|does|do|is|isn't|are|aren't|was|were|has|have|had|can|could|will|would|should|tell me)\b/;

function parseChoreComplete(text: string): VoiceAction | null {
  // Judged without the lead words, like every other question check: "wait, did you change the furnace filter" asks.
  if (CHORE_QUESTION.test(questionBody(text)) || /\?\s*$/.test(text)) return null;
  const clean = (name: string) => name
    .replace(/\b(chore|as done|as finished|as complete|as completed|done|off|complete|completed|finished|now|already)\b/g, " ")
    .replace(/^\s*(the|my|our|her|his|their)\s+/, "")
    .replace(/\s+/g, " ")
    .trim();
  const patterns: Array<[RegExp, (m: RegExpExecArray) => { name: string; person: string | null }]> = [
    [/^(?:mark|check off|tick off|cross off|check)\s+(.+?)\s+(?:as\s+)?(?:done|finished|complete|completed|off)$/, m => ({ name: m[1], person: null })],
    [/^(?:check off|tick off|cross off|complete|finish)\s+(.+)$/, m => ({ name: m[1], person: null })],
    [/^(?:i|we)(?:'ve| have)?\s+(?:just\s+)?(?:finished|done|did|completed)\s+(.+)$/, m => ({ name: m[1], person: null })],
    [/^(?:i'm|i am|we're|we are)\s+(?:all\s+)?(?:done|finished) (?:with )?(.+)$/, m => ({ name: m[1], person: null })],
    [/^([a-z']+)\s+(?:just\s+)?(?:finished|did|completed|has done|has finished|is done with)\s+(.+)$/, m => ({ name: m[2], person: m[1] })],
    [/^(.+?)\s+(?:is|are)\s+(?:all\s+)?(?:done|finished|complete)$/, m => ({ name: m[1], person: null })],
    // "I fed the dog", "Grandma walked the dog": the chore's own verb, in the past tense.
    [new RegExp(`^([a-z']+)\\s+(?:just\\s+|already\\s+)?(${Object.keys(PAST_TENSE).join("|")})\\s+(.+)$`),
      m => ({ name: `${PAST_TENSE[m[2]]} ${m[3]}`, person: ["i", "we"].includes(m[1]) ? null : m[1] })],
  ];
  for (const [pattern, pick] of patterns) {
    const match = pattern.exec(text);
    if (!match) continue;
    const { name, person } = pick(match);
    const choreName = clean(name);
    if (!choreName || /\b(timers?|reminders?|calendar|weather)\b/.test(choreName)) return null;
    if (/^(it|that|this|everything|all|all of them|them|chores|all chores|all my chores|all the chores)$/.test(choreName)) {
      return { type: "not_understood", reply: "Which chore? Check them off one at a time, like \"I finished emptying the dishwasher\"." };
    }
    const personName = person && !["i", "we", "she", "he", "they", "it", "that", "this"].includes(person) ? person : null;
    return { type: "chore.complete", choreName, person: personName };
  }
  return null;
}

// ---------------------------------------------------------------------------
// Chore points (read-only). Asking for a reward is a tap in Kids → Chores,
// and only a parent changes points, in the signed-in app.

export const REWARD_BY_TAP_REPLY = "To ask for a reward, tap Rewards on the Kids tab. A parent says yes or no in the HomeHub app.";
export const POINTS_CHANGE_REPLY = "Only a parent can change stars, in the HomeHub app.";
/** Words that make "points" about the kids' fantasy teams, not chores. */
const FANTASY_POINT_CUES = /\b(team|teams|matchup|fantasy|football|game|league|baseball|winning|losing|score|scored|scoring|playing|player|players|week)\b/;
const STAR_NOT_POINTS = /\b(sky|space|night|galaxy|universe|shooting|wars|trek|movie|film|song|music|play|playing|dallas|north|hockey|nhl|twinkle|constellation|telescope|planet|sun|moon)\b/;
const SELF_WORDS = new Set(["i", "me", "my", "mine", "we", "our", "us"]);

/** Whose stars: the speaker, the family, or who has the most. "Tell me about the stars" isn't. */
const OUR_STARS = /\b(?:i|my|mine|we|our|us|everyone|everybody|everyone's|everybody's|each|kids)\b|\bwho(?:'s| has| is|s)?(?: got)? (?:the )?(?:most|more|fewest|least)\b|^(?:check|read|count|show)\b/;

function parsePoints(text: string, family: Family = null): VoiceAction | null {
  // Chore points are "stars" to the family (2026-12-15); "points" still works. Stars in the sky, a movie or the
  // Dallas Stars aren't a kid's stars.
  const mentionsPoints = /\bpoints?\b/.test(text) || (/\bstars?\b/.test(text) && !STAR_NOT_POINTS.test(text));
  const mentionsReward = /\brewards?\b/.test(text);
  if (!mentionsPoints && !mentionsReward) return null;
  if (FANTASY_POINT_CUES.test(text)) return null;
  // Money talk stays with the money refusal.
  if (/\b(money|allowance|dollars?|cash|pay|paid|wallet|bank)\b/.test(text)) return null;
  if (mentionsPoints && /\b(give|add|take|remove|spend|award|subtract|double|set|change|reset|cash in|use)\b/.test(text)) {
    return { type: "refused", reply: POINTS_CHANGE_REPLY };
  }
  if (mentionsReward && (!mentionsPoints || /\b(get|want|ask|request|redeem|buy|can i have|pick)\b/.test(text))) {
    return { type: "refused", reply: REWARD_BY_TAP_REPLY };
  }
  const asks = /^(how|what|what's|whats|do|does|did|tell|check|show|is|are|who|who's|whos|count)\b/.test(text) || /\?$/.test(text);
  if (!asks) return null;
  const named = /\bdoes ([a-z]+) have\b/.exec(text)
    ?? /\b([a-z]+)'s (?:points|stars)\b/.exec(text)
    ?? /\b(?:points|stars) (?:does|has|for|of) ([a-z]+)\b/.exec(text)
    ?? /\b([a-z]+) has\b/.exec(text);
  const name = named?.[1] ?? null;
  const person = name && !SELF_WORDS.has(name) && !NOT_NAMES.has(name) && name !== "everyone" && name !== "each" ? name : null;
  // Only the family's stars: "how many stars are on the flag", "how many points is a touchdown worth" and
  // "what are stars made of" are about nobody here, so they're for the AI.
  if (!OUR_STARS.test(text) && !(person !== null && (family === null || family.has(person)))) return null;
  return { type: "read", topic: "points", mealType: null, person };
}

/** Points read out: one kid if named, otherwise every kid (a shared screen can't tell who "I" is). */
export function pointsReply(kids: Array<{ name: string; balance: number }>, person: string | null): string {
  const say = (kid: { name: string; balance: number }) =>
    `${kid.name.split(" ")[0]} has ${kid.balance.toLocaleString("en-US")} ${Math.abs(kid.balance) === 1 ? "star" : "stars"}`;
  if (!kids.length) return "No one has any stars yet. Checking off chores earns them.";
  if (person) {
    const wanted = person.toLowerCase();
    const kid = kids.find(k => k.name.toLowerCase().split(" ")[0] === wanted)
      ?? kids.find(k => k.name.toLowerCase().startsWith(wanted));
    return kid ? `${say(kid)}.` : `I don't know anyone called ${person} with stars.`;
  }
  const shown = kids.slice(0, 6).map(say);
  return shown.length === 1 ? `${shown[0]}.` : `${shown.slice(0, -1).join(", ")} and ${shown[shown.length - 1]}.`;
}

// ---------------------------------------------------------------------------
// Reading things out

/** Contractions that look like a name's possessive ("what's", "who's"…). */
const NOT_NAMES = new Set(["what", "who", "how", "that", "it", "let", "there", "here", "where", "when", "today", "everyone", "everybody", "somebody", "someone"]);

const TABLET_WORDS = /\b(tablet|tablet's|tablets|ipad|battery|battery's|wall screen|wall screen's)\b/;
const SCREEN_WORDS = /\b(screen|screen's)\b/;
const HEAT_WORDS = /\b(hot|hotter|warm|warmer|heat|heating up|overheating|overheat|overheated|temperature|temp|cool|cooler|cooling|degrees)\b/;
const SCREEN_HEAT_WORDS = /\b(hot|hotter|warm|heating up|overheating|overheat|overheated|running hot)\b/;
const WEATHER_WORDS = /\b(outside|weather|forecast|today|tonight|tomorrow|this week|cabin|house|room|kitchen|basement|upstairs)\b/;

const ALERT_WORDS = /\b(warnings?|watch(es)?|advisor(y|ies)|alerts?)\b/;
const ALERT_KINDS = /\b(weather|storm|winter|blizzard|tornado|flood|flash flood|wind|heat|cold|wind chill|chill|ice|freeze|frost|freezing|fog|thunderstorm|snow|hurricane|fire|red flag|air quality|severe)\b/;

/** True for "is there a weather warning?", "any winter storm watches", "is there a tornado watch". */
export function isWeatherAlertQuestion(text: string): boolean {
  if (/\b(remind|timer|play|music|song|tablet)\b/.test(text)) return false;
  return ALERT_WORDS.test(text) && ALERT_KINDS.test(text) && /^(is|are|any|anything|what|what's|whats|do|does|will|tell|check|has|have)\b/.test(text);
}

/** True for questions about the wall tablet's own battery heat. */
export function isTabletHeatQuestion(text: string): boolean {
  if (WEATHER_WORDS.test(text) || /\b(remind|timer|play|music|song)\b/.test(text)) return false;
  // Another device's battery, or batteries in general: "how hot does a phone battery get" is for the AI.
  if (/\b(?:phones?|laptops?|cars?|computers?|watch|an ipad|cameras?|lithium|aa|aaa|a battery|batteries|a tablet)\b/.test(text) && !/\b(?:the|this|our|your|wall) (?:tablet|ipad|screen|battery|wall screen)\b/.test(text)) return false;
  if (TABLET_WORDS.test(text) && HEAT_WORDS.test(text)) return true;
  return SCREEN_WORDS.test(text) && SCREEN_HEAT_WORDS.test(text) && /^(how|is|are|does|do|what|what's|whats|why|tell|check)\b/.test(text);
}

const WEAR = /\bwhat (should|do|can|will|could) (i|we|he|she|they|you|the kids|my kids|[a-z]+) wear\b|\bwhat to wear\b|\b(should|do) (i|we|he|she|they|the kids) (wear|need|bring) (a|an|my|their|his|her)? ?(coat|jacket|hat|gloves|mittens|boots|umbrella|shorts|sweatshirt)\b|\b(need|wear|bring) (a|an|my) (coat|jacket|rain jacket|umbrella)\b/;
/** Who may be wearing it: the speaker, the kids, or a family member by name (when the family is known). */
const WEARER = /^(?:i|we|he|she|they|you|the kids|my kids)$/;
/** What may follow: when, outside, or school. "…to a wedding", "…in space", "…in Alaska" are for the AI. */
const WEAR_TAIL_WORDS = new Set([
  "today", "tomorrow", "tomorrow's", "tonight", "now", "right", "outside", "out", "this", "morning", "afternoon", "evening",
  "later", "again", "too", "then", "still", "to", "for", "at", "after", "on", "in", "the", "a", "school", "recess", "practice",
  "bus", "stop", "walk", "go", "going", "play", "playing", "when", "if", "i", "we", "it's", "its", "is", "it", "today's",
]);

/** "What should I wear?", "do I need a coat?": the screen's own line (lib/weatherWear.ts). Not "what do astronauts wear in space". */
function wearQuestion(text: string, family: Family): boolean {
  const said = WEAR.exec(text);
  if (!said) return false;
  const who = said[2];
  if (who && !WEARER.test(who) && family !== null && !family.has(who)) return false;
  return text.slice(said.index + said[0].length).split(/\s+/).filter(Boolean).every(word => WEAR_TAIL_WORDS.has(word));
}

function parseRead(text: string, family: Family = null): VoiceAction | null {
  // First, and also for "should I…" (not otherwise a question start). "What should I wear?", "do I need a coat?": lib/weatherWear.ts, the same line the screen shows.
  if (wearQuestion(text, family)) {
    return { type: "read", topic: "wear", mealType: null, day: /\btomorrow('?s)?\b/.test(text) ? "tomorrow" : "today" };
  }
  // "Is there a weather warning?", "any winter storm watches": the National Weather Service's alerts
  // (lib/weatherAlerts.ts), before "heat" (heat advisory) or plain weather takes it.
  if (isWeatherAlertQuestion(text)) return { type: "read", topic: "weather_alerts", mealType: null };
  // "How hot is the tablet?", "is the tablet overheating", "battery temperature": the wall tablet's
  // own battery (lib/tabletHeat.ts), before weather takes "hot". A bare "screen" needs a heat word
  // that can't be about the weather shown on it.
  if (isTabletHeatQuestion(text)) return { type: "read", topic: "tablet_heat", mealType: null };
  const asks = /^(what|what's|whats|what are|what is|which|who|when|is|are|do|does|will|how|any|read|tell|list|give|show|say|check|today's|todays|good morning|morning|brief|briefing|my day|today)\b/.test(text)
    || /\?$/.test(text);
  if (!asks) return null;

  // The kids' ESPN fantasy teams: "how's Liam's team doing", "who's winning Emma's game", "how many points does my team have".
  // "game" alone is too often a real game ("when is Emma's game"), so it needs a score word.
  const team = /\b([a-z]+'s|my|our) (?:fantasy )?(?:football |baseball )?(?:team|matchup)\b/.exec(text)
    ?? (/\b(winning|losing|score|points|fantasy)\b/.test(text) && !/\b(when|what time)\b/.test(text)
      ? /\b([a-z]+'s|my|our) (?:fantasy )?(?:football )?game\b/.exec(text) : null);
  const owner = team?.[1].endsWith("'s") ? team[1].slice(0, -2) : null;
  // Someone's team is a family member's, when the family is known: "what is America's team" isn't.
  const familyTeam = team !== null && !(owner && !NOT_NAMES.has(owner) && family !== null && !family.has(owner));
  // A bare "fantasy" needs something about the family's teams: "what is fantasy football" is for the AI.
  const ourFantasy = /\bfantasy\b/.test(text) && /\b(?:my|our|(?!(?:who|what|that|it|there|here|where|how|when|let|he|she)'s\b)[a-z]+'s|teams?|score|scores|winning|losing|won|lost|win|lose|matchups?|standings?|doing|going|look|looking|playing|ahead|behind)\b/.test(text);
  if (familyTeam || ourFantasy) {
    const person = owner && !NOT_NAMES.has(owner) ? owner : null;
    return { type: "read", topic: "fantasy", mealType: null, person };
  }

  // The clock and the calendar date: free, and asked a lot.
  if (/^(what|what's|whats|what is) (time|the time)( is it)?( now| right now)?$|^what time is it( now| right now)?$|^(do you know |tell me )?what time it is$/.test(text)) {
    return { type: "read", topic: "time", mealType: null };
  }
  if (/^(what|what's|whats|what is) (day|the day|today|the date|today's date|todays date|the date today)( is it)?( today)?$|^what day is (it|today)( today)?$|^what's today$/.test(text)) {
    return { type: "read", topic: "date", mealType: null };
  }
  const day = /\btomorrow('?s)?\b/.test(text) ? "tomorrow" as const : "today" as const;

  // "When's the bus", "when do we need to leave", "how long until carpool": the
  // school-run departures and "leave by" times parents set in the app.
  if (!/\bremind/.test(text) && day === "today" && (
    /^(when|when's|whens|what time|how long|how many minutes)\b.*\b(bus|carpool|car pool|departure|departures|leave|leaving|head out)\b/.test(text)
    || /^(is it|is it time) (time )?to (leave|go|head out)\b/.test(text)
  )) {
    return { type: "read", topic: "departures", mealType: null };
  }

  // "Is there school tomorrow?", "is it a late start?": the school calendar.
  if (SCHOOL_DAY_PHRASE.test(text)) return { type: "read", topic: "school_day", mealType: null, day };
  if (/\b(weather|temperature|forecast|degrees|outside|rain|raining|snow|snowing|sunny|cold|hot|warm|jacket|coat|umbrella)\b/.test(text)) {
    return { type: "read", topic: "weather", mealType: null };
  }
  const meal = /\b(breakfast|lunch|dinner|supper|snack)\b/.exec(text);
  if (meal || /\b(meals?|menu|eating|to eat|for food)\b/.test(text)) {
    const mealType = meal ? (meal[1] === "supper" ? "dinner" : meal[1]) as MealType : null;
    return { type: "read", topic: "meals", mealType, day };
  }
  if (/\bchores?\b|\bjobs?\b/.test(text)) return { type: "read", topic: "chores", mealType: null };
  if (/\breminders?\b/.test(text)) return { type: "read", topic: "reminders", mealType: null };
  if (/\b(calendar|schedule|events?|appointments?|agenda|plans)\b/.test(text)) {
    return { type: "read", topic: "calendar", mealType: null, day };
  }
  if (/\b(today|my day|our day|going on|happening|good morning|briefing|brief me|morning)\b/.test(text)) {
    return { type: "read", topic: "today", mealType: null };
  }
  return null;
}

// ---------------------------------------------------------------------------

/** Turns a transcript into exactly one allowed action, or a refusal. */
/**
 * "Who am I?", "do you know who I am?", "do you know who's talking?", "who's
 * talking?", "guess who this is", "can you tell who this is?", "do you know
 * my voice?": asking Homie to say whose voice it is. The whole sentence
 * only, so "who is talking at the game" or "who is this song by" aren't.
 */
const WHO_IS_TALKING = new RegExp(`^(?:${[
  "who am i",
  "(?:do|can|could) you (?:know|tell|guess) who(?: i am| this is| it is| is talking| is speaking|'s talking|'s speaking| is asking|'s asking| is here|'s here)",
  "(?:do|can) you (?:know|recogni[sz]e) (?:me|my voice)",
  // "Can you tell who this is?" arrives as "tell who this is" (normalizeTranscript drops "can you").
  "(?:tell|guess) (?:me )?who(?: i am| this is| it is| is talking|'s talking)",
  "(?:recogni[sz]e|know) (?:me|my voice)",
  "who(?: is|'s) (?:talking|speaking)(?: now| right now| to you)?",
  "who(?: is|'s) this",
  "guess who(?: this is| i am| is talking| it is)?",
].join("|")})(?: homie| home ?hub)?$`);

export function isWhoIsTalking(text: string): boolean {
  return WHO_IS_TALKING.test(normalizeTranscript(text));
}

/** "Who am I?" when the voice is taught but the guess isn't sure: listens for a name, and only says hello. */
/** What's kept for follow-ups after a sure "You sound like …!": never the guessed name. */
export const SPEAKER_SURE_MEMORY = "(I said whose voice it sounded like.)";

export const SPEAKER_UNSURE_REPLY = "I'm not sure. Who's this?";

/** "Who am I?" answered from a taught voice. */
export function speakerSureReply(firstName: string): string {
  return `You sound like ${firstName}!`;
}

/** "Who am I?" on a tap, a follow-up, with the wake name off, or with nobody taught. */
export function speakerCantReply(wakeName: string | null): string {
  const name = wakeName?.trim() ? wakeName.trim() : "my name";
  return `I can only guess when you say ${name} first, and a parent has taught me your voice in Settings.`;
}

/** "Who's this?" answered with a family member's name: a hello, and nothing is kept. */
export function speakerHelloReply(firstName: string | null): string {
  return firstName ? `Hi, ${firstName}!` : "Hi! I don't know that name yet.";
}

/** One word that isn't an answer to "Who's asking?" or "Who's this?" (they go on as an ordinary request). */
export const NOT_A_NAME_ANSWER = /^(?:me|i|it|us|we|you|no|nope|nah|yes|yeah|yep|ok|okay|sure|thanks|nobody|never|nothing|stop|cancel|what|huh|hello|hi|hey|mom|mommy|dad|daddy)$/i;

export function parseVoiceCommand(raw: string, context: VoiceContext = {}): VoiceAction {
  const text = normalizeTranscript(typeof raw === "string" ? raw : "");
  if (!text) return { type: "not_understood", reply: NOT_UNDERSTOOD_REPLY };

  // "Who am I?": the whole sentence, nothing more (lib/voiceSpeakerGuess.ts answers it).
  if (isWhoIsTalking(text)) return { type: "speaker.who" };

  // "What is a tornado watch?", "what does fantasy mean?": what a word means is for the AI, never a
  // command or a fixed read-out. Locks, codes and the like stay with the refusals, never the AI.
  const family = familySet(context.familyNames);
  // The family's own money stays with the money refusal ("what is a wallet balance for Holden").
  if (DEFINITION.test(questionBody(text)) && !KEEP_REFUSED.test(text) && !(MONEY_WORDS.test(text) && aboutUs(text, family))) {
    return { type: "not_understood", reply: NOT_UNDERSTOOD_REPLY };
  }

  // A reminder's wording is only ever spoken back, so "remind me to feed the
  // dog and check the mail" is fine as one reminder.
  const reminder = parseReminder(text, context);
  if (reminder) {
    // "Remind Mom to add popcorn to the list", "a reminder for Emily to add skinny
    // popcorn to the list": with no time said, a grocery ask (a parent adds it),
    // not a reminder that asks "What time?". With a time it stays a reminder.
    if (reminder.type === "not_understood" && reminder.reply === REMINDER_TIME_REPLY) return parseGroceryAsk(text, context) ?? reminder;
    return reminder;
  }

  // A pro or college team's games, scores, standings or TV channel: an online lookup, since the family
  // calendar rarely lists them (lib/voiceGames.ts). Before "one thing at a time" ("who won the Wolves
  // game and what was the score" is one question) and before groceries take "can we get the game on TV".
  const game = gameQuestion(questionBody(text), typeof raw === "string" ? raw : "", {
    asks: asksQuestion(text), teams: context.sportsTeams, familyNames: context.familyNames, followUp: context.followUp,
  });
  if (game) return { type: "sports.lookup", question: game };

  // Asking for more than one thing at once ("set a timer and delete the chores")
  // is refused rather than half done.
  if (/\b(and|then|also)\s+(?:then\s+|also\s+)?(set|start|delete|remove|add|cancel|stop|mark|check|remind|tell|read|clear|turn|what|what's|whats|play|pause|skip)\b/.test(text)) {
    return { type: "refused", reply: ONE_AT_A_TIME_REPLY };
  }

  // Only with the words "coloring page" (or sheet/picture).
  const coloring = parseColoring(text);
  if (coloring) return coloring;

  // Before everything that reads "add …" or a name some other way, and before
  // the refusals ("add … to the list", "buy …" were refused until 2026-12-17).
  const groceryAsk = parseGroceryAsk(text, context);
  if (groceryAsk) return groceryAsk;

  // "Is the cabin cold?", "what's it at the cabin?": the thermostat tiles' cached
  // reading (lib/voiceThermostats.ts), before weather takes "cold" or "cabin".
  // Asking to change one is refused: nothing changes a thermostat from here.
  const thermostat = parseThermostatPhrase(text);
  if (thermostat?.kind === "change") return { type: "refused", reply: THERMOSTAT_CHANGE_REPLY };
  if (thermostat) return { type: "read", topic: "thermostats", mealType: null, place: thermostat.place };

  // The robot vacuum, before timers and music take "stop" and "pause" (lib/voiceVacuum.ts).
  const vacuum = parseVacuumPhrase(text, raw, context.vacuums ?? [], [...(context.familyNames ?? []), ...(context.petNames ?? [])], [...(context.roomNames ?? []), ...(context.placeNames ?? [])]);
  if (vacuum) return vacuum;

  // Before timers: "sleep timer for 30 minutes" turns the music off, it doesn't ring.
  const sleep = parseSleep(text);
  if (sleep) return sleep;
  const timer = parseTimer(text, context);
  if (timer) return timer;

  // Before the account-change refusal and the other music patterns: "remove the
  // basement" and "play this in the kitchen" mean rooms when those rooms exist.
  // "Show me the sport court": only when it names a camera a parent allowed
  // on this screen; otherwise "show me the calendar" carries on below.
  const camera = parseCameraPhrase(text, context.cameras ?? [], context.lastCameraKey ?? null);
  if (camera) return camera;

  const rooms = parseRoomPhrase(text, context.roomNames ?? []);
  if (rooms) return rooms;

  if (musicAccountChange(text)) return { type: "refused", reply: MUSIC_ACCOUNT_REPLY };
  const music = parseMusic(text);
  if (music) return music;

  // Before the refusals, which treat "reward" as money talk.
  const points = parsePoints(text, family);
  if (points) return points;

  // Destructive or out-of-scope requests are refused before anything else gets a look,
  // so "delete the chores" or "remove dinner" never reach the chore or read patterns.
  const refusal = refusalFor(text, family);
  if (refusal) return { type: "refused", reply: refusal };

  const chore = parseChoreComplete(text);
  if (chore) return chore;

  const read = parseRead(text, family);
  if (read) return read;

  return { type: "not_understood", reply: NOT_UNDERSTOOD_REPLY };
}

// Words that make a read-out question "plain": asking for a topic as a whole,
// which the fixed answers already cover. Anything else in a question ("is it
// cold enough for a jacket", "what's on tomorrow") is a reason to ask the AI.
const PLAIN_READ_WORDS = new Set([
  "what", "what's", "whats", "is", "are", "the", "for", "on", "today", "today's", "todays", "tonight",
  "me", "my", "our", "us", "tell", "read", "give", "show", "check", "any", "there", "there's", "how", "how's", "hows",
  "like", "outside", "left", "we", "having", "going", "happening", "this", "morning", "good", "do", "have",
  "it", "a", "of", "all", "now", "to", "eat", "brief", "briefing", "day", "plan", "plans",
  "weather", "forecast", "temperature", "chore", "chores", "job", "jobs", "reminder", "reminders",
  "calendar", "schedule", "agenda", "event", "events", "dinner", "lunch", "breakfast", "snack", "supper",
  "meal", "meals", "menu",
  "be", "gonna", "it's", "its", "doing", "looking", "look", "up", "please", "can", "you", "know", "again",
]);
/** Plain for the departures read-out: anything more ("for hockey", "soon") goes to the AI, which sees the same times. */
const DEPARTURE_WORDS = new Set([
  "when", "when's", "whens", "what", "time", "how", "long", "many", "minutes", "until", "till", "til", "is", "it",
  "the", "school", "bus", "carpool", "car", "pool", "departure", "departures", "do", "does", "we", "i", "need", "have",
  "got", "to", "leave", "leaving", "head", "out", "go", "coming", "come", "get", "here", "today", "next", "our", "my",
]);
/** Also plain for a read-out that has a tomorrow answer (meals, calendar). */
const TOMORROW_WORDS = new Set(["tomorrow", "tomorrow's", "tomorrows"]);

/** Refusals that never get an AI try ("get the wifi password", "add a new code"); "a pair of socks" isn't pairing. */
const KEEP_REFUSED = /\b(?:locks?|locked|unlock|unlocked|doors?|garage|alarm system|passwords?|passcodes?|codes?|sign in|log in|settings?|pair(?! of)|unpair)\b/;

/** Words that stay refused whatever the shape and never reach the AI (KEEP_REFUSED), as said. */
export function keptRefused(raw: string): boolean {
  return KEEP_REFUSED.test(normalizeTranscript(typeof raw === "string" ? raw : ""));
}

/**
 * True when the pattern matcher's answer may be a guess, so the AI should
 * have a go first: nothing matched, or a read-out question asked more than
 * "what's the weather", or a playlist asked for by mood. Timers, other
 * music, reminders, chores and refusals are always kept as matched.
 */
export function voiceNeedsAi(action: VoiceAction, raw: string): boolean {
  // Always the AI step's online lookup (with its caps, filler and moderation), never a fixed answer.
  if (action.type === "sports.lookup") return true;
  // A reminder with no time: ask "What time?" for free, unless it's tied to an event ("30 minutes before practice").
  if (action.type === "not_understood" && action.reply === REMINDER_TIME_REPLY) return /\b(before|after|when|during|until|ahead of)\b/.test(normalizeTranscript(raw));
  if (action.type === "not_understood") return true;
  // "Pause the music and set a timer": the AI can do a few allowed things in one go.
  // Grocery words nothing matched ("what's on the grocery list"), "add … to
  // a list" nothing matched ("remind Emily to add popcorn to the list at 5"),
  // and a refused "add …"/"buy …" ("add popcorn"): the AI reads the list,
  // passes the ask on (ask_for_grocery), or refuses as the pattern did.
  if (action.type === "refused") {
    const said = normalizeTranscript(raw);
    // Locks, doors, codes, passwords, settings and pairing stay refused by the pattern alone, never sent to the AI.
    if (KEEP_REFUSED.test(said)) return false;
    if (action.reply === ONE_AT_A_TIME_REPLY || action.reply === GROCERY_HELP_REPLY) return true;
    if (action.reply === CANT_ADD_REPLY) return /\blists?\b/.test(said);
    return action.reply === NOT_ALLOWED_REPLY && /^(?:add|put|buy|get|grab|pick up)\b/.test(said);
  }
  // "Put on something relaxing" names a mood, not one of the playlists.
  if (action.type === "music.playlist") return /\b(something|anything|some|music|songs?|tunes)\b/.test(action.name);
  if (action.type !== "read") return false;
  // Fantasy scores have a fixed, free answer (lib/espnFantasyLeagues.ts).
  if (action.topic === "fantasy" || action.topic === "points" || action.topic === "time" || action.topic === "date") return false;
  // What to wear: the screen's own rules answer it, so voice and screen always agree (lib/weatherWear.ts).
  if (action.topic === "wear") return false;
  // The tablet's battery heat: a reading and a fixed rule (lib/tabletHeat.ts).
  if (action.topic === "tablet_heat") return false;
  // Thermostats: the cached reading, said as it is (lib/voiceThermostats.ts).
  if (action.topic === "thermostats") return false;
  // Weather alerts: read from the National Weather Service as they are.
  if (action.topic === "weather_alerts") return false;
  const words = normalizeTranscript(typeof raw === "string" ? raw : "").split(" ").filter(Boolean);
  if (action.topic === "departures") return words.some(word => !DEPARTURE_WORDS.has(word));
  if (action.topic === "school_day") return words.some(word => !PLAIN_READ_WORDS.has(word) && !TOMORROW_WORDS.has(word) && !SCHOOL_DAY_WORDS.has(word));
  const tomorrowOk = action.topic === "meals" || action.topic === "calendar";
  return words.some(word => !PLAIN_READ_WORDS.has(word) && !(tomorrowOk && TOMORROW_WORDS.has(word)));
}

// ---------------------------------------------------------------------------
// Finding the chore someone named

export interface ChoreCandidate {
  id: number;
  title: string;
  assigneeName: string | null;
}

export type ChoreMatch<T extends ChoreCandidate> =
  | { kind: "match"; chore: T }
  | { kind: "ambiguous"; options: T[] }
  | { kind: "none" };

const STOP_WORDS = new Set(["the", "a", "an", "my", "our", "to", "of", "and", "up", "out", "off", "in", "on", "with", "for", "her", "his", "their"]);

function stem(word: string): string {
  return word
    .replace(/'s$/, "")
    .replace(/ing$/, "")
    .replace(/ies$/, "y")
    .replace(/es$/, "")
    .replace(/s$/, "")
    .replace(/e$/, "");
}

function choreWords(text: string): string[] {
  return normalizeTranscript(text).split(" ").filter(word => word && !STOP_WORDS.has(word)).map(stem).filter(Boolean);
}

export type NameMatch<T> =
  | { kind: "match"; item: T }
  | { kind: "ambiguous"; options: T[] }
  | { kind: "none" };

/** How well a spoken name fits a real one, from 0 to 1. */
function nameScore(said: string[], name: string): number {
  const words = choreWords(name);
  if (words.length === 0) return 0;
  if (words.join(" ") === said.join(" ")) return 1;
  const overlap = said.filter(word => words.includes(word)).length;
  const union = new Set([...said, ...words]).size;
  let score = overlap / union;
  if (overlap === said.length || overlap === words.length) score = Math.max(score, 0.6 + 0.3 * (overlap / Math.max(said.length, words.length)));
  return score;
}

/**
 * Picks the item whose name best matches what was said. `bonus` nudges one
 * item ahead of an otherwise equal one (a chore belonging to the named person).
 */
export function matchByName<T>(spoken: string, items: T[], nameOf: (item: T) => string, bonus: (item: T) => number = () => 0): NameMatch<T> {
  const said = choreWords(spoken);
  if (said.length === 0) return { kind: "none" };
  const scored = items.map(item => ({ item, score: nameScore(said, nameOf(item)) + bonus(item) }))
    .filter(entry => entry.score >= 0.5).sort((a, b) => b.score - a.score);
  if (scored.length === 0) return { kind: "none" };
  const best = scored[0].score;
  const top = scored.filter(entry => best - entry.score < 0.04);
  if (top.length === 1) return { kind: "match", item: top[0].item };
  return { kind: "ambiguous", options: top.map(entry => entry.item) };
}

/** Picks the chore that best matches what was said, preferring the named person's chores. */
export function matchChore<T extends ChoreCandidate>(spoken: string, person: string | null, chores: T[]): ChoreMatch<T> {
  const found = matchByName(spoken, chores, chore => chore.title, chore =>
    person && chore.assigneeName && chore.assigneeName.toLowerCase().split(" ")[0] === person.toLowerCase() ? 0.05 : 0);
  // Same chore listed twice (one each for two kids) with no name given: ambiguous.
  return found.kind === "match" ? { kind: "match", chore: found.item } : found;
}

// ---------------------------------------------------------------------------
// Spoken replies

export function joinForSpeech(items: string[]): string {
  if (items.length <= 1) return items[0] ?? "";
  if (items.length === 2) return `${items[0]} and ${items[1]}`;
  return `${items.slice(0, -1).join(", ")}, and ${items[items.length - 1]}`;
}

export function timerReply(action: Extract<VoiceAction, { type: `timer.${string}` }>): string {
  if (action.type === "timer.start") {
    return `${action.label ? `${capitalize(action.label)} timer` : "Timer"} set for ${describeDuration(action.seconds)}.`;
  }
  if (action.type === "timer.cancel") {
    if (action.all) return "Cancelling all timers.";
    if (!action.label) return "Stopping the timer.";
    const named = action.label.toLowerCase() === "timer" ? "timer" : `${action.label} timer`;
    return action.number && action.number > 1 ? `Cancelling ${action.label} ${action.number}.` : `Cancelling the ${named}.`;
  }
  // The screen knows how much time is left (and which timer that is), so it words checks and added time itself.
  return "";
}

/** The start of the reply that asks which timer (answerToWhichTimer looks for it). */
export const WHICH_TIMER = "Which timer?";

/**
 * True when a cancel or add names no timer and the screen has several, none
 * ringing (a ringing one is what "stop" means): then the reply asks which.
 */
export function needsWhichTimer(action: VoiceAction, timers: ContextTimer[]): boolean {
  if (timers.length < 2 || timers.some(timer => timer.ringing)) return false;
  if (action.type !== "timer.cancel" && action.type !== "timer.add") return false;
  if (action.timerId || action.number) return false;
  if (action.type === "timer.cancel" && (action.all || action.ringing)) return false;
  // No name, or a name two timers share ("pasta" with Pasta and Pasta 2 running).
  return !action.label || timersNamed(action.label, timers).length > 1;
}

/** The running timers a spoken name fits, any number. */
function timersNamed(label: string, timers: ContextTimer[]): ContextTimer[] {
  return timers.filter(timer => namesTimer({ label }, [timer]));
}

/**
 * The answer to "Which timer?" in the follow-up listen ("the pasta", "pasta
 * 2", "all of them"): the earlier cancel or add again, now with that timer.
 * Null when it isn't an answer (then it's heard like anything else).
 */
export function answerToWhichTimer(last: { heard: string; reply: string } | undefined, said: string, context: VoiceContext): VoiceAction | null {
  if (!last || !last.reply.startsWith(WHICH_TIMER)) return null;
  const earlier = parseVoiceCommand(last.heard, { ...context, timers: (context.timers ?? []).map(timer => ({ ...timer, ringing: false })) });
  if (earlier.type !== "timer.cancel" && earlier.type !== "timer.add") return null;
  const answer = normalizeTranscript(said)
    .replace(/^(?:it's|its|it is|that's|thats|the one for|cancel|stop|add (?:it )?to|for)\s+/, "")
    .replace(/\s+(?:one|timer|please)$/, "")
    .trim();
  if (/^(?:all|both|all of them|both of them|all timers|every one|everything|all the timers)$/.test(answer)) {
    return earlier.type === "timer.cancel" ? { type: "timer.cancel", label: null, all: true } : null;
  }
  const name = timerName(answer);
  // "timer 2" names an unnamed timer: its label is "Timer".
  const asked = !name.label && name.number ? { label: "timer", number: name.number } : name;
  if (!namesTimer(asked, context.timers ?? [])) return null;
  // "The pasta" with Pasta and Pasta 2 running is the first one, Pasta.
  const number = asked.number ?? (asked.label && timersNamed(asked.label, context.timers ?? []).length > 1 ? 1 : undefined);
  const which = { label: asked.label, ...(number ? { number } : {}) };
  return earlier.type === "timer.cancel" ? { type: "timer.cancel", all: false, ...which } : { type: "timer.add", seconds: earlier.seconds, ...which };
}

/** "Which timer? The pasta, the eggs or timer 2?": names are what the screen sent (household text, moderated when spoken). */
export function whichTimerReply(timers: ContextTimer[]): string {
  const names = timers.slice(0, 4).map(timer => {
    const title = timer.number ? `${timer.label} ${timer.number}` : timer.label;
    if (timer.number) return title.toLowerCase(); // "pasta 2", "timer 2"
    return timer.label.toLowerCase() === "timer" ? "your timer" : `the ${title.toLowerCase()}`;
  });
  if (names.length < 2) return `${WHICH_TIMER} Or say "all of them".`;
  const list = names.length === 2 ? `${names[0]} or ${names[1]}` : `${names.slice(0, -1).join(", ")} or ${names[names.length - 1]}`;
  return `${WHICH_TIMER} ${capitalize(list)}?`;
}

/** "tomorrow ", "on Friday ", or "" for today. onDate "YYYY-MM-DD" names the day for reminders further than tomorrow. */
function reminderWhen(day: number, onDate?: string, rotationDay?: number): string {
  const when = day === 1 ? "tomorrow"
    : day > 1 && onDate ? `on ${capitalize(WEEKDAY_NAMES[new Date(`${onDate}T12:00:00Z`).getUTCDay()])}`
      : rotationDay ? "today" : "";
  // "On Tuesday, Day 3, at 7:30 AM": which date the rotation day turned out to be.
  if (rotationDay) return `${when}, Day ${rotationDay}, `;
  return when ? `${when} ` : "";
}

/** "Holden", "Holden and Daphne", "Holden, Brody and Daphne". */
export function joinNames(names: string[]): string {
  if (names.length <= 1) return names[0] ?? "";
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

/**
 * The confirmation. `whom`: first names, or null for the whole family.
 * `toDo`: the words were said as "to …" ("to take his library book"), so
 * they read on after "remind Holden"; anything else follows a colon.
 * Names and titles are household text: this is moderated before it's said
 * (never an isOwnLine shape).
 */
export function reminderReply(title: string, day: number, time: string, onDate?: string, whom: string[] | null = null, toDo = false, rotationDay?: number): string {
  const who = whom && whom.length > 0 ? joinNames(whom) : "everyone";
  const what = toDo ? ` to ${title.charAt(0).toLowerCase()}${title.slice(1)}.` : `: ${title}.`;
  return `Okay, I'll remind ${who} ${reminderWhen(day, onDate, rotationDay)}at ${speakTime(time)}${what}`;
}

/** Asked after a reminder with nobody named was saved for the family (lib/voiceReminderWho.ts). */
export const REMINDER_WHO_QUESTION = "Who's the reminder for?";

/** Saved for the family for now; the answer to the question moves it to that person. */
export function reminderSavedAskWho(title: string, day: number, time: string, onDate?: string, rotationDay?: number): string {
  return `Okay, ${reminderWhen(day, onDate, rotationDay)}at ${speakTime(time)}: ${title}. ${REMINDER_WHO_QUESTION}`;
}

function capitalize(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** `dueLater`: a chore due after today, as said aloud ("tomorrow", "Friday"); missing or null for today's. */
export interface SpokenChore { title: string; assigneeName: string | null; awaitingApproval: boolean; dueLater?: string | null }
export interface SpokenMeal { mealType: string; meal: string }
export interface SpokenEvent { title: string; allDay: boolean; time: string | null }
export interface SpokenReminder { title: string; time: string; personName: string | null; doneToday: boolean }
export interface SpokenWeather { temperatureF: number; code: number; highF: number; lowF: number; rainChancePct: number }

const SPOKEN_LIST_MAX = 6;

function capList(items: string[], noun: string): string {
  if (items.length <= SPOKEN_LIST_MAX) return joinForSpeech(items);
  return `${items.slice(0, SPOKEN_LIST_MAX).join(", ")}, and ${items.length - SPOKEN_LIST_MAX} more ${noun}`;
}

/**
 * Today's chores, then (unless `withLater` is false) the ones due later that
 * the wall screen's Chores tab also lists, so a kid can do them early
 * ("Coming up: Daphne: Vacuum, due Friday.").
 */
export function choresReply(chores: SpokenChore[], withLater = true): string {
  const open = chores.filter(chore => !chore.awaitingApproval);
  const todays = open.filter(chore => !chore.dueLater);
  const later = withLater ? open.filter(chore => chore.dueLater) : [];
  const who = (chore: SpokenChore) => (chore.assigneeName ? `${chore.assigneeName.split(" ")[0]}: ${chore.title}` : chore.title);
  const first = todays.length === 0
    ? "There are no chores left for today. Nice work!"
    : `${todays.length === 1 ? "There's 1 chore" : `There are ${todays.length} chores`} left: ${capList(todays.map(who), "chores")}.`;
  if (later.length === 0) return first;
  return `${first} Coming up: ${capList(later.map(chore => `${who(chore)}, due ${chore.dueLater}`), "chores")}.`;
}

const MEAL_ORDER = ["breakfast", "lunch", "dinner", "snack"];

export function mealsReply(meals: SpokenMeal[], mealType: MealType | null, day: "today" | "tomorrow" = "today"): string {
  if (mealType) {
    const found = meals.filter(meal => meal.mealType === mealType).map(meal => meal.meal);
    if (found.length === 0) return `There's nothing on the meal plan for ${mealType} ${day}.`;
    return `${capitalize(mealType)} ${day} is ${joinForSpeech(found)}.`;
  }
  if (meals.length === 0) return `There's nothing on the meal plan for ${day}.`;
  const sorted = [...meals].sort((a, b) => MEAL_ORDER.indexOf(a.mealType) - MEAL_ORDER.indexOf(b.mealType));
  return `${capitalize(day)}'s meals: ${joinForSpeech(sorted.map(meal => `${meal.mealType}, ${meal.meal}`))}.`;
}

export function calendarReply(events: SpokenEvent[], day: "today" | "tomorrow" = "today"): string {
  if (events.length === 0) return `There's nothing on the calendar ${day}.`;
  const items = events.map(event => (event.allDay || !event.time ? `${event.title}, all day` : `${event.title} at ${event.time}`));
  return `${events.length === 1 ? "There's 1 thing" : `There are ${events.length} things`} on the calendar ${day}: ${capList(items, "events")}.`;
}

/** "It's 5:30." from the screen's "HH:MM". */
export function timeReply(localTime: string): string {
  return `It's ${speakTime(localTime)}.`;
}

/** "Today is Friday, December 11th." */
export function dateReply(now: Date, timeZone: string): string {
  const parts = new Intl.DateTimeFormat("en-US", { weekday: "long", month: "long", day: "numeric", timeZone }).formatToParts(now);
  const get = (type: string) => parts.find(part => part.type === type)?.value ?? "";
  const day = Number(get("day"));
  const suffix = day % 100 >= 11 && day % 100 <= 13 ? "th" : ["th", "st", "nd", "rd"][day % 10] ?? "th";
  return `Today is ${get("weekday")}, ${get("month")} ${day}${suffix}.`;
}

/**
 * Takes the household's wake name off the front of what was heard ("Hey
 * Homie, set a timer" → "set a timer"), so saying it again doesn't stop a
 * plain command from matching. The name's last word alone counts too
 * ("Homie, …" for "Hey Homie"), and so do the spellings transcription gives
 * a name ending in a vowel sound ("Homey", "Homy", "Hommie" for "Homie"):
 * left on, "Homey, add popcorn to the list" matched nothing.
 */
export function stripWakeName(heard: string, wakeName: string | null | undefined): string {
  if (!wakeName) return heard;
  const words = wakeName.toLowerCase().replace(/[^a-z' ]+/g, " ").split(" ").filter(Boolean);
  if (!words.length) return heard;
  const escape = (word: string) => {
    const ending = /^([a-z']*[^aeiouy'])(ie|y|ey|ee|i)$/.exec(word);
    if (!ending || ending[1].length < 2) return word.replace(/'/g, "'?");
    const base = ending[1].replace(/'/g, "'?");
    return `${base.slice(0, -1)}${base.slice(-1)}{1,2}(?:ie|y|ey|ee|i)`;
  };
  const name = words.map(escape).join("[\\s,.!-]+");
  const last = escape(words[words.length - 1]);
  const pattern = new RegExp(`^\\s*(?:(?:hey|hi|ok|okay)[\\s,.!-]+)?(?:${name}|${last})\\b[\\s,.!?-]*`, "i");
  const stripped = heard.replace(pattern, "");
  return stripped.trim() ? stripped.trim() : heard;
}

export interface SpokenDeparture { name: string; time: string }
/** An event today with a parent's travel time: leave at `leaveBy` ("HH:MM") for `title`. */
export interface SpokenLeave { title: string; leaveBy: string }

/** How long until a time today, said plainly: "now", "in 12 minutes", "at 7:10". */
function untilPhrase(minutesLeft: number, time: string): string {
  if (minutesLeft <= 0) return "now";
  if (minutesLeft === 1) return "in 1 minute";
  if (minutesLeft < 60) return `in ${minutesLeft} minutes, at ${speakTime(time)}`;
  return `at ${speakTime(time)}`;
}

/**
 * "When's the bus" / "when do we need to leave": today's departures still to
 * come (a few minutes' grace after one is due) and "leave by" times for
 * today's events a parent set a travel time for. `configured` is false when
 * the household has no departures and no travel times at all.
 */
export function departuresReply(departures: SpokenDeparture[], leaves: SpokenLeave[], nowTime: string | null, configured: boolean): string {
  const now = nowTime ? toMinutes(nowTime) : null;
  const left = (time: string) => (toMinutes(time) ?? 0) - (now ?? 0);
  const upcoming = departures.filter(item => now === null || left(item.time) >= -3).sort((a, b) => a.time.localeCompare(b.time));
  const leaving = leaves.filter(item => now === null || left(item.leaveBy) >= -3).sort((a, b) => a.leaveBy.localeCompare(b.leaveBy));
  if (upcoming.length === 0 && leaving.length === 0) {
    return configured ? "There's nothing to leave for on the schedule for the rest of today."
      : "No departure times are set up yet. A parent can add them in the HomeHub app.";
  }
  const sentences = upcoming.slice(0, 3).map(item => {
    const when = untilPhrase(left(item.time), item.time);
    return when === "now" ? `${item.name}: it's time to go now.` : `${item.name} is ${when}.`;
  });
  for (const item of leaving.slice(0, 2)) {
    const minutes = left(item.leaveBy);
    sentences.push(minutes <= 0 ? `Time to leave for ${item.title}.` : `Leave by ${speakTime(item.leaveBy)} for ${item.title}${minutes < 60 ? `, in ${minutes} minute${minutes === 1 ? "" : "s"}` : ""}.`);
  }
  return sentences.join(" ");
}

export function remindersReply(reminders: SpokenReminder[], nowTime: string | null): string {
  const now = nowTime ? toMinutes(nowTime) : null;
  const upcoming = reminders
    .filter(reminder => !reminder.doneToday && (now === null || (toMinutes(reminder.time) ?? 0) >= now))
    .sort((a, b) => a.time.localeCompare(b.time));
  if (upcoming.length === 0) return "There are no more reminders today.";
  const items = upcoming.map(reminder => `${reminder.personName ? `${reminder.personName.split(" ")[0]}, ` : ""}${reminder.title} at ${speakTime(reminder.time)}`);
  return `${upcoming.length === 1 ? "There's 1 reminder" : `There are ${upcoming.length} reminders`} left today: ${capList(items, "reminders")}.`;
}

/** WMO weather codes, as Open-Meteo returns them. */
export function weatherWords(code: number): string {
  if (code === 0) return "clear";
  if (code <= 2) return "partly cloudy";
  if (code === 3) return "cloudy";
  if (code === 45 || code === 48) return "foggy";
  if (code >= 51 && code <= 57) return "drizzly";
  if ((code >= 61 && code <= 67) || (code >= 80 && code <= 82)) return "rainy";
  if ((code >= 71 && code <= 77) || code === 85 || code === 86) return "snowy";
  if (code >= 95) return "stormy";
  return "mixed";
}

export function weatherReply(weather: SpokenWeather | null): string {
  if (!weather) return "The weather isn't set up on this screen yet.";
  const rain = weather.rainChancePct >= 20 ? ` There's a ${Math.round(weather.rainChancePct)} percent chance of rain.` : "";
  return `It's ${Math.round(weather.temperatureF)} degrees and ${weatherWords(weather.code)}, with a high of ${Math.round(weather.highF)} and a low of ${Math.round(weather.lowF)}.${rain}`;
}

export function todayReply(parts: {
  weather: SpokenWeather | null;
  events: SpokenEvent[] | null;
  chores: SpokenChore[];
  meals: SpokenMeal[];
  reminders: SpokenReminder[];
  nowTime: string | null;
}): string {
  const sentences: string[] = [];
  if (parts.weather) sentences.push(weatherReply(parts.weather));
  if (parts.events) sentences.push(calendarReply(parts.events));
  const dinner = parts.meals.filter(meal => meal.mealType === "dinner");
  if (dinner.length > 0) sentences.push(mealsReply(parts.meals, "dinner"));
  sentences.push(choresReply(parts.chores, false));
  const reminders = remindersReply(parts.reminders, parts.nowTime);
  if (!reminders.startsWith("There are no")) sentences.push(reminders);
  return sentences.join(" ");
}

// ---------------------------------------------------------------------------
// Music: turning a music action into one playback command (or a reply)

/** What voice says after starting a search result. */
export function searchPlayReply(result: { type: MusicKind; name: string; subtitle: string }, allowExplicit: boolean, where: string): string {
  switch (result.type) {
    case "track": return `Playing ${result.name}${result.subtitle ? ` by ${result.subtitle.split(", ")[0]}` : ""}${where}.`;
    case "artist": return allowExplicit ? `Playing ${result.name}${where}.` : `Playing songs by ${result.name}${where}.`;
    case "album": return `Playing the album ${result.name}${where}.`;
    case "playlist": return `Playing the playlist ${result.name}${where}.`;
  }
}

/**
 * What voice says after starting the clean version of an explicit song that
 * was asked for. The song and artist are Spotify's words, so this line is
 * moderated like any reply (never an own line).
 */
export function cleanVersionReply(song: { title: string; artist: string }, where: string): string {
  return `Playing the clean version of ${song.title}${song.artist ? ` by ${song.artist}` : ""}${where}.`;
}

/** The song asked for is explicit and Spotify has no clean version of it: nothing plays in its place. */
export const NO_CLEAN_VERSION_REPLY = "That song is explicit, and Spotify doesn't have a clean version. Want something else?";

export interface VoiceSpeaker { id: string; name: string; isActive: boolean; volumePercent: number | null; supportsVolume: boolean }
/** `aliases`: what the family calls it (Settings → Music → Playlists); `people`: whose it is (first names, "Family"). */
export interface VoicePlaylist { id: string; name: string; aliases?: string[]; people?: string[] }
export interface VoiceMusicState {
  nowPlaying: { isPlaying: boolean; title: string; subtitle: string; speaker: VoiceSpeaker | null } | null;
  speakers: VoiceSpeaker[];
  playlists: VoicePlaylist[];
}

/** The same shapes lib/kioskMusic.ts's parseMusicCommand accepts. */
export type VoiceMusicCommand =
  | { kind: "play"; playlistId: string | null; deviceId: string | null }
  | { kind: "pause" }
  | { kind: "next" }
  | { kind: "previous" }
  | { kind: "volume"; percent: number };

export type MusicPlan =
  | { kind: "reply"; reply: string }
  | { kind: "command"; command: VoiceMusicCommand; reply: string }
  // Not one of the household's playlists: search Spotify and play the best result (routes/kioskVoice.ts).
  | { kind: "search"; query: string; prefer: MusicKind | null; deviceId: string | null; where: string };

type MusicAction = Extract<VoiceAction, { type: "music.control" | "music.volume" | "music.playlist" | "music.status" }>;

export type MusicPick =
  | { kind: "reply"; reply: string }
  | { kind: "playlist"; id: string; name: string }
  | { kind: "search"; query: string; prefer: MusicKind | null };

/**
 * What "play <name>" means: one of the household's own playlists when the
 * name matches one, otherwise a Spotify search for it.
 */
/** Every way a household playlist can be said: its name, its spoken names, and each with whose it is in front. */
function playlistLabels(playlist: VoicePlaylist, spokenOnly = false): string[] {
  const base = spokenOnly ? playlist.aliases ?? [] : [playlist.name, ...(playlist.aliases ?? [])];
  return [...base, ...(playlist.people ?? []).flatMap(person => base.map(label => `${person} ${label}`))];
}

/** A playlist name to say aloud: names can come from other people's Spotify accounts, so long ones are cut. */
function sayName(name: string): string {
  return name.length > 60 ? `${name.slice(0, 57).trimEnd()}…` : name;
}

/** How a playlist is said back: "Emily's Workout" when the name doesn't already say whose. */
function playlistSpoken(playlist: VoicePlaylist): string {
  const person = playlist.people?.[0];
  if (!person || person === "Family" || playlist.name.toLowerCase().includes(person.toLowerCase())) return sayName(playlist.name);
  return `${person}'s ${sayName(playlist.name)}`;
}

/** The household playlist best fitting what was said, by name, spoken name and whose it is. */
export function matchPlaylist(spoken: string, playlists: VoicePlaylist[], minScore = 0.5, spokenOnly = false): NameMatch<VoicePlaylist> {
  const said = choreWords(spoken);
  if (said.length === 0) return { kind: "none" };
  const scored = playlists
    .map(item => ({ item, score: Math.max(0, ...playlistLabels(item, spokenOnly).map(label => nameScore(said, label))) }))
    .filter(entry => entry.score >= minScore).sort((a, b) => b.score - a.score);
  if (scored.length === 0) return { kind: "none" };
  const top = scored.filter(entry => scored[0].score - entry.score < 0.04);
  if (top.length === 1) return { kind: "match", item: top[0].item };
  return { kind: "ambiguous", options: top.map(entry => entry.item) };
}

function didYouMean(options: VoicePlaylist[]): MusicPick {
  return { kind: "reply", reply: `Did you mean ${joinForSpeech(options.slice(0, 3).map(playlistSpoken)).replace(/ and /, " or ")}?` };
}

export function pickMusic(action: Extract<VoiceAction, { type: "music.playlist" }>, playlists: VoicePlaylist[]): MusicPick {
  const search: MusicPick = { kind: "search", query: action.name, prefer: action.prefer };
  // Just a person ("play Holden's music", "play Emily's playlists"): their one playlist, or which of them.
  const words = choreWords(action.name).filter(word => !["playlist", "music", "song", "mix", "list"].includes(word));
  if (words.length === 1) {
    const theirs = playlists.filter(item => (item.people ?? []).some(person => stem(person.toLowerCase()) === words[0]));
    const named = theirs.length > 0 && !playlists.some(item => choreWords(item.name).join(" ") === words[0]);
    if (named && theirs.length === 1) return { kind: "playlist", id: theirs[0].id, name: playlistSpoken(theirs[0]) };
    if (named) return { kind: "reply", reply: `Which one: ${joinForSpeech(theirs.slice(0, 3).map(item => sayName(item.name))).replace(/ and /, " or ")}?` };
  }
  // "The album…", "songs by…", "the song…" ask for something else than a playlist, unless "… music"
  // is exactly a spoken name the family gave one of theirs ("my dinner music" is heard as an artist).
  if (action.prefer && action.prefer !== "playlist") {
    if (action.prefer === "artist") {
      for (const form of [`${action.name} music`, action.name]) {
        const exact = matchPlaylist(form, playlists, 0.99, true);
        if (exact.kind === "match") return { kind: "playlist", id: exact.item.id, name: playlistSpoken(exact.item) };
      }
    }
    return search;
  }
  const found = matchPlaylist(action.name, playlists);
  if (found.kind === "ambiguous") return didYouMean(found.options);
  if (found.kind === "match") return { kind: "playlist", id: found.item.id, name: playlistSpoken(found.item) };
  // Nothing by spelling: one of the household's playlists that sounds like it ("holey's" for "Hailey's Mix").
  // Only a close guess unless they said "playlist", so a real search isn't taken over.
  const spokenForms = playlists.flatMap(item => [item.name, ...(item.aliases ?? [])].map(label => ({ item, label })));
  const heard = pickSoundAlike(action.name, spokenForms, form => form.label, { partOfName: true, minScore: action.prefer === "playlist" ? 0.64 : 0.85 });
  if (heard.kind === "match") return { kind: "playlist", id: heard.item.item.id, name: playlistSpoken(heard.item.item) };
  if (heard.kind === "ambiguous") {
    const options = [...new Map(heard.options.map(form => [form.item.id, form.item])).values()];
    if (options.length === 1) return { kind: "playlist", id: options[0].id, name: playlistSpoken(options[0]) };
    return didYouMean(options);
  }
  return search;
}

/**
 * Decides what one music action should do, given what Spotify says right now.
 * Speakers and playlists are only ever the household's own, as listed.
 */
/**
 * Spotify problems that mean playing can't work until a parent does something.
 * Anything else (a slow or busy Spotify) is no reason not to try.
 */
export function musicBlockedBy(problem: string): boolean {
  return problem === "not_connected" || problem === "reconnect" || problem === "premium";
}

/**
 * `unknownPlayer`: what's playing couldn't be read just now, so nothing is
 * known about speakers. Commands go to Spotify as they are (it plays on the
 * active speaker, or says there's none), and only volume steps, which need
 * the current volume, are given up.
 */
export function planMusic(action: MusicAction, state: VoiceMusicState, options: { unknownPlayer?: boolean } = {}): MusicPlan {
  if (options.unknownPlayer && action.type !== "music.status") {
    const unknownWhere = action.speaker ? ` on ${action.speaker}` : "";
    if (action.type === "music.playlist") {
      const pick = pickMusic(action, state.playlists);
      if (pick.kind === "reply") return pick;
      if (pick.kind === "search") return { kind: "search", query: pick.query, prefer: pick.prefer, deviceId: null, where: "" };
      return { kind: "command", command: { kind: "play", playlistId: pick.id, deviceId: null }, reply: `Playing ${pick.name}.` };
    }
    if (action.type === "music.control") {
      if (action.command === "play") return { kind: "command", command: { kind: "play", playlistId: null, deviceId: null }, reply: "Playing." };
      if (action.command === "pause") return { kind: "command", command: { kind: "pause" }, reply: "Paused." };
      if (action.command === "next") return { kind: "command", command: { kind: "next" }, reply: "Skipping." };
      return { kind: "command", command: { kind: "previous" }, reply: "Going back." };
    }
    if (action.change === "set" && action.percent !== null && action.percent !== undefined) {
      const percent = Math.max(0, Math.min(100, Math.round(action.percent)));
      return { kind: "command", command: { kind: "volume", percent }, reply: percent === 0 ? "Muted." : `Volume ${Math.round(percent / 10)}.` };
    }
    return { kind: "reply", reply: `Spotify didn't say how loud it is${unknownWhere} just now, so I couldn't turn it ${action.change}. Try again in a moment.` };
  }
  if (action.type === "music.status") {
    const playing = state.nowPlaying;
    if (!playing || !playing.title) return { kind: "reply", reply: "Nothing is playing right now." };
    const by = playing.subtitle ? ` by ${playing.subtitle}` : "";
    const where = playing.speaker ? ` on ${playing.speaker.name}` : "";
    return { kind: "reply", reply: `${playing.isPlaying ? "This is" : "Paused on"} ${playing.title}${by}${where}.` };
  }

  const active = state.nowPlaying?.speaker ?? state.speakers.find(speaker => speaker.isActive) ?? null;
  let speaker: VoiceSpeaker | null = null;
  if (action.speaker) {
    const found = matchByName(action.speaker, state.speakers, item => item.name);
    if (found.kind === "none") {
      return { kind: "reply", reply: placeNotFoundReply(action.speaker, state.speakers.map(item => item.name)) };
    }
    if (found.kind === "ambiguous") {
      return { kind: "reply", reply: `Which speaker: ${joinForSpeech(found.options.slice(0, 3).map(item => item.name)).replace(/ and /, " or ")}?` };
    }
    speaker = found.item;
  }
  const where = speaker ? ` on ${speaker.name}` : "";
  // Pause, skip and volume only reach the speaker that's playing.
  const notThere = speaker && (!active || active.id !== speaker.id)
    ? { kind: "reply" as const, reply: `Music isn't playing on ${speaker.name} right now.` }
    : null;

  if (action.type === "music.playlist") {
    const pick = pickMusic(action, state.playlists);
    if (pick.kind === "reply") return pick;
    if (!speaker && !active) {
      return { kind: "reply", reply: `Which speaker? Say something like "play ${pick.kind === "playlist" ? pick.name : action.name} in the kitchen".` };
    }
    if (pick.kind === "search") return { kind: "search", query: pick.query, prefer: pick.prefer, deviceId: speaker?.id ?? null, where };
    return { kind: "command", command: { kind: "play", playlistId: pick.id, deviceId: speaker?.id ?? null }, reply: `Playing ${pick.name}${where}.` };
  }

  if (action.type === "music.control") {
    if (action.command === "play") {
      if (!speaker && !active) return { kind: "reply", reply: "Which speaker? Say something like \"play music in the kitchen\"." };
      return { kind: "command", command: { kind: "play", playlistId: null, deviceId: speaker?.id ?? null }, reply: `Playing${where}.` };
    }
    if (notThere) return notThere;
    if (!active) return { kind: "reply", reply: "Nothing is playing right now." };
    if (action.command === "pause") return { kind: "command", command: { kind: "pause" }, reply: "Paused." };
    if (action.command === "next") return { kind: "command", command: { kind: "next" }, reply: "Skipping." };
    return { kind: "command", command: { kind: "previous" }, reply: "Going back." };
  }

  // Volume
  if (notThere) return notThere;
  if (!active) return { kind: "reply", reply: "Nothing is playing right now." };
  if (!active.supportsVolume) return { kind: "reply", reply: `${active.name} doesn't let me change its volume.` };
  const current = active.volumePercent ?? 50;
  const step = action.percent ?? VOLUME_STEP;
  const target = action.change === "set" ? (action.percent ?? current)
    : action.change === "up" ? current + step : current - step;
  const percent = Math.max(0, Math.min(100, Math.round(target)));
  if (action.change !== "set" && percent === current) {
    return { kind: "reply", reply: percent === 100 ? "It's already as loud as it goes." : "It's already as quiet as it goes." };
  }
  return { kind: "command", command: { kind: "volume", percent }, reply: percent === 0 ? "Muted." : `Volume ${Math.round(percent / 10)}.` };
}
