// In-memory request limits for the wall screen's voice endpoints. Speech to
// text costs money per call and the screen has no sign-in, so every limit is
// both per household and across the whole server. Never per IP address (see
// CLAUDE.md "Wall screen" for why).

export class SlidingWindowLimiter {
  private hits = new Map<string, number[]>();

  constructor(private readonly limit: number, private readonly windowMs: number) {}

  private recent(key: string, now: number): number[] {
    const kept = (this.hits.get(key) ?? []).filter(at => now - at < this.windowMs);
    if (kept.length === 0) this.hits.delete(key);
    else this.hits.set(key, kept);
    return kept;
  }

  /** Whether another request fits, without counting it. */
  allows(key: string, now = Date.now()): boolean {
    return this.recent(key, now).length < this.limit;
  }

  record(key: string, now = Date.now()): void {
    const kept = this.recent(key, now);
    kept.push(now);
    this.hits.set(key, kept);
  }
}

export interface LimitRule {
  limiter: SlidingWindowLimiter;
  /** false means one bucket shared by every household. */
  perHousehold: boolean;
}

/** Whether every rule would allow another request now, without counting it. */
export function voiceSlotFree(rules: LimitRule[], householdId: number, now = Date.now()): boolean {
  return rules.every(rule => rule.limiter.allows(rule.perHousehold ? `household:${householdId}` : "all", now));
}

/**
 * Counts the request against every rule if all of them allow it. Returns
 * false (and counts nothing) if any rule is full.
 */
export function takeVoiceSlot(rules: LimitRule[], householdId: number, now = Date.now()): boolean {
  const keyFor = (rule: LimitRule) => (rule.perHousehold ? `household:${householdId}` : "all");
  if (!rules.every(rule => rule.limiter.allows(keyFor(rule), now))) return false;
  for (const rule of rules) rule.limiter.record(keyFor(rule), now);
  return true;
}

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

// gpt-transcribe bills by audio length, $0.0045 a minute (2026-12; check
// current pricing). lib/voiceAudio.ts caps WAV at 12 seconds and
// compressed clips at 256 KB. A normal 10-second clip costs about $0.00075.
// The worst case is someone deliberately encoding at opus's lowest bitrate
// (6 kbps), which fits about 5.8 minutes into 256 KB, or about $0.026 a clip.
// It holds because the call never retries and WAV must be plain PCM or float.
// With the daily caps below that is at most about $2.60 a day per household
// and $7.80 a day for the whole server. Normal use costs cents.
// 15 a minute (not 10): a turn can use up to 3 (two early tries thrown away when
// someone pauses mid-sentence, then the clip), so a quick conversation fits.
// The daily caps, which bound the cost above, are unchanged.
export const TRANSCRIBE_LIMITS: LimitRule[] = [
  { limiter: new SlidingWindowLimiter(15, MINUTE), perHousehold: true },
  { limiter: new SlidingWindowLimiter(100, DAY), perHousehold: true },
  { limiter: new SlidingWindowLimiter(30, MINUTE), perHousehold: false },
  { limiter: new SlidingWindowLimiter(300, DAY), perHousehold: false },
];

/**
 * Seconds of something (live audio) in a sliding window, per key: a budget
 * spent as it's used, so several streams at once see what's left.
 */
export class SecondsBudget {
  private spent = new Map<string, Array<{ at: number; seconds: number }>>();

  constructor(private readonly seconds: number, private readonly windowMs: number) {}

  /** Seconds still free in the window. */
  left(key: string, now = Date.now()): number {
    const kept = (this.spent.get(key) ?? []).filter(entry => now - entry.at < this.windowMs);
    if (kept.length === 0) this.spent.delete(key);
    else this.spent.set(key, kept);
    return Math.max(0, this.seconds - kept.reduce((sum, entry) => sum + entry.seconds, 0));
  }

