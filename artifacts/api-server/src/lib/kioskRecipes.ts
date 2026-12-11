import { db, mealPlansTable, recipesTable } from "@workspace/db";
import { and, eq, inArray, sql } from "drizzle-orm";

/**
 * Guided cooking on the wall screen: read-only. A planned meal links to a
 * cookbook recipe by name (case and spaces ignored), within the screen's own
 * household. Only what cooking needs leaves the server: never the source link,
 * notes, ratings or ids of other rows.
 */

const MAX_STEPS = 60;
const MAX_INGREDIENTS = 60;

/** Lower-cased names (of these meals) that have a cookbook recipe with steps. */
export async function cookableMealNames(propertyIds: number[], mealNames: string[]): Promise<Set<string>> {
  const names = [...new Set(mealNames.map(name => name.trim().toLowerCase()).filter(Boolean))];
  if (propertyIds.length === 0 || names.length === 0) return new Set();
  const rows = await db.select({ name: sql<string>`lower(btrim(${recipesTable.name}))` })
    .from(recipesTable)
    .where(and(
      inArray(recipesTable.propertyId, propertyIds),
      inArray(sql`lower(btrim(${recipesTable.name}))`, names),
      sql`jsonb_array_length(${recipesTable.instructions}) > 0`,
    ));
  return new Set(rows.map(row => row.name));
}

export type KioskRecipe = {
  meal: string;
  servings: number | null;
  prepMinutes: number | null;
  cookMinutes: number | null;
  ingredients: Array<{ name: string; quantity: string | null }>;
  steps: string[];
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
      sql`jsonb_array_length(${recipesTable.instructions}) > 0`,
    ))
    .limit(1);
  if (!recipe) return null;
  return {
    meal: plan.meal,
    servings: recipe.servings ?? null,
    prepMinutes: recipe.prepMinutes ?? null,
    cookMinutes: recipe.cookMinutes ?? null,
    ingredients: (recipe.ingredients ?? []).slice(0, MAX_INGREDIENTS).map(item => ({
      name: String(item.name ?? "").slice(0, 300),
      quantity: typeof item.quantity === "string" ? item.quantity.slice(0, 100) : null,
    })),
    steps: (recipe.instructions ?? []).filter(step => typeof step === "string" && step.trim()).slice(0, MAX_STEPS).map(step => step.slice(0, 2_000)),
  };
}
