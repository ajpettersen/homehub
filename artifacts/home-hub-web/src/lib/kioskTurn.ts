// End of turn for the wall screen's voice: from a transcript of the clip so
// far, has the person finished talking? Used to end the turn early when
// they have, and to wait longer when they trail off.

// Words a request doesn't end on. Kept short on purpose: "turn the music
// on", "what time it is", "what's soccer at" all end on words that look
// unfinished, and waiting longer there would only slow them down.
const TRAILING = /(?:^|\s)(?:and|or|but|because|if|when|until|the|a|an|to|for|of|with|my|your|our|his|her|their|um+|uh+|er+|it's|i'm|can|could|would)[\s.,!?…-]*$/i;
// One-word asks that are whole on their own; any other single word (the wake name, "Hey") waits for more.
const ONE_WORD_ASKS = /^(?:stop|pause|play|resume|skip|next|back|previous|louder|quieter|softer|shuffle|thanks|thank you|yes|yeah|yep|no|nope|cancel|done|okay|ok)[.!?]*$/i;

export type TurnEnd = "finished" | "unfinished" | "unsure";
/** Reads a transcript of the clip so far: has the person finished? */
export function turnEnd(text: string): TurnEnd {
  const words = text.trim();
  if (!words) return "unsure";
  if (/[,…]$|\.\.\.$|[-–—]$/.test(words) || TRAILING.test(words)) return "unfinished";
  if (!/\s/.test(words.replace(/[.!?]+$/, "")) && !ONE_WORD_ASKS.test(words)) return "unsure";
  return "finished";
}


/** The old fixed line between talking and quiet (a sound level, 0–1). */
export const FIXED_SPEECH_LEVEL = 0.035;
/** Never call anything quieter than this talking: room hiss in a silent kitchen. */
const MIN_SPEECH_LEVEL = 0.012;
/** Nor need more than this: music right next to the tablet. */
const MAX_SPEECH_LEVEL = 0.15;
/** Talking is this many times louder than the room's quietest moments lately. */
const ABOVE_ROOM = 2.5;
/** How far back "lately" goes: long enough to include the gaps between words. */
const ROOM_WINDOW_MS = 1_500;
/** Until this much sound has been heard, the room is unknown: use the old fixed line. */
const ROOM_LEARN_MS = 300;

/**
 * Is someone talking? Not a fixed level any more: a fan, a dishwasher or
 * lowered music never dropped below the old line, so the recording ran to
 * its 10 s cap, and a voice from across the room never got above it. The
 * line follows the quietest moments of the last 1.5 s (the room between
 * words) and sits 2.5 times above them, within 0.012–0.15.
 */
export function speechGate() {
  const recent: { at: number; level: number }[] = [];
  let heardMs = 0;
  let line = FIXED_SPEECH_LEVEL;
  return {
    /** One reading (ms of sound it covers, at: a clock in ms). True when it's talking. */
    loud(level: number, ms: number, at: number): boolean {
      // Judged against the room as it was before this reading, so a word can't raise its own bar.
      const talking = level > line;
      recent.push({ at, level });
      while (recent.length && at - recent[0].at > ROOM_WINDOW_MS) recent.shift();
      heardMs += ms;
      if (heardMs >= ROOM_LEARN_MS) {
        let room = Infinity;
        for (const reading of recent) room = Math.min(room, reading.level);
        line = Math.min(MAX_SPEECH_LEVEL, Math.max(MIN_SPEECH_LEVEL, room * ABOVE_ROOM));
      }
      return talking;
    },
    /** The current line, for tests and numbers. */
    line: () => line,
  };
}

/** A turn learns how loud the person who said the name or tapped is from their first this-much of talking. */
export const ASKER_LEARN_MS = 600;
/** Talking this far under the asker (a quarter of their level, -12 dB) is someone else in the room. */
export const ASKER_BELOW = 0.25;
/**
 * Talking at least this share of the asker's level (half, -6 dB) is surely
 * them, not someone else in the room: their pauses show under it even while
 * others keep talking (lib/kioskTurnListener.ts).
 */
export const ASKER_SURE = 0.5;

/**
 * Who's talking: the person who said the name or tapped Talk is usually the
 * nearest, loudest voice at the tablet. Once their level is known (the 80th
 * percentile of their first 0.6 s of talking, so a clatter can't set it;
 * a follow-up starts from the level the turn before learned, `known`),
 * talking well under it is someone else in the room, and doesn't keep the
 * turn going. On 2026-12-20 the whole family was in the kitchen: wake turns
 * never had their 0.8 s of quiet and ran to the 10 s cap with everyone's
 * words in them ("didn't catch that").
 */
export function askerGate(known = 0) {
  const learning: number[] = [];
  let learnedMs = known > 0 ? ASKER_LEARN_MS : 0;
  let level = known > 0 ? known : 0;
  return {
    /** A reading the room's gate called talking (level, ms of sound): is it the person who asked? */
    asker(reading: number, ms: number): boolean {
      if (learnedMs < ASKER_LEARN_MS) {
        learnedMs += ms;
        learning.push(reading);
        const sorted = [...learning].sort((a, b) => a - b);
        level = sorted[Math.floor(sorted.length * 0.8)] ?? reading;
        return true;
      }
      return reading >= level * ASKER_BELOW;
    },
    /** Surely the asker talking (at least `share` of their level; anything while it's still learning). */
    sure(reading: number, share = ASKER_SURE): boolean {
      return learnedMs < ASKER_LEARN_MS || reading >= level * share;
    },
    /** The asker's level once learned (0 before), for tests. */
    level: () => (learnedMs >= ASKER_LEARN_MS ? level : 0),
  };
}

/** Quiet this long after talking sends the clip so far for an early transcription. */
export const EARLY_CHECK_MS = 350;
/** Only once there's been this much talking. */
export const EARLY_MIN_SPEECH_MS = 400;
/**
 * Early tries a turn. Talking again throws a try away; the second covers
 * the pause mid-sentence that wake turns often have (see KioskVoice).
 */
export const EARLY_TRIES = 2;

/** Is it time for an early transcription? Never two at once, never more than EARLY_TRIES. */
export function earlyTryDue(state: { now: number; lastLoud: number; firstLoud: number; tries: number; inFlight: boolean }): boolean {
  return !state.inFlight && state.tries < EARLY_TRIES && state.firstLoud > 0
    && state.now - state.lastLoud >= EARLY_CHECK_MS && state.lastLoud - state.firstLoud >= EARLY_MIN_SPEECH_MS;
}
