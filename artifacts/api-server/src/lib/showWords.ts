/**
 * What words a cartoon show may say aloud on the wall screen: plain letters and
 * everyday punctuation, no links, and none of the words the wake listener acts
 * on. Used for supplied pregame shows (api-server lib/gameShowRules.ts) and for
 * the household's own words in the family news (home-hub-web
 * lib/kioskNewsFacts.ts). The same file on both sides: test:kiosk-news fails
 * when they differ. Pure.
 */

/** Tidied the same way everywhere: accents joined to their letters, straight quotes, single spaces. */
export function tidyText(value: string): string {
  return value.normalize("NFKC").replace(/[‘’]/g, "'").replace(/[“”]/g, "\"").replace(/\s+/g, " ").trim();
}

/** Looks like a link, or a full stop with no space after it. */
export const LINKISH = /www\.|[\p{L}\p{N}]\.[a-z]{2,}\b/iu;

/**
 * Words the wake listener acts on or could take for them. It hears the room
 * while the show plays, and "stop" (or "turn it off") ends it; Homie's name
 * opens Talk. The hype's own scripts keep to the same list
 * (home-hub-web test/kiosk-game-hype.test.mjs).
 */
const LISTENED_FOR = /(?<![\p{L}\p{N}])(?:[\p{L}\p{N}]*stop(?!her)\p{L}*|spot\p{L}*|tops?|drop\p{L}*|shop\p{L}*|stomp\p{L}*|turn\p{L}*|home(?!r)\p{L}*|homm?(?:ie|ies|ey|y))(?![\p{L}\p{N}])/iu;

/**
 * Letters a line may have: A to Z, those with accents (é, ñ, ū: A to Z once the marks are off), and the few
 * others ordinary names use. Not all of Latin Extended: it holds letters that only look like another (ı, ĸ, ƙ, Ɩ, ƨ,
 * ǃ), which would hide a word from moderation and from listenedForWord.
 */
const OTHER_LETTERS = "ßæœøłđðþÆŒØŁĐÐÞ";
function plainLetter(char: string): boolean {
  if (/[A-Za-z]/.test(char)) return true;
  return /[\u00C0-\u024F]/.test(char) && (OTHER_LETTERS.includes(char) || /^[A-Za-z]\p{M}+$/u.test(char.normalize("NFD")));
}
/** Every character is a plain letter, a digit, a space or everyday punctuation: no loose accents, nothing invisible. */
export function plainText(text: string): boolean {
  return [...text].every(char => /[0-9 .,'"!?&()%$+:;–—-]/.test(char) || plainLetter(char));
}
const UNMARKED: Readonly<Record<string, string>> = { ø: "o", ł: "l", đ: "d", ð: "d" };

/** The first word of `text` the wake listener could act on, or null. Accents don't hide one. */
export function listenedForWord(text: string): string | null {
  return LISTENED_FOR.exec(text.normalize("NFKD").replace(/\p{M}+/gu, "").replace(/[øłđð]/giu, char => UNMARKED[char.toLowerCase()]))?.[0] ?? null;
}