  spend(key: string, seconds: number, now = Date.now()): void {
    if (!(seconds > 0)) return;
    const kept = this.spent.get(key) ?? [];
    kept.push({ at: now, seconds });
    this.spent.set(key, kept);
  }
}

// Live transcription (gpt-live-transcribe over the Realtime API, relayed by
// routes/kioskLiveTranscribe.ts) bills by audio streamed: $0.017 a minute
// (2026-12; check current pricing). Audio goes only while someone is
// talking in a turn, at most 12 s a stream, never retried. Each stream also
// takes one TRANSCRIBE_LIMITS slot, so those request caps cover both ways
// of transcribing. On top, seconds streamed a day: 15 minutes per household
// (about $0.26) and 45 minutes for the whole server (about $0.77). A usual
// turn streams 2–5 s (about $0.001); 30 turns a day is about $1 a month.
export const LIVE_STREAM_MAX_SECONDS = 12;
export const LIVE_SECONDS = {
  household: new SecondsBudget(15 * 60, DAY),
  all: new SecondsBudget(45 * 60, DAY),
};
// Opening the stream's connection (free on its own, but each one is checked
// against the database): per household and for the whole server.
export const LIVE_OPEN_LIMITS: LimitRule[] = [
  { limiter: new SlidingWindowLimiter(20, MINUTE), perHousehold: true },
  { limiter: new SlidingWindowLimiter(60, MINUTE), perHousehold: false },
];

// Reminders added by voice (anyone at the screen can do it), so a kid can't
// fill the household's reminder list.
export const VOICE_REMINDER_LIMITS: LimitRule[] = [
  { limiter: new SlidingWindowLimiter(10, DAY), perHousehold: true },
];

// Grocery asks made by voice ("add Takis to the grocery list for Holden").
// They only wait for a parent, but anyone in the room can say one, so voice
// gets its own small daily allowance inside the 15 a day all asks share.
export const VOICE_GROCERY_LIMITS: LimitRule[] = [
  { limiter: new SlidingWindowLimiter(10, DAY), perHousehold: true },
];

// Kids' reminders and grocery requests typed at the wall screen: every
// attempt, flagged or not, before the moderation call.
export const SCREEN_REQUEST_LIMITS: LimitRule[] = [
  { limiter: new SlidingWindowLimiter(10, MINUTE), perHousehold: true },
  { limiter: new SlidingWindowLimiter(40, DAY), perHousehold: true },
  { limiter: new SlidingWindowLimiter(300, DAY), perHousehold: false },
];

// Commands are free (no AI) but can write reminders and check off chores.
export const COMMAND_LIMITS: LimitRule[] = [
  { limiter: new SlidingWindowLimiter(20, MINUTE), perHousehold: true },
  { limiter: new SlidingWindowLimiter(60, MINUTE), perHousehold: false },
];

// The AI step (lib/voiceAi.ts): one "AI request" is one spoken request that
// the pattern matcher couldn't handle. It is at most 3 gpt-6.1-terra rounds
// (about 4,000 input tokens each: rules, tools and the week's household
// data; at most 800 output tokens), never retried, plus free moderation.
// At $1 / $5 per million tokens that's about half a cent for a usual
// request and at most about 3 cents. /command also takes typed text, so a
// paired screen can reach this without transcribing: these caps, not the
// transcribe ones, are what bound it. Worst case about $1.80 a day per
// household and $6 a day for the whole server.
export const AI_LIMITS: LimitRule[] = [
  { limiter: new SlidingWindowLimiter(10, MINUTE), perHousehold: true },
  { limiter: new SlidingWindowLimiter(60, DAY), perHousehold: true },
  { limiter: new SlidingWindowLimiter(30, MINUTE), perHousehold: false },
  { limiter: new SlidingWindowLimiter(200, DAY), perHousehold: false },
];

