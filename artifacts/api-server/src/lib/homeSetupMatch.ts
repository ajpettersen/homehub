/**
 * "Do they already have this?" for quick setup. Deliberately simple and
 * predictable: two titles match when they name the same things once filler
 * is set aside ("Clean the gutters (spring)" = "Clean gutters"), or when an
 * existing title is one of the item's known other names. Everyday verbs that
 * only say how the job is done (clean, check, replace…) are filler; verbs
 * that make it a different job (open, close, winterize…) are not.
 */

const FILLER = new Set([
  // little words
  "a", "an", "the", "and", "or", "of", "to", "your", "my", "our", "their", "his", "her", "own",
  "for", "in", "on", "at", "from", "with", "out", "up", "all", "any", "each", "every",
  // how the job is done
  "clean", "cleaning", "replace", "replacing", "change", "changing", "swap", "renew", "check", "checking",
  "inspect", "inspection", "test", "testing", "service", "servicing", "schedule", "do", "get", "new",
  // when
  "spring", "summer", "fall", "autumn", "winter", "seasonal", "yearly", "annual", "annually",
  "monthly", "weekly", "daily", "quarterly", "twice", "year", "month", "week", "day", "time",
  // vague nouns
  "unit", "system",
]);

const SYNONYMS: Record<string, string> = {
  fridge: "refrigerator",
  alarm: "detector",
  monoxide: "co",
  carbon: "",
  garbage: "trash",
  rubbish: "trash",
  bin: "trash",
  pyjama: "pajama",
  pj: "pajama",
  aircon: "ac",
  drain: "flush",
};

const HVAC_WORDS = new Set(["hvac", "furnace", "ac", "air"]);

function singular(word: string): string {
  if (word.length > 4 && word.endsWith("ies")) return `${word.slice(0, -3)}y`;
  if (word.length > 3 && word.endsWith("s") && !word.endsWith("ss") && !word.endsWith("us")) return word.slice(0, -1);
  return word;
}

/** The words that say what a title is about, sorted and joined. */
export function titleKey(title: string): string {
  const lower = title.toLowerCase();
  // A filter size stays part of the key, so two sizes are two jobs.
  const size = /\b(\d+(?:\.\d+)?)\s*x\s*(\d+(?:\.\d+)?)\s*x\s*(\d+(?:\.\d+)?)\b/.exec(lower);
  const words = lower
    .replace(/a\/c/g, "ac")
    .replace(/air[\s-]+condition(er|ing)/g, "ac")
    .replace(/\b\d+(\.\d+)?\s*x\s*\d+(\.\d+)?\s*x\s*\d+(\.\d+)?\b/g, " ")
    .replace(/[^a-z0-9]+/g, " ")
    .split(" ")
    .filter(Boolean)
    .map(singular)
    .map(word => (Object.hasOwn(SYNONYMS, word) ? SYNONYMS[word] : word))
    .filter(word => word && !FILLER.has(word));
  // "Furnace filter", "HVAC filter", "AC filter", "air filter" are one job,
  // but only when nothing else is named ("window AC filter" is its own).
  if (words.includes("filter") && words.some(word => HVAC_WORDS.has(word)) &&
      words.every(word => word === "filter" || HVAC_WORDS.has(word))) {
    return size ? `filter hvac ${size.slice(1).join("x")}` : "filter hvac";
  }
  return [...new Set(words), ...(size ? [size.slice(1).join("x")] : [])].sort().join(" ");
}

export interface MatchCandidate { title: string; aliases?: readonly string[] }

/**
 * The first existing title that matches the item, or null. An empty key
 * (a title that is only filler) never matches anything.
 */
export function findExisting(item: MatchCandidate, existing: readonly string[]): string | null {
  const keys = new Set([item.title, ...(item.aliases ?? [])].map(titleKey).filter(Boolean));
  if (!keys.size) return null;
  for (const title of existing) {
    const key = titleKey(title);
    if (key && keys.has(key)) return title;
  }
  return null;
}
