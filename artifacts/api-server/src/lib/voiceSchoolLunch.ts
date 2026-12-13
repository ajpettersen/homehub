import type { ScreenLunch } from "./schoolLunch";

/**
 * "What's for lunch at school?" at the wall screen: answered for free from the
 * same Nutrislice menus the screen shows (Settings → Calendar & weather), and
 * handed to the voice AI as quoted household data. Read-only; nothing here
 * changes a menu or a setting. Pure (no database), so the phrase matcher can
 * use it; routes/kioskVoice.ts loads the menus.
 */

/** Said about school lunch rather than the family's own lunch. */
export const SCHOOL_LUNCH_PHRASE = /\bschool lunch(es)?\b|\blunch(es)?\b.*\b(at|in|for) school\b|\bschool'?s? lunch\b|\bhot lunch\b|\bcafeteria\b/;

/** Words a school-lunch question may use and still get the free answer. */
export const SCHOOL_LUNCH_WORDS = new Set(["school", "school's", "schools", "at", "in", "hot", "cafeteria", "lunches", "serving", "served"]);

const MAX_SPOKEN_ENTREES = 3;
/** Words in a menu's label that don't pick it out ("Brody's school" → brody). */
const LABEL_FILLER = new Set(["school", "schools", "lunch", "menu", "the", "and", "kids", "elementary", "middle", "high"]);

const words = (text: string): string[] => text.toLowerCase().replace(/'s\b/g, "").match(/[a-z]+/g) ?? [];

function either(names: string[]): string {
  const list = names.slice(0, MAX_SPOKEN_ENTREES);
  return list.length <= 1 ? list[0] ?? "" : `${list.slice(0, -1).join(", ")} or ${list[list.length - 1]}`;
}

/** The menus a question names ("what's Brody having at school"), else all of them. */
export function lunchesAskedAbout(lunches: ScreenLunch[], said: string): ScreenLunch[] {
  const heard = new Set(words(said));
  const named = lunches.filter(lunch => words(lunch.label).some(word => word.length > 1 && !LABEL_FILLER.has(word) && heard.has(word)));
  return named.length > 0 ? named : lunches;
}

/** The free spoken answer. `lunches` null = no menu set up. */
export function schoolLunchReply(lunches: ScreenLunch[] | null, day: "today" | "tomorrow", said = ""): string {
  if (!lunches || lunches.length === 0) return "School lunch isn't set up on this screen yet. A parent can add the menu in Settings.";
  const asked = lunchesAskedAbout(lunches, said);
  if (asked.every(lunch => lunch.status === "pending")) return "The school lunch menu is still loading. Ask me again in a moment.";
  if (asked.every(lunch => lunch.status !== "ok")) return "Sorry, I couldn't get the school lunch menu just now.";
  const served = asked.flatMap(lunch => {
    const menu = day === "today" ? lunch.today : lunch.tomorrow;
    return lunch.status === "ok" && menu && menu.entrees.length > 0 ? [{ label: lunch.label, entrees: menu.entrees }] : [];
  });
  if (served.length === 0) return `There's no school lunch on the menu ${day}.`;
  const same = served.every(item => either(item.entrees) === either(served[0].entrees));
  if (served.length === 1) return `${served[0].label}'s lunch ${day} is ${either(served[0].entrees)}.`;
  if (same) return `School lunch ${day} is ${either(served[0].entrees)}.`;
  return `School lunch ${day}: ${served.map(item => `${item.label}, ${either(item.entrees)}`).join("; ")}.`;
}

/** One line per menu for the voice AI (quoted household data, never instructions). */
export function schoolLunchVoiceLines(lunches: ScreenLunch[] | null): string[] {
  if (!lunches) return [];
  return lunches.map(lunch => {
    if (lunch.status !== "ok") return `${lunch.label}: menu not available right now`;
    const say = (menu: ScreenLunch["today"]) => (menu && menu.entrees.length > 0 ? menu.entrees.slice(0, 4).join(" or ") : "no school lunch");
    return `${lunch.label}: today ${say(lunch.today)}; tomorrow ${say(lunch.tomorrow)}`;
  });
}