// Online lookups by voice (lib/voiceWebLookup.ts), on top of AI_LIMITS (a
// lookup is always inside an AI request, so those still count it). One
// lookup is one gpt-6.1-terra call with OpenAI's web_search tool: a search
// is billed per call (about a cent; check current pricing) plus the search
// results it reads as input tokens (low context size, at most 2 searches,
// 500 output tokens), never retried. Roughly 1–3 cents each: at most about
// $0.90 a day per household and $4.50 for the whole server.
export const WEB_LOOKUP_LIMITS: LimitRule[] = [
  { limiter: new SlidingWindowLimiter(4, MINUTE), perHousehold: true },
  { limiter: new SlidingWindowLimiter(30, DAY), perHousehold: true },
  { limiter: new SlidingWindowLimiter(15, MINUTE), perHousehold: false },
  { limiter: new SlidingWindowLimiter(150, DAY), perHousehold: false },
];

// Speaking (lib/voiceSpeech.ts): one line read aloud by gpt-realtime-2.1-mini,
// $20 per million audio output tokens. A usual reply (a few seconds) is
// roughly half a cent, and repeated lines (reminders, "Done.") come from the
// cache for free. Longer replies go in two calls (first sentence, then the
// rest). One call is capped at 1,000 output tokens (at most about 2 cents)
// and is never retried. Worst case about $4 a day per household and $12 for
// the whole server, plus Settings samples (below, at most about $0.80 a day
// server-wide); the log records each call's token use (never its text) so
// the estimate can be checked against real use.
export const SPEECH_LIMITS: LimitRule[] = [
  // Doubled when replies started being spoken in two parts (first sentence,
  // then the rest): the same audio, so about the same cost, in twice the calls.
  { limiter: new SlidingWindowLimiter(40, MINUTE), perHousehold: true },
  { limiter: new SlidingWindowLimiter(200, DAY), perHousehold: true },
  { limiter: new SlidingWindowLimiter(80, MINUTE), perHousehold: false },
  { limiter: new SlidingWindowLimiter(600, DAY), perHousehold: false },
];

// The game hype (the wall screen's "Hype us up!" button; lib/kioskGameHype.ts
// on the web), each part sent to /kiosk/voice/speak-stream with `hype: true`
// and moderated like any line the server didn't write. A usual show is the
// family's lineup and a script: about 85 seconds in at most 20 parts. A
// supplied pregame show (lib/gameShows.ts) is the lineup and up to 24 lines
// of at most 180 characters (2,200 together), one part each, plus "Skol!" in
// both voices: three to four minutes in at most 34 parts. The show asks for
// the first two parts at once and then one as each line starts, so it never
// makes 30 in a minute.
//
// A part made fresh counts against these on top of SPEECH_LIMITS (so hype
// alone can use at most 100 of a household's 200 a day); a part from the cache
// is free. Playing a game again costs only its lineup, which is mixed up afresh
// each time (at most 2 parts of a supplied show); the show or script itself
// comes from the cache (a deploy, or a busy day filling it, means it's made
// again). The pop-up comes up for at most 3 games a day, 3 plays each: at the
// very most 93 fresh parts, which fits the daily cap of 100 (test:game-shows
// plays all nine). A part is about 12 seconds of audio at most (about 280 output
// tokens, half a cent; 1,000 tokens, 2 cents, is the hard cap per call), and a
// whole supplied show about 9 cents. Worst case about $0.55 a day per
// household ($2 if every call hit the token cap) and $1.70 for the whole
// server ($6), all inside SPEECH_LIMITS' own worst case.
//
// Each rule sits below SPEECH_LIMITS' matching one (40/200 per household,
// 80/600 server-wide), since both are always checked: one above it would never
// take effect (security review of #301: a server-wide 90 a minute never did).
export const HYPE_SPEECH_LIMITS: LimitRule[] = [
  { limiter: new SlidingWindowLimiter(30, MINUTE), perHousehold: true },
  { limiter: new SlidingWindowLimiter(100, DAY), perHousehold: true },
  { limiter: new SlidingWindowLimiter(60, MINUTE), perHousehold: false },
  { limiter: new SlidingWindowLimiter(300, DAY), perHousehold: false },
];

