// The family's name for the wall screen's greeting ("Good morning, Pettersen family"):
// the surname in the household's name ("The Pettersens", "Pettersen Family"), else
// the parents' shared last name ("AJ Pettersen", "Emily Pettersen"), else null (the
// screen then just says "Good morning!"). Never a first name, never anything typed
// about a person beyond the last word of a parent's own name.

/** Words that say "household" rather than naming one. */
const GENERIC = new Set(["the", "family", "household", "home", "house", "homehub", "hub", "our", "my", "a", "of", "and", "&", "residence", "crew", "clan"]);

/** A plain name word: letters, with an apostrophe or hyphen inside (O'Brien, Smith-Jones). */
const NAME_WORD = /^\p{L}[\p{L}'’-]{0,30}$/u;

function titleCase(word: string): string {
  // Keep a name typed with its own capitals (McDonald); fix an all-lowercase or all-uppercase one.
  if (word !== word.toLowerCase() && word !== word.toUpperCase()) return word;
  return word.toLowerCase().replace(/(^|[-'’])\p{L}/gu, match => match.toUpperCase());
}

/** "The Pettersens" → "Pettersen", "The Joneses" → "Jones" (only after "the": "Jones Family" stays Jones). */
function unplural(word: string): string {
  if (/(s|x|z|ch|sh)es$/iu.test(word)) return word.slice(0, -2);
  if (/[^s]s$/iu.test(word)) return word.slice(0, -1);
  return word;
}

export function surnameFromHouseholdName(name: string | null | undefined): string | null {
  if (!name) return null;
  const words = name.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0 || words.length > 4) return null;
  const lower = words.map(word => word.toLowerCase());
  const named = words.filter((_, index) => !GENERIC.has(lower[index]));
  if (named.length !== 1) return null;
  // "Pettersen's Home": the possessive. "The Pettersens": the plural.
  let word = named[0].replace(/['’]s?$/u, "");
  if (word === named[0] && lower[0] === "the") word = unplural(word);
  if (!NAME_WORD.test(word) || word.length < 2) return null;
  return titleCase(word);
}

/** The parents' last name, when every parent who gave one gave the same one. */
export function sharedParentSurname(parentNames: string[]): string | null {
  const surnames = parentNames
    .map(name => name.trim().split(/\s+/))
    .filter(words => words.length >= 2)
    .map(words => words[words.length - 1]);
  if (surnames.length === 0) return null;
  const first = surnames[0].toLowerCase();
  if (!surnames.every(surname => surname.toLowerCase() === first)) return null;
  const word = surnames[0];
  if (!NAME_WORD.test(word) || word.length < 2) return null;
  return titleCase(word);
}

export function familyGreetingName(householdName: string | null | undefined, parentNames: string[]): string | null {
  return surnameFromHouseholdName(householdName) ?? sharedParentSurname(parentNames);
}
