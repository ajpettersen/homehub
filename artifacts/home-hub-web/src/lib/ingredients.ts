/**
 * Showing recipe ingredients the way a person writes them.
 *
 * Recipes arrive three ways: structured { name, quantity } (photo or link
 * imports), or one string with the amount inside the name ("1/2 cup shredded
 * cheddar cheese", AI-written recipes). Both are shown as an ingredient name
 * with its amount beside it ("Shredded cheddar cheese · ½ cup"), so a bare
 * fraction never reads as "1/2 tomatoes", and amounts can be scaled.
 */

export type IngredientInput = { name: string; quantity?: string | null };
export type IngredientView = { name: string; amount: string };

const UNICODE_FRACTIONS: Record<string, number> = {
  "½": 1 / 2, "⅓": 1 / 3, "⅔": 2 / 3, "¼": 1 / 4, "¾": 3 / 4,
  "⅕": 1 / 5, "⅖": 2 / 5, "⅗": 3 / 5, "⅘": 4 / 5, "⅙": 1 / 6, "⅚": 5 / 6,
  "⅛": 1 / 8, "⅜": 3 / 8, "⅝": 5 / 8, "⅞": 7 / 8,
};
const FRACTION_CHARS = Object.keys(UNICODE_FRACTIONS).join("");

const UNITS = [
  "cups?", "c\\.", "tablespoons?", "tbsps?\\.?", "tbs\\.?", "teaspoons?", "tsps?\\.?",
  "ounces?", "oz\\.?", "fl\\.? ?oz\\.?", "pounds?", "lbs?\\.?", "grams?", "g", "kilograms?", "kg",
  "milliliters?", "ml", "liters?", "l", "quarts?", "qt\\.?", "pints?", "pt\\.?", "gallons?",
  "cloves?", "cans?", "jars?", "packages?", "pkgs?\\.?", "packets?", "boxes", "box", "bags?",
  "slices?", "pieces?", "sticks?", "pinch(?:es)?", "dash(?:es)?", "bunch(?:es)?", "heads?",
  "sprigs?", "stalks?", "handfuls?", "scoops?", "dozen", "envelopes?", "containers?", "bottles?",
];

// A number: "1", "1.5", "1/2", "1 1/2", "1½", "½", optionally a range "1-2" / "1 to 2".
const NUMBER = `(?:\\d+\\s+\\d+\\/\\d+|\\d+\\/\\d+|\\d*[${FRACTION_CHARS}]|\\d+(?:\\.\\d+)?)`;
const AMOUNT = `${NUMBER}(?:\\s*(?:-|–|to)\\s*${NUMBER})?`;
const LEADING = new RegExp(
  `^\\s*(${AMOUNT})(?:\\s*\\(([^)]{1,30})\\))?(?:\\s*(${UNITS.join("|")})(?=\\s|$|,))?(?:\\s+of)?\\s*[,-]?\\s*`,
  "i",
);

/** "1 1/2" → 1.5; "½" → 0.5; null when it isn't a number. */
export function parseNumber(text: string): number | null {
  const value = text.trim();
  let match = value.match(/^(\d+)\s+(\d+)\/(\d+)$/);
  if (match) return Number(match[1]) + Number(match[2]) / Number(match[3]);
  match = value.match(/^(\d+)\/(\d+)$/);
  if (match) return Number(match[2]) ? Number(match[1]) / Number(match[2]) : null;
  match = value.match(new RegExp(`^(\\d*)([${FRACTION_CHARS}])$`));
  if (match) return (match[1] ? Number(match[1]) : 0) + UNICODE_FRACTIONS[match[2]];
  if (/^\d+(?:\.\d+)?$/.test(value)) return Number(value);
  return null;
}

const NICE_FRACTIONS: Array<[number, string]> = [
  [1 / 8, "⅛"], [1 / 4, "¼"], [1 / 3, "⅓"], [3 / 8, "⅜"], [1 / 2, "½"],
  [5 / 8, "⅝"], [2 / 3, "⅔"], [3 / 4, "¾"], [7 / 8, "⅞"],
];

/** 1.5 → "1½", 0.333 → "⅓", 2.4 → "2.4". */
export function formatNumber(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return "0";
  const whole = Math.floor(value + 1e-9);
  const rest = value - whole;
  if (rest < 0.02) return String(whole);
  if (rest > 0.98) return String(whole + 1);
  const nice = NICE_FRACTIONS.find(([fraction]) => Math.abs(fraction - rest) < 0.02);
  if (nice) return `${whole || ""}${nice[1]}`;
  return String(Math.round(value * 10) / 10);
}

/** Pretty-print and scale the numbers at the start of an amount ("1/2 cup" × 2 → "1 cup"). */
export function scaleAmount(amount: string, factor = 1): string {
  const match = amount.match(new RegExp(`^\\s*(${NUMBER})(?:\\s*(-|–|to)\\s*(${NUMBER}))?(.*)$`, "i"));
  if (!match) return amount.trim();
  const first = parseNumber(match[1]);
  if (first === null) return amount.trim();
  const second = match[3] ? parseNumber(match[3]) : null;
  const scaled = formatNumber(first * factor) + (second !== null ? `–${formatNumber(second * factor)}` : "");
  return `${scaled}${match[4]}`.trim();
}

function capitalize(text: string): string {
  return text ? text.charAt(0).toUpperCase() + text.slice(1) : text;
}

/** Split an ingredient into a clean name and its amount, scaled by `factor`. */
export function ingredientView(ingredient: IngredientInput, factor = 1): IngredientView {
  let name = ingredient.name.trim();
  let amount = (ingredient.quantity ?? "").trim();
  if (!amount) {
    const match = name.match(LEADING);
    if (match && match[0].trim() && name.slice(match[0].length).trim()) {
      amount = [match[1], match[2] ? `(${match[2]})` : "", match[3] ?? ""].filter(Boolean).join(" ");
      name = name.slice(match[0].length).trim();
    }
  }
  // "1/2 cup" belongs in the amount even when it was typed into the name.
  return { name: capitalize(name), amount: amount ? scaleAmount(amount, factor) : "" };
}

/** An inventory item's name without an amount stuck on the front ("1/2 cheddar cheese" → "Cheddar cheese"). */
export function cleanItemName(name: string): string {
  return ingredientView({ name }).name;
}
