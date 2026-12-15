import type { GroceryCategoryKey } from "@workspace/db";
import { CATALOG_GROUPS } from "./groceryCatalogNames";
import { groceryItemKey } from "./groceryItemKey";

/**
 * The aisle an item goes under when nobody said one and the household hasn't
 * filed it before: "Milk" → dairy, "Bananas" → produce, "Takis" → snacks.
 * A fixed word list plus the built-in catalogue, never AI, so the same name
 * always lands in the same place. Null when nothing fits (the list shows
 * those under Other). A household's own choice, once made, is remembered
 * (groceryStoreMemory.ts) and wins over this.
 *
 * Order: the longest known phrase in the name ("organic whole milk" has
 * "whole milk"), then "frozen", then single words from the last one back,
 * since the last word is usually the thing ("milk chocolate" is chocolate).
 */

// Phrases and words beyond the catalogue's own names. Singular; plurals are folded.
const EXTRA_PHRASES: Record<string, GroceryCategoryKey> = {
  "ice cream": "frozen",
  "frozen yogurt": "frozen",
  "peanut butter": "canned",
  "cream cheese": "dairy",
  "sour cream": "dairy",
  "whipped cream": "dairy",
  "orange juice": "beverages",
  "black pepper": "canned",
  "bell pepper": "produce",
  "green pepper": "produce",
  "red pepper": "produce",
  "paper towel": "household",
  "toilet paper": "household",
  "trash bag": "household",
  "garbage bag": "household",
  "ziploc bag": "household",
  "baby wipe": "other",
  "hot dog": "meat",
  "lunch meat": "deli",
  "granola bar": "snacks",
  "candy bar": "snacks",
  "fruit snack": "snacks",
  "mac and cheese": "grains",
  "mac n cheese": "grains",
  "dish soap": "household",
  "hand soap": "household",
  "pizza roll": "frozen",
  "egg roll": "frozen",
  "goldfish cracker": "snacks",
};

const EXTRA_WORDS: Record<GroceryCategoryKey, string> = {
  dairy: "milk|cheese|yogurt|yoghurt|butter|cream|egg|creamer|kefir|cheddar|mozzarella|parmesan",
  produce: "apple|banana|berry|lemon|lime|orange|tomato|potato|onion|carrot|lettuce|spinach|avocado|cucumber|grape|pear|peach|plum|nectarine|melon|squash|salad|herb|mint|basil|parsley|cilantro|celery|broccoli|cauliflower|mushroom|zucchini|corn|kale|cabbage|garlic|ginger|fruit|veggie|vegetable|clementine|cutie|mango|pineapple|radish|asparagus|pumpkin|strawberry|blueberry|raspberry|cherry",
  meat: "chicken|beef|pork|steak|turkey|bacon|sausage|ham|salmon|shrimp|fish|burger|brat|bratwurst|lamb|ribs|tenderloin|meatball",
  deli: "salami|pepperoni|prosciutto|hummus",
  bread: "bread|bun|bagel|muffin|tortilla|croissant|pita|naan|donut|doughnut|loaf|baguette",
  grains: "rice|pasta|noodle|spaghetti|cereal|oat|oatmeal|flour|quinoa|macaroni|penne|ramen",
  canned: "bean|soup|sauce|broth|stock|oil|vinegar|spice|salt|sugar|syrup|honey|jelly|jam|ketchup|mustard|mayo|mayonnaise|dressing|salsa|seasoning",
  snacks: "chip|taki|dorito|cheeto|pretzel|cracker|cookie|candy|popcorn|goldfish|nut|bar|jerky|oreo|chocolate|gum",
  frozen: "frozen|popsicle|pizza",
  beverages: "juice|soda|water|coffee|tea|lemonade|gatorade|powerade|beer|wine|kombucha|seltzer|lacroix",
  household: "soap|detergent|shampoo|conditioner|toothpaste|toothbrush|deodorant|tissue|napkin|foil|battery|bulb|cleaner|wipe|sponge|litter|razor|lotion|sunscreen|floss|bandage|bleach|kleenex",
  other: "diaper|formula",
};

/** One word the way groceryItemKey folds a name's ending, so "berries" and "berry" meet. */
function fold(word: string): string {
  return groceryItemKey(word);
}

function tokens(name: string): string[] {
  return groceryItemKey(name).split(" ").filter(Boolean).map(fold);
}

const phrases = new Map<string, GroceryCategoryKey>();
const words = new Map<string, GroceryCategoryKey>();

function addWord(word: string, category: GroceryCategoryKey) {
  // Both "cookie" and "cookies" (which folds to "cooky") point at it.
  for (const form of [fold(word), fold(`${word}s`)]) if (!words.has(form)) words.set(form, category);
}

for (const [category, names] of Object.entries(CATALOG_GROUPS) as [GroceryCategoryKey, string][]) {
  for (const name of names.split("|")) {
    const parts = tokens(name);
    if (parts.length > 1) phrases.set(parts.join(" "), category);
    else if (parts.length === 1) addWord(parts[0], category);
  }
}
for (const [phrase, category] of Object.entries(EXTRA_PHRASES)) phrases.set(tokens(phrase).join(" "), category);
for (const [category, list] of Object.entries(EXTRA_WORDS) as [GroceryCategoryKey, string][]) {
  for (const word of list.split("|")) addWord(word, category);
}
// The longest known phrase, so the search below is linear in the name's length.
const MAX_PHRASE_WORDS = Math.max(2, ...[...phrases.keys()].map(phrase => phrase.split(" ").length));
// Grocery names are short; anything longer is looked at only this far.
const MAX_WORDS = 30;

export function guessGroceryCategory(name: string): GroceryCategoryKey | null {
  const parts = tokens(name.slice(0, 300)).slice(0, MAX_WORDS);
  if (parts.length === 0) return null;

  // Longest phrase first: "organic whole milk" → "whole milk"; "ice cream sandwiches" → "ice cream".
  for (let size = Math.min(parts.length, MAX_PHRASE_WORDS); size >= 2; size--) {
    for (let start = 0; start + size <= parts.length; start++) {
      const hit = phrases.get(parts.slice(start, start + size).join(" "));
      if (hit) return hit;
    }
  }
  if (parts.includes("frozen")) return "frozen";
  for (let index = parts.length - 1; index >= 0; index--) {
    const hit = words.get(parts[index]);
    if (hit) return hit;
  }
  return null;
}