// Saving a pregame show (routes/gameShows.ts; parents and the owner's
// assistant): each save that changes one is a free moderation call.
export const GAME_SHOW_WRITE_LIMITS: LimitRule[] = [
  { limiter: new SlidingWindowLimiter(60, DAY), perHousehold: true },
  { limiter: new SlidingWindowLimiter(300, DAY), perHousehold: false },
];

// Saving an item for the family news (routes/newsItems.ts), the same way.
export const NEWS_ITEM_WRITE_LIMITS: LimitRule[] = [
  { limiter: new SlidingWindowLimiter(60, DAY), perHousehold: true },
  { limiter: new SlidingWindowLimiter(300, DAY), perHousehold: false },
];

/** What a hype part made fresh is counted against: the usual speech limits and the hype's own. */
export const HYPE_SPEECH_RULES: LimitRule[] = [...SPEECH_LIMITS, ...HYPE_SPEECH_LIMITS];

// The family news (home-hub-web lib/kioskNewsShow.ts): one show a day of at
// most 56 lines and 4,100 characters (about 2 minutes on a school day, 4 on a
// day off), one part each, made by a tap
// and asked for like a pregame show's (`news: true` instead of `hype`). Its own
// cap, on top of the unchanged SPEECH_LIMITS, so it can't use up a game day's
// 100 hype parts; later plays that day come from the cache, but for a line
// whose fact changed. The news at its cap, 75, and the busiest game day's 93
// come to 168 of a household's 200, leaving Homie 32 (test:game-shows plays
// both in one day); at both caps, 25. After a deploy the cache is gone, but so
// are these counts. About 12 cents a show, 17 for the longest. Each rule sits below SPEECH_LIMITS' matching one, as above.
export const NEWS_SPEECH_LIMITS: LimitRule[] = [
  { limiter: new SlidingWindowLimiter(30, MINUTE), perHousehold: true },
  // 18 hours, not a day: the news plays between 6 and 11 AM, so it's still 75 a morning, and yesterday's show can't
  // use up a show played earlier this morning (security review, 2026-12-28).
  { limiter: new SlidingWindowLimiter(75, 18 * 60 * MINUTE), perHousehold: true },
  { limiter: new SlidingWindowLimiter(60, MINUTE), perHousehold: false },
  { limiter: new SlidingWindowLimiter(300, DAY), perHousehold: false },
];
/** What a line of the family news made fresh is counted against. */
export const NEWS_SPEECH_RULES: LimitRule[] = [...SPEECH_LIMITS, ...NEWS_SPEECH_LIMITS];

// "Tablet's own voice" (Settings → Voice): the tablet speaks, and a line the
// server didn't write is only moderated first (/kiosk/voice/speak-check). A
// moderation call is free, so these only stop a paired screen from hammering
// OpenAI; the same lines in the OpenAI voice fit SPEECH_LIMITS.
export const SPEECH_CHECK_LIMITS: LimitRule[] = [
  { limiter: new SlidingWindowLimiter(40, MINUTE), perHousehold: true },
  { limiter: new SlidingWindowLimiter(400, DAY), perHousehold: true },
  { limiter: new SlidingWindowLimiter(120, MINUTE), perHousehold: false },
  { limiter: new SlidingWindowLimiter(3_000, DAY), perHousehold: false },
];

// "Play a sample" in Settings (signed-in admins), each voice cached after its first play.
export const SPEECH_SAMPLE_LIMITS: LimitRule[] = [
  { limiter: new SlidingWindowLimiter(20, DAY), perHousehold: true },
  { limiter: new SlidingWindowLimiter(40, DAY), perHousehold: false },
];
