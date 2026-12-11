// The wall screen's wake word. Listening happens only on the tablet
// (sherpa-onnx keyword spotting in the browser, files in
// home-hub-web/public/kiosk-wake/); the server only turns the name a parent
// typed into what that model listens for. The model hears sentencepiece
// pieces (gigaspeech, 500 pieces, upper case, a unigram model despite the
// file's name `bpe.model`), so the name is split the way that file would split it. Nothing here hears audio.
import { WAKE_VOCAB } from "./wakeWordVocab";

export const WAKE_NAME_MAX = 32;
export const WAKE_SENSITIVITY_DEFAULT = 5;

const SPACE = "▁"; // sentencepiece's word-start mark "▁"

const scores = new Map<string, number>(WAKE_VOCAB);
const MAX_PIECE = Math.max(...WAKE_VOCAB.map(([piece]) => [...piece].length));

/** Tidies what was typed: letters, spaces, apostrophes and hyphens; one space between words. */
export function normalizeWakeName(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const name = raw.normalize("NFKC").replace(/[‘’]/g, "'").replace(/\s+/g, " ").trim();
  if (name.length < 3 || name.length > WAKE_NAME_MAX) return null;
  if (!/^[A-Za-z][A-Za-z' -]*[A-Za-z]$/.test(name)) return null;
  const words = name.split(" ");
  if (words.length > 4 || words.some(word => !/[A-Za-z]/.test(word))) return null;
  return name;
}

/**
 * Splits text into the model's pieces the way sentencepiece's unigram model
 * does: of every way to cut each word ("▁" + the word) into known pieces,
 * the one whose pieces' scores add up highest. Null if a word can't be cut.
 */
function wordsOf(text: string): string[] {
  return text.toUpperCase().replace(/-/g, " ").split(/\s+/).filter(Boolean);
}

export function wakePieces(text: string): string[] | null {
  const words = wordsOf(text);
  const out: string[] = [];
  for (const word of words) {
    const chars = [...`${SPACE}${word}`];
    // best[i]: best score for the first i characters, and where its last piece starts.
    const best: Array<{ score: number; from: number } | null> = [{ score: 0, from: -1 }];
    for (let end = 1; end <= chars.length; end++) {
      best[end] = null;
      for (let from = Math.max(0, end - MAX_PIECE); from < end; from++) {
        const before = best[from];
        const score = scores.get(chars.slice(from, end).join(""));
        if (!before || score === undefined) continue;
        if (!best[end] || before.score + score > best[end]!.score) best[end] = { score: before.score + score, from };
      }
    }
    if (!best[chars.length]) return null;
    const pieces: string[] = [];
    for (let end = chars.length; end > 0; end = best[end]!.from) pieces.unshift(chars.slice(best[end]!.from, end).join(""));
    out.push(...pieces);
  }
  return out.length ? out : null;
}

/** Every way to cut one word into known pieces, best first (at most `limit`). */
function wordCuts(word: string, limit: number): Array<{ pieces: string[]; score: number }> {
  const chars = [...`${SPACE}${word}`];
  if (chars.length > 16) {
    const best = wakePieces(word);
    return best ? [{ pieces: best, score: 0 }] : [];
  }
  const found: Array<{ pieces: string[]; score: number }> = [];
  const walk = (from: number, pieces: string[], score: number) => {
    if (found.length > 400) return;
    if (from === chars.length) { found.push({ pieces, score }); return; }
    for (let end = from + 1; end <= Math.min(chars.length, from + MAX_PIECE); end++) {
      const piece = chars.slice(from, end).join("");
      const value = scores.get(piece);
      // A bare "▁" is a split the model practically never makes.
      if (value !== undefined && piece !== SPACE) walk(end, [...pieces, piece], score + value);
    }
  };
  walk(0, [], 0);
  return found.sort((a, b) => b.score - a.score).slice(0, limit);
}

/** Spellings that sound the same at the end of a name: Homie, Homey, Homy. */
function soundAlikes(word: string): string[] {
  const match = /^([A-Z']{2,}?)(IE|EY|Y)$/.exec(word);
  if (!match || word.length < 4) return [word];
  return [word, ...["IE", "EY", "Y"].map(end => match[1] + end).filter(other => other !== word)];
}

const MAX_SPELLINGS = 6;

/**
 * The piece sequences to listen for, best first. The model doesn't always
 * hear a name the way its spelling splits ("Homie" is often heard as
 * "HOME" + "Y"), so a name gets a few: its own split, the next-best splits
 * of each word, and sound-alike endings. All of them are the same wake.
 */
export function wakeSpellings(name: string): string[][] | null {
  const best = wakePieces(name);
  if (!best) return null;
  const perWord = wordsOf(name).map(word => {
    const options: string[][] = [];
    for (const spelling of soundAlikes(word)) {
      for (const cut of wordCuts(spelling, spelling === word ? 2 : 1)) options.push(cut.pieces);
    }
    return options.length ? options : null;
  });
  if (perWord.some(options => !options)) return [best];
  // Change one word at a time from the best split, so every spelling stays close to the name.
  const out = [best];
  const seen = new Set([best.join(" ")]);
  const bestPerWord = wordsOf(name).map(word => wakePieces(word)!);
  perWord.forEach((options, index) => {
    for (const option of options!) {
      const pieces = bestPerWord.flatMap((word, at) => (at === index ? option : word));
      const key = pieces.join(" ");
      if (!seen.has(key) && out.length < MAX_SPELLINGS) { seen.add(key); out.push(pieces); }
    }
  });
  return out;
}

/**
 * Sensitivity 1–10 → the spotter's per-keyword trigger threshold (lower
 * wakes more easily) and boost. Measured with dev/wake-eval.mjs: a boost
 * above 1 makes this model miss more, not less (it narrows what it hears to
 * one exact way of saying the name), so it stays at 1; the threshold does the work.
 */
export function wakeTuning(sensitivity: number): { threshold: number; boost: number } {
  const s = Math.min(10, Math.max(1, Math.round(sensitivity)));
  return {
    threshold: Math.round(Math.max(0.05, 0.3 - (s - 1) * 0.035) * 100) / 100,
    boost: 1,
  };
}

/** The spotter's keywords: one line per spelling, all with the same label ("▁HE Y ▁HO M I E :1 #0.16 @HEY_HOMIE"). */
export function wakeKeywordLine(name: string, sensitivity: number): string | null {
  const spellings = wakeSpellings(name);
  if (!spellings) return null;
  const { threshold, boost } = wakeTuning(sensitivity);
  const label = name.toUpperCase().replace(/[^A-Z]+/g, "_");
  return spellings.map(pieces => `${pieces.join(" ")} :${boost} #${threshold} @${label}`).join("\n");
}

// Short, everyday words wake the screen by accident in normal talk.
const COMMON = new Set([
  "hey", "hi", "hello", "ok", "okay", "yes", "no", "home", "house", "mom", "dad", "mommy", "daddy", "mama", "papa",
  "screen", "computer", "music", "stop", "play", "go", "the", "you", "me", "we", "love", "baby", "dinner", "kitchen",
]);

function syllables(word: string): number {
  const groups = word.toLowerCase().replace(/e$/, "").match(/[aeiouy]+/g);
  return Math.max(1, groups?.length ?? 0);
}

/** Friendly advice about a name (it still works; these just wake by mistake more, or less reliably). */
export function wakeNameAdvice(name: string): string[] {
  const words = name.toLowerCase().split(/[ -]+/).filter(Boolean);
  const count = words.reduce((sum, word) => sum + syllables(word), 0);
  const advice: string[] = [];
  if (count < 2) advice.push("One syllable is easy to say by accident. Two or three work best.");
  if (count > 5) advice.push("Long names are harder to catch. Two to four syllables work best.");
  if (words.length > 0 && words.every(word => COMMON.has(word))) advice.push("Everyday words wake the screen during normal talk. Add something unusual, like a made-up name.");
  return advice;
}

/** "HH:MM", 24-hour, or null. */
export function normalizeClock(value: unknown): string | null {
  if (typeof value !== "string" || !/^([01]\d|2[0-3]):[0-5]\d$/.test(value)) return null;
  return value;
}
