import { useState } from "react";
import { Minus, Plus } from "lucide-react";
import { ingredientView } from "@/lib/ingredients";
import { getMatchedInventoryNames } from "@/lib/inventory-utils";
import type { KitchenInventoryItem } from "@/hooks/useKitchenInventory";

type Ingredient = { name: string; quantity?: string | null };

/**
 * A recipe's ingredients as name + amount, with a servings control that
 * scales the amounts (only when the recipe says how many it serves).
 */
export function RecipeIngredients({
  ingredients,
  servings,
  inventory,
  large = false,
}: {
  ingredients: Ingredient[];
  servings?: number | null;
  inventory?: KitchenInventoryItem[];
  large?: boolean;
}) {
  const base = servings && servings > 0 ? servings : null;
  const [people, setPeople] = useState(base ?? 0);
  const factor = base ? people / base : 1;
  if (!ingredients.length) return null;
  return (
    <div>
      <div className="mb-2 flex items-center justify-between gap-3">
        <p className="text-xs font-bold uppercase tracking-wide text-muted-foreground">Ingredients</p>
        {base && (
          <div className="flex items-center gap-1" role="group" aria-label="Servings">
            <button type="button" aria-label="Fewer servings" disabled={people <= 1} onClick={() => setPeople(p => Math.max(1, p - 1))} className="flex h-9 w-9 items-center justify-center rounded-lg border border-border bg-card disabled:opacity-40">
              <Minus className="h-4 w-4" />
            </button>
            <span className="min-w-[5.5rem] text-center text-sm font-semibold" aria-live="polite">Serves {people}</span>
            <button type="button" aria-label="More servings" disabled={people >= 40} onClick={() => setPeople(p => Math.min(40, p + 1))} className="flex h-9 w-9 items-center justify-center rounded-lg border border-border bg-card disabled:opacity-40">
              <Plus className="h-4 w-4" />
            </button>
          </div>
        )}
      </div>
      <ul className={`divide-y divide-border/50 rounded-xl border border-border/60 bg-card ${large ? "text-base" : "text-sm"}`}>
        {ingredients.map((ingredient, index) => {
          const view = ingredientView(ingredient, factor);
          const have = inventory?.length ? getMatchedInventoryNames([{ name: view.name }], inventory).length > 0 : false;
          return (
            <li key={`${ingredient.name}-${index}`} className="flex items-baseline gap-3 px-3 py-2">
              <span className="min-w-0 flex-1">{view.name}</span>
              {have && <span className="shrink-0 rounded border border-primary/20 bg-primary/10 px-1.5 py-0.5 text-[10px] font-bold text-primary">Have it</span>}
              {view.amount && <span className="shrink-0 text-right font-semibold tabular-nums text-muted-foreground">{view.amount}</span>}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
