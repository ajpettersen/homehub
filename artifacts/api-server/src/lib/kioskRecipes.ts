import { db, mealPlansTable, recipesTable } from "@workspace/db";
import { and, eq, inArray, sql } from "drizzle-orm";
import { readShortSteps } from "./recipeShortSteps";

/**
 * Guided cooking on the wall screen: read-only. A planned meal links to a
 * cookbook recipe by name (case and spaces ignored), within the screen's own
 * household. Only what cooking needs leaves the server: never the source link,
 * notes, ratings or ids of other rows.
 */

const MAX_STEPS = 60;
const MAX_INGREDIENTS = 60;

/** A meal's key for cookableMeals: its property plus its lower-cased name. */
export function cookableKey(propertyId: number, meal: string): string {
  return `${propertyId}:${meal.trim().toLowerCase()}`;
}

/**
 * Which of these meals have a cookbook recipe with steps in the meal's own
 * property (the same place the recipe route looks), as cookableKey values.
 */
export async function cookableMeals(propertyIds: number[], meals: Array<{ propertyId: number; meal: string }>): Promise<Set<string>> {
  const names = [...new Set(meals.map(item => item.meal.trim().toLowerCase()).filter(Boolean))];
  if (propertyIds.length === 0 || names.length === 0) return new Set();
  const rows = await db.select({ propertyId: recipesTable.propertyId, name: sql<string>`lower(btrim(${recipesTable.name}))` })
    .from(recipesTable)
    .where(and(
      inArray(recipesTable.propertyId, propertyIds),
      inArray(sql`lower(btrim(${recipesTable.name}))`, names),
      // A malformed row must not break the query for the whole household.
      sql`jsonb_typeof(${recipesTable.instructions}) = 'array' AND jsonb_array_length(${recipesTable.instructions}) > 0`,
    ));
  return new Set(rows.map(row => cookableKey(row.propertyId, row.name)));
}

export type KioskRecipe = {
  meal: string;
  servings: number | null;
  prepMinutes: number | null;
  cookMinutes: number | null;
  ingredients: Array<{ name: string; quantity: string | null }>;
  steps: string[];
  /** A short, plain version of each step (same order), or null if none is made yet. */
  shortSteps: string[] | null;
};

/** The recipe for one meal on this week's plan, or null. */
export async function kioskRecipeForMeal(propertyIds: number[], mealPlanId: number, weekStart: string): Promise<KioskRecipe | null> {
  if (propertyIds.length === 0) return null;
  const [plan] = await db.select({ meal: mealPlansTable.meal, propertyId: mealPlansTable.propertyId })
    .from(mealPlansTable)
    .where(and(
      eq(mealPlansTable.id, mealPlanId),
      inArray(mealPlansTable.propertyId, propertyIds),
      eq(mealPlansTable.weekStart, weekStart),
    ))
    .limit(1);
  if (!plan) return null;
  const [recipe] = await db.select({
    id: recipesTable.id,
    servings: recipesTable.servings,
    prepMinutes: recipesTable.prepMinutes,
    cookMinutes: recipesTable.cookMinutes,
    ingredients: recipesTable.ingredients,
    instructions: recipesTable.instructions,
  })
    .from(recipesTable)
    .where(and(
      eq(recipesTable.propertyId, plan.propertyId),
      eq(sql`lower(btrim(${recipesTable.name}))`, plan.meal.trim().toLowerCase()),
      sql`jsonb_typeof(${recipesTable.instructions}) = 'array' AND jsonb_array_length(${recipesTable.instructions}) > 0`,
    ))
    .limit(1);
  if (!recipe) return null;
  // Only short steps already made in the app: the screen never asks for new ones (that's a paid call).
  const short = (await readShortSteps([recipe]).catch(() => new Map<number, string[]>())).get(recipe.id) ?? null;
  // Short steps line up with the string steps (readShortSteps checks that count).
  const all = (recipe.instructions ?? []).filter((step): step is string => typeof step === "string");
  const kept = all.map((step, index) => ({ step, short: short?.[index] ?? null }))
    .filter(item => item.step.trim())
    .slice(0, MAX_STEPS);
  return {
    meal: plan.meal,
    servings: recipe.servings ?? null,
    prepMinutes: recipe.prepMinutes ?? null,
    cookMinutes: recipe.cookMinutes ?? null,
    ingredients: (recipe.ingredients ?? []).slice(0, MAX_INGREDIENTS).map(item => ({
      name: String(item.name ?? "").slice(0, 300),
      quantity: typeof item.quantity === "string" ? item.quantity.slice(0, 100) : null,
    })),
    steps: kept.map(item => item.step.slice(0, 2_000)),
    shortSteps: short ? kept.map(item => String(item.short ?? item.step).slice(0, 300)) : null,
  };
}
