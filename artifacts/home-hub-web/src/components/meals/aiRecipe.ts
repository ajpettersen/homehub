// Asks the AI for a full recipe (ingredients + steps) for an existing
// AI-sourced cookbook entry and saves the result onto it. Shared so both the
// Cookbook's own "open to fill in details" flow and the "save straight from
// a planned meal" flow produce the same fully-detailed recipe. New AI recipes
// get their short guided-cooking steps right away too.
import { requestShortSteps } from "./shortSteps";

export async function fetchAndSaveAiRecipeDetails(
  recipe: { id: string; name: string; instructions: string[]; propertyId?: string },
  updateRecipeMutateAsync: (args: { id: string; data: Record<string, unknown> }) => Promise<unknown>,
): Promise<void> {
  if (recipe.instructions.length > 0) return;
  const response = await fetch("/api/ai/meal-recipe", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ meal: recipe.name, generateImage: false }),
  });
  const data = await response.json().catch(() => null) as {
    recipe?: {
      ingredients?: string[];
      steps?: string[];
      servings?: number;
      prepTime?: string;
      cookTime?: string;
    };
    error?: string;
  } | null;
  if (!response.ok || !data?.recipe) {
    throw new Error(data?.error || "Could not create this recipe.");
  }
  const details = data.recipe;
  const ingredients = (details.ingredients ?? [])
    .filter(item => typeof item === "string" && item.trim())
    .map(item => ({ name: item.trim(), category: "other" }));
  const instructions = (details.steps ?? []).filter(step => typeof step === "string" && step.trim());
  if (!ingredients.length || !instructions.length) throw new Error("The generated recipe was incomplete.");

  await updateRecipeMutateAsync({
    id: recipe.id,
    data: {
      ingredients,
      instructions,
      servings: Number.isInteger(details.servings) ? details.servings : null,
      prepMinutes: Number.parseInt(details.prepTime ?? "", 10) || null,
      cookMinutes: Number.parseInt(details.cookTime ?? "", 10) || null,
      sourceType: "ai",
    },
  });
  if (recipe.propertyId) await requestShortSteps(recipe.propertyId, [recipe.id]);
}
