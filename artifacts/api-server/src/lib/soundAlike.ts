// Sound-alike matching for names the transcription gets wrong: "Sporkord" for
// "Sport Court", "holey's" for "Hailey's". Names are compared run together
// (so spacing doesn't matter) by a rough phonetic key, which keeps consonant
// sounds and drops vowels, and by plain spelling. Only ever used against the
// household's own short lists (rooms, speakers, playlists), and only when an
// ordinary match found nothing.

const NUMBER_WORDS: Record<string, string> = {
  zero: "0", one: "1", two: "2", to: "2", too: "2", three: "3", four: "4", for: "4", five: "5", six: "6", seven: "7", eight: "8", nine: "9", ten: "10",
};

function plainWords(text: string): string[] {
  return text.toLowerCase().replace(/[’`]/g, "'").replace(/'/g, "").replace(/[^a-z0-9 ]+/g, " ").split(" ").filter(Boolean);
}

/** Letters only, run together: "Sport Court 2" → "sportcourt". */
function letters(words: string[]): string {
  return words.filter(word => !/^\d+$/.test(word) && !NUMBER_WORDS[word]).join("").replace(/\d+/g, "");
}

/** The numbers in a name ("Sport Court 2" → "2"); number words count when they stand alone. */
function numbers(words: string[], spoken: boolean): string {
  return words.map(word => (/^\d+$/.test(word) ? word : spoken || !["to", "too", "for"].includes(word) ? NUMBER_WORDS[word] ?? "" : ""))
    .filter(Boolean).join(" ");
}

/**
 * A rough sound key: consonant sounds in order, vowels dropped (a leading
 * vowel kept as "a"), sound-alike letters folded together, repeats collapsed.
 * "sportcourt" → "sprtkrt", "sporkord" → "sprkrt", "haileys" → "hls".
 */
export function soundKey(word: string): string {
  let s = word.toLowerCase().replace(/[^a-z]/g, "");
  if (!s) return "";
  s = s.replace(/^kn|^gn|^pn|^wr/, m => m[1])
    .replace(/ph/g, "f").replace(/ck/g, "k").replace(/sch/g, "sk").replace(/tch/g, "x").replace(/ch|sh/g, "x").replace(/th/g, "0")
    .replace(/dg/g, "j").replace(/c(?=[eiy])/g, "s").replace(/c/g, "k").replace(/q/g, "k")
    .replace(/z/g, "s").replace(/gh(?![aeiou])/g, "");
  const first = /^[aeiouy]/.test(s) ? "a" : s[0];
  const fold: Record<string, string> = { b: "p", d: "t", g: "k", v: "f", j: "k" };
  let key = fold[first] ?? first;
  for (const ch of s.slice(1)) {
    if (/[aeiouyhw]/.test(ch)) continue;
    const sound = fold[ch] ?? ch;
    if (key[key.length - 1] !== sound) key += sound;
  }
  return key;
}

function distance(a: string, b: string): number {
  let previous = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const current = [i];
    for (let j = 1; j <= b.length; j++) current[j] = Math.min(previous[j] + 1, current[j - 1] + 1, previous[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    previous = current;
  }
  return previous[b.length];
}

function similarity(a: string, b: string): number {
  const longest = Math.max(a.length, b.length);
  return longest === 0 ? 0 : 1 - distance(a, b) / longest;
}

/** Shortest sound key worth guessing from: two consonants ("hls") is the least. */
const MIN_KEY = 3;

/**
 * How much `said` sounds like `name`, 0 to 1. A name with a number ("Sport
 * Court 2") scores a little lower unless that number was said, and not at all
 * when a different number was.
 */
export function soundAlikeScore(said: string, name: string): number {
  const saidWords = plainWords(said);
  const nameWords = plainWords(name);
  const a = letters(saidWords);
  const b = letters(nameWords);
  const keyA = soundKey(a);
  const keyB = soundKey(b);
  if (keyA.length < MIN_KEY || keyB.length < MIN_KEY) return a && a === b ? 1 : 0;
  let score = 0.6 * similarity(keyA, keyB) + 0.4 * similarity(a, b);
  const saidNumber = numbers(saidWords, true);
  const nameNumber = numbers(nameWords, false);
  if (saidNumber && saidNumber !== nameNumber) return 0;
  if (!saidNumber && nameNumber) score -= 0.08;
  return score;
}

/** Runs of a name's words as long as what was said: "Hailey's" in "Hailey's Bedtime Mix". */
function windowsOf(name: string, count: number): string[] {
  const words = name.split(/\s+/).filter(Boolean);
  const out = [name];
  for (let size = Math.max(1, count - 1); size <= Math.min(words.length - 1, count + 1); size++) {
    for (let start = 0; start + size <= words.length; start++) out.push(words.slice(start, start + size).join(" "));
  }
  return out;
}

export type SoundAlikeMatch<T> = { kind: "match"; item: T } | { kind: "ambiguous"; options: T[] } | { kind: "none" };

export interface SoundAlikeOptions {
  /** Lowest score that counts (default 0.72). */
  minScore?: number;
  /** How far ahead the best must be to win outright (default 0.06). */
  margin?: number;
  /** Also match a run of the name's words ("holey's" → "Hailey's Mix"). */
  partOfName?: boolean;
}

/** The item whose name sounds most like what was said, when one is clearly ahead. */
export function pickSoundAlike<T>(said: string, items: T[], nameOf: (item: T) => string, options: SoundAlikeOptions = {}): SoundAlikeMatch<T> {
  const minScore = options.minScore ?? 0.72;
  const margin = options.margin ?? 0.06;
  const count = plainWords(said).length;
  if (count === 0) return { kind: "none" };
  const scored = items.map(item => {
    const name = nameOf(item);
    const names = options.partOfName ? windowsOf(name, count) : [name];
    // A whole-name match beats the same score on part of a name.
    const score = Math.max(...names.map((part, index) => soundAlikeScore(said, part) - (index === 0 ? 0 : 0.02)));
    return { item, score };
  }).filter(entry => entry.score >= minScore).sort((x, y) => y.score - x.score);
  if (scored.length === 0) return { kind: "none" };
  const close = scored.filter(entry => scored[0].score - entry.score < margin);
  return close.length === 1 ? { kind: "match", item: close[0].item } : { kind: "ambiguous", options: close.map(entry => entry.item) };
}

/** True when some run of 1–3 words in `heard` sounds like `name`. */
export function soundsNamedIn(name: string, heard: string, minScore = 0.72): boolean {
  const words = plainWords(heard);
  const size = Math.max(1, plainWords(name).length);
  for (let length = 1; length <= Math.min(3, size + 1); length++) {
    for (let start = 0; start + length <= words.length; start++) {
      if (soundAlikeScore(words.slice(start, start + length).join(" "), name) >= minScore) return true;
    }
  }
  return false;
}
