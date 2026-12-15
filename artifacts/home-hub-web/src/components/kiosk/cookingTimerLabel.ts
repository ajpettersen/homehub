// What a guided-cooking timer is called (KioskCooking's timer buttons): what's
// happening first, then the dish, so the strip's few characters say "Bake
// uncovered" rather than "Tater tot hotdish: st…", and the alarm says "Bake
// uncovered · Tater tot hotdish" rather than "step 5" (family survey B9,
// 2026-12-15). Plain word rules, no AI.

/** The longest label (the timer strip cuts it, the alarm shows it whole). */
export const COOKING_LABEL_MAX = 40;
/** Words kept from the step (an action, not a sentence). */
const ACTION_WORDS = 4;

const TIME = /(\d+(?:[.,]\d+)?|½)(?:\s*(?:-|–|to)\s*\d+(?:[.,]\d+)?)?\s*(½)?\s*(hours?|hrs?|minutes?|mins?)\b/i;
/** Words that only lead up to the time ("bake for about 40 minutes"). */
const FILLER = new Set(["for", "about", "around", "approximately", "roughly", "another", "an", "additional", "a", "further", "more", "or", "until", "then", "and", "to", "of", "at", "least", "in", "the", "over", "on", "with", "it", "them"]);

function words(text: string): string[] {
  return text.replace(/[^\p{L}\p{N}'’\- ]+/gu, " ").split(/\s+/).filter(Boolean);
}

function trimFiller(list: string[], fromEnd: boolean): string[] {
  const out = [...list];
  while (out.length && FILLER.has((fromEnd ? out[out.length - 1] : out[0]).toLowerCase())) fromEnd ? out.pop() : out.shift();
  return out;
}

/** The few words a step says it's doing around its time ("Bake uncovered"), or null. */
export function stepAction(step: string): string | null {
  const sentences = step.split(/(?<=[.!?;])\s+|\n+/).map(part => part.trim()).filter(Boolean);
  const sentence = sentences.find(part => TIME.test(part)) ?? sentences[0];
  if (!sentence) return null;
  const match = TIME.exec(sentence);
  const before = match ? sentence.slice(0, match.index) : sentence;
  // The clause the time is in, not an earlier one ("Spread the tots, then bake for 40 minutes").
  const clause = before.split(/,|\b(?:then|and)\b/i).pop() ?? before;
  let action = trimFiller(words(clause), true);
  action = trimFiller(action, false);
  if (!action.length && match) {
    // "40 minutes in the oven": what comes after the time.
    action = trimFiller(words(sentence.slice(match.index + match[0].length).split(/,|\./)[0]), false);
  }
  if (!action.length) return null;
  const kept = action.slice(0, ACTION_WORDS).join(" ");
  return kept.charAt(0).toUpperCase() + kept.slice(1);
}

/** Cuts text at a word to fit `max` characters. */
function fit(text: string, max: number): string {
  if (text.length <= max) return text;
  const cut = text.slice(0, max + 1).replace(/\s+\S*$/, "");
  return (cut || text.slice(0, max)).trim();
}

/** "Bake uncovered · Tater tot hotdish"; with nothing to go on, "Tater tot hotdish, step 5". */
export function cookingTimerLabel(meal: string, step: string, stepNumber: number): string {
  const dish = meal.replace(/\s+/g, " ").trim();
  const action = stepAction(step);
  if (!action) return fit(`${dish || "Cooking"}, step ${stepNumber}`, COOKING_LABEL_MAX);
  if (!dish) return fit(action, COOKING_LABEL_MAX);
  const room = COOKING_LABEL_MAX - action.length - 3;
  return room >= 6 ? `${action} · ${fit(dish, room)}` : fit(action, COOKING_LABEL_MAX);
}
