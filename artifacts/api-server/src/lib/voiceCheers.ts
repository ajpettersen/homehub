// Homie's cheers at the wall screen (owner's ask, 2026-12-15): when a routine
// finishes or a chore is checked off there, the screen says a short fixed line
// such as "Nice job, Holden! Ten stars." (lib/kioskCheers.ts on the web picks
// and batches them). Like isOwnLine (lib/voiceOwnLines.ts) these skip
// moderation, but only in these exact shapes: one of our openers, then only
// first names of the household's own children (or "everyone"), then
// optionally a number of stars. Anything else the screen asks to say is
// moderated as before. The screen asks for long lines in two parts
// (speechParts), so each part alone also counts.
//
// Keep CHEER_OPENERS and the number words equal to the web copy
// (artifacts/home-hub-web/src/lib/kioskCheers.ts); test:voice-cheers checks.

export const CHEER_OPENERS = ["Nice job", "Great work", "Way to go", "Well done", "Awesome job", "High five"] as const;

export const NUMBER_WORDS = [
  "zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten",
  "eleven", "twelve", "thirteen", "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen", "twenty",
] as const;
const TENS = ["", "", "twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety"] as const;

/** How a number of stars is said: words up to ninety-nine ("Twenty-five"), digits beyond. */
export function starsWord(n: number): string {
  if (!Number.isInteger(n) || n < 0) return String(n);
  if (n <= 20) return NUMBER_WORDS[n];
  if (n < 100) {
    const tens = TENS[Math.floor(n / 10)];
    return n % 10 ? `${tens}-${NUMBER_WORDS[n % 10]}` : tens;
  }
  return String(n);
}

const NUMBER = String.raw`(?:${[...NUMBER_WORDS.slice(1), ...TENS.slice(2)].map(word => word[0].toUpperCase() + word.slice(1)).join("|")}|(?:Twenty|Thirty|Forty|Fifty|Sixty|Seventy|Eighty|Ninety)-(?:one|two|three|four|five|six|seven|eight|nine)|\d{1,4})`;
const STARS_PART = new RegExp(String.raw`^(?:${NUMBER} stars|One star)\.$`);

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** A child's first name as the screen says it: the first word, and only plain letters, apostrophes and hyphens. */
export function cheerName(name: string): string | null {
  const first = name.trim().split(/\s+/)[0] ?? "";
  return /^\p{L}[\p{L}'’-]{0,30}$/u.test(first) ? first : null;
}

/**
 * True for a cheer in one of the fixed shapes, naming only `childNames`
 * (the household's children, as stored; up to four in one line), or a part
 * of one. Never true for anything with other words in it.
 */
export function isCheerLine(text: string, childNames: string[]): boolean {
  const line = text.replace(/\s+/g, " ").trim();
  if (!line || line.length > 120) return false;
  if (STARS_PART.test(line)) return true;
  const names = [...new Set(childNames.map(cheerName).filter((name): name is string => !!name))];
  const name = names.length ? `(?:${names.map(escapeRegExp).join("|")})` : null;
  const who = name
    ? String.raw`(?:everyone|${name}|${name}(?:, ${name}){0,2} and ${name})`
    : "everyone";
  const opener = `(?:${CHEER_OPENERS.map(escapeRegExp).join("|")})`;
  const shape = new RegExp(String.raw`^${opener}, ${who}!(?: (?:${NUMBER} stars|One star)\.)?$`, "u");
  return shape.test(line);
}

/** Whether a line could be a cheer at all, before the household's children are read. */
export function mightBeCheer(text: string): boolean {
  const line = text.trim();
  return STARS_PART.test(line) || CHEER_OPENERS.some(opener => line.startsWith(`${opener}, `));
}
