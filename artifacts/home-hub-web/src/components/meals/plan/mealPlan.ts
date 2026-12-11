import type { MealPlanEntry, Recipe } from "@workspace/api-client-react";

/** The planner's rows. Weeks are Monday-based (CLAUDE.md "Data model gotchas"). */
export const MEAL_SLOTS = ["breakfast", "lunch", "dinner", "snack"] as const;
export type MealSlot = (typeof MEAL_SLOTS)[number];

export const SLOT_LABEL: Record<MealSlot, string> = {
  breakfast: "Breakfast",
  lunch: "Lunch",
  dinner: "Dinner",
  snack: "Snack",
};

export const SLOT_ACCENT: Record<MealSlot, string> = {
  breakfast: "bg-amber-50 border-amber-200 dark:bg-amber-950/30 dark:border-amber-900",
  lunch: "bg-green-50 border-green-200 dark:bg-green-950/30 dark:border-green-900",
  dinner: "bg-primary/5 border-primary/25",
  snack: "bg-sky-50 border-sky-200 dark:bg-sky-950/30 dark:border-sky-900",
};

export const DAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
export const DAY_SHORT = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

export function mondayOfWeek(d: Date): Date {
  const dow = d.getDay(); // 0=Sun
  const diff = dow === 0 ? -6 : 1 - dow;
  const m = new Date(d);
  m.setDate(m.getDate() + diff);
  m.setHours(0, 0, 0, 0);
  return m;
}

/** Planner column 0–6 (Mon–Sun) ↔ the API's dayOfWeek (0 = Sunday). */
export function dayIndexToApi(i: number): number {
  return i === 6 ? 0 : i + 1;
}
export function apiDayToIndex(d: number): number {
  return d === 0 ? 6 : d - 1;
}

export function isMealSlot(value: string): value is MealSlot {
  return (MEAL_SLOTS as readonly string[]).includes(value);
}

export const normalizeName = (name: string) => name.trim().toLowerCase();

export function findRecipe(recipes: Recipe[] | undefined, mealName: string): Recipe | undefined {
  const key = normalizeName(mealName);
  return recipes?.find(recipe => normalizeName(recipe.name) === key);
}

export type MealOption = {
  name: string;
  recipe?: Recipe;
  /** Slots it has been planned in before, most first. */
  pastSlots: MealSlot[];
  timesPlanned: number;
  /** Slots it belongs to: the recipe's tags, else where it was planned before. Empty = unknown. */
  slots: MealSlot[];
  favorite: boolean;
};

/**
 * Every meal the family could pick: cookbook recipes and past meals, merged by
 * name and sorted A–Z. Untagged recipes with no history belong everywhere.
 */
export function buildMealOptions(recipes: Recipe[] | undefined, history: MealPlanEntry[] | undefined): MealOption[] {
  const byKey = new Map<string, MealOption>();
  const slotCounts = new Map<string, Map<MealSlot, number>>();
  for (const entry of history ?? []) {
    const name = entry.meal.trim();
    if (!name || !isMealSlot(entry.mealType)) continue;
    const key = normalizeName(name);
    const option = byKey.get(key) ?? { name, pastSlots: [], timesPlanned: 0, slots: [], favorite: false };
    option.timesPlanned += 1;
    byKey.set(key, option);
    const counts = slotCounts.get(key) ?? new Map<MealSlot, number>();
    counts.set(entry.mealType, (counts.get(entry.mealType) ?? 0) + 1);
    slotCounts.set(key, counts);
  }
  for (const recipe of recipes ?? []) {
    const key = normalizeName(recipe.name);
    const option = byKey.get(key) ?? { name: recipe.name.trim(), pastSlots: [], timesPlanned: 0, slots: [], favorite: false };
    option.name = recipe.name.trim();
    option.recipe = recipe;
    option.favorite = !!recipe.favorite;
    byKey.set(key, option);
  }
  for (const [key, option] of byKey) {
    const counts = slotCounts.get(key);
    option.pastSlots = counts ? [...counts.entries()].sort((a, b) => b[1] - a[1]).map(([slot]) => slot) : [];
    const tagged = option.recipe?.mealTypes?.filter(isMealSlot);
    option.slots = tagged && tagged.length ? tagged : option.pastSlots;
  }
  return [...byKey.values()].sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }));
}

export function optionFitsSlot(option: MealOption, slot: MealSlot): boolean {
  return option.slots.length === 0 || option.slots.includes(slot);
}

export const RATING_LABEL: Record<string, string> = { love: "Loved it", ok: "It's okay", skip: "Skip next time" };
