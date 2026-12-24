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
// Keep CHEER_OPENERS, HYPE_CHEER_SETS and the number words equal to the web
// copy (artifacts/home-hub-web/src/lib/kioskCheers.ts); test:voice-cheers checks.
//
// Hype cheers (Settings → Voice → Homie's style "Hype announcer", AJ
// 2026-12-23) are a second set of fixed, original lines with game-day energy
// ("Skol! Touchdown, Holden! Ten stars!"), picked by season
// (lib/voiceCheerSeason.ts: a holiday's set, else the household's teams'
// sports in season, else the general set). Same shape, ending "!" instead of
// ".". No real person's catchphrases or names, ever: every line is ours.

export const CHEER_OPENERS = ["Nice job", "Great work", "Way to go", "Well done", "Awesome job", "High five"] as const;

/** Hype cheers' openers, by set. Every opener is said as "<opener>, <names>!" (no sentence ends inside one but a short "Skol!"). */
export const HYPE_CHEER_SETS = {
  "general": ["What a play", "Huge play", "Unstoppable", "Now that's a highlight", "Crowd goes wild", "Clutch move"],
  "football": ["Touchdown", "What a catch", "Into the end zone", "What a run", "First down", "Huge gain"],
  "football-skol": ["Skol! Touchdown", "Skol! What a catch", "Skol! Into the end zone", "Touchdown", "What a run", "First down"],
  "hockey": ["Goal", "Top shelf", "What a goal", "Light the lamp", "Hat trick", "Off the post and in"],
  "baseball": ["Home run", "Out of the park", "Grand slam", "What a swing", "Over the fence", "Safe at home"],
  "basketball": ["Swish", "Nothing but net", "Buzzer beater", "Slam dunk", "Off the glass", "And one"],
  "new-year": ["Happy New Year", "Fresh-start effort", "Countdown complete", "Cheers to that", "New year, new record"],
  "valentines": ["Love that effort", "Sweetheart move", "Cupid approved", "Heart-eyes work"],
  "st-patricks": ["Pot-of-gold work", "Green machine", "Shamrock-solid", "Four-leaf effort"],
  "easter": ["Egg-cellent", "Egg-straordinary", "Bunny-approved", "Basket-worthy work"],
  "fourth-of-july": ["Fireworks", "Star-spangled effort", "Red, white and wow", "Firecracker work", "Sparkler-bright"],
  "halloween": ["Spook-tacular", "Fang-tastic", "Treat earned", "Wicked good work", "Howl-worthy", "Spooky good"],
  "thanksgiving": ["Gobble gobble", "Pie-worthy work", "Thankful for you", "Turkey-day touchdown", "Extra pie for that"],
  "christmas": ["Ho ho ho", "Sleigh it", "Top of the nice list", "Elf-level effort", "North Pole approved", "Jolly good work"],
} as const satisfies Record<string, readonly string[]>;
export type HypeCheerSet = keyof typeof HYPE_CHEER_SETS;

export function isHypeCheerSet(value: unknown): value is HypeCheerSet {
  return typeof value === "string" && Object.prototype.hasOwnProperty.call(HYPE_CHEER_SETS, value);
}

/** Every hype opener, once. */
export const HYPE_CHEER_OPENERS: readonly string[] = [...new Set(Object.values(HYPE_CHEER_SETS).flat())];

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
const STARS = String.raw`(?:${NUMBER} stars|One star)`;
// A part on its own (the screen asks for long lines in two parts): calm ends ".", hype "!".
const STARS_PART = new RegExp(String.raw`^${STARS}[.!]$`);

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** A child's first name as the screen says it: the first word, and only plain letters, apostrophes and hyphens. */
export function cheerName(name: string): string | null {
  const first = name.trim().split(/\s+/)[0] ?? "";
  return /^\p{L}[\p{L}'’-]{0,30}$/u.test(first) ? first : null;
}

const CALM_OPENER = `(?:${CHEER_OPENERS.map(escapeRegExp).join("|")})`;
const HYPE_OPENER = `(?:${HYPE_CHEER_OPENERS.map(escapeRegExp).join("|")})`;

/**
 * True for a cheer in one of the fixed shapes, naming only `childNames`
 * (the household's children, as stored; up to four in one line), or a part
 * of one. Calm: "<calm opener>, <who>!" then optionally "<N> stars."; hype:
 * "<hype opener>, <who>!" then optionally "<N> stars!". Never true for
 * anything with other words in it.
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
  const calm = new RegExp(String.raw`^${CALM_OPENER}, ${who}!(?: ${STARS}\.)?$`, "u");
  const hype = new RegExp(String.raw`^${HYPE_OPENER}, ${who}!(?: ${STARS}!)?$`, "u");
  return calm.test(line) || hype.test(line);
}

/** Whether a line could be a cheer at all, before the household's children are read. */
export function mightBeCheer(text: string): boolean {
  const line = text.trim();
  return STARS_PART.test(line) || [...CHEER_OPENERS, ...HYPE_CHEER_OPENERS].some(opener => line.startsWith(`${opener}, `));
}
