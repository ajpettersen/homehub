import { useEffect, useRef } from "react";

/**
 * Short, plain recipe steps for guided cooking (server: POST
 * /api/recipes/short-steps, stored in recipe_short_steps). Made once per
 * recipe; the wall screen only shows ones already made, so the app makes
 * them for this week's planned recipes and for new AI recipes.
 */
export async function requestShortSteps(propertyId: string, recipeIds: string[]): Promise<Record<string, string[]>> {
  const ids = [...new Set(recipeIds)].slice(0, 8);
  if (!propertyId || ids.length === 0) return {};
  try {
    const response = await fetch("/api/recipes/short-steps", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ propertyId, recipeIds: ids }),
    });
    if (!response.ok) return {};
    const data = await response.json().catch(() => null) as { shortSteps?: Record<string, string[]> } | null;
    return data?.shortSteps ?? {};
  } catch {
    return {};
  }
}

type StepsRecipe = { id: string; instructions?: string[]; shortSteps?: string[] | null };

/** Recipes that have steps but no short version yet. */
export function needsShortSteps(recipe: StepsRecipe | undefined): recipe is StepsRecipe {
  return !!recipe && (recipe.instructions?.length ?? 0) > 0 && !recipe.shortSteps;
}

/**
 * Asks once per page visit for short steps of these recipes (e.g. this
 * week's planned ones), then calls onMade so the caller can refetch.
 */
export function useMakeShortSteps(propertyId: string, recipes: Array<StepsRecipe | undefined>, onMade: () => void): void {
  const asked = useRef(new Set<string>());
  const missing = recipes.filter(needsShortSteps).map(recipe => recipe.id).filter(id => !asked.current.has(id));
  const key = missing.slice(0, 8).sort().join(",");
  useEffect(() => {
    if (!key || !propertyId) return;
    const ids = key.split(",");
    for (const id of ids) asked.current.add(id);
    let cancelled = false;
    void requestShortSteps(propertyId, ids).then(made => {
      if (!cancelled && Object.keys(made).length > 0) onMade();
    });
    return () => { cancelled = true; };
    // onMade is a refetch; asking again for it changing would loop.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, propertyId]);
}
