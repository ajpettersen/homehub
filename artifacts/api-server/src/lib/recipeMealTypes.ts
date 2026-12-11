/** Pure helpers for sorting recipes by meal (no database; see lib/recipeTags.ts). */

export const RECIPE_MEAL_TYPES = ["breakfast", "lunch", "dinner", "snack"] as const;
export type RecipeMealType = (typeof RECIPE_MEAL_TYPES)[number];

export function cleanMealTypes(value: unknown): RecipeMealType[] | null {
  if (!Array.isArray(value) || value.length > RECIPE_MEAL_TYPES.length) return null;
  const out: RecipeMealType[] = [];
  for (const item of value) {
    if (typeof item !== "string" || !RECIPE_MEAL_TYPES.includes(item as RecipeMealType)) return null;
    if (!out.includes(item as RecipeMealType)) out.push(item as RecipeMealType);
  }
  return RECIPE_MEAL_TYPES.filter(type => out.includes(type));
}

const NAME_HINTS: Array<[RecipeMealType, RegExp]> = [
  ["breakfast", /\b(pancakes?|waffles?|french toast|oatmeal|oats|granola|cereal|omelet+e?s?|frittata|scrambled|eggs? benedict|breakfast|brunch|bagels?|muffins?|smoothie|yogurt parfait|hash ?browns?|crepes?|biscuits and gravy|quiche)\b/i],
  ["snack", /\b(snacks?|trail mix|popcorn|hummus|dip|energy (bites|balls)|fruit cups?|chips|crackers|ants on a log|cheese sticks?)\b/i],
  ["lunch", /\b(sandwich(es)?|wraps?|paninis?|sub|hoagie|grilled cheese|blt|lunch|bento|pb ?(&|and) ?j|salad bowl)\b/i],
];
const DINNER_HINT = /\b(roast|casserole|lasagna|enchiladas?|curry|stir[- ]?fry|tacos?|quesadillas?|pasta|spaghetti|chili|stew|pot roast|meatloaf|chicken|beef|pork|salmon|steak|burgers?|pizza|soup|risotto|fajitas?|ribs|shrimp|tikka|teriyaki|dinner)\b/i;

/** A guess from the name alone; null when it gives no clue. */
export function guessMealTypesFromName(name: string): RecipeMealType[] | null {
  const types: RecipeMealType[] = [];
  for (const [type, pattern] of NAME_HINTS) if (pattern.test(name)) types.push(type);
  if (DINNER_HINT.test(name) && !types.includes("breakfast") && !types.includes("snack")) types.push("dinner");
  return types.length ? RECIPE_MEAL_TYPES.filter(type => types.includes(type)) : null;
}
