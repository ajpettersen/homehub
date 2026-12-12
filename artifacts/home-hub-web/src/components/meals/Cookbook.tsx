import React, { useEffect, useRef, useState } from "react";
import {
  useGetRecipes, getGetRecipesQueryKey, useCreateRecipe, useUpdateRecipe, useDeleteRecipe, useAutoTagRecipes,
  type Recipe,
} from "@workspace/api-client-react";
import { useQueryClient } from "@tanstack/react-query";
import {
  BookOpen, CalendarPlus, Copy, MoreHorizontal, Camera, ChefHat, ExternalLink, Loader2, Plus, Search, Star, ThumbsDown, ThumbsUp, Check, Trash2, X,
} from "lucide-react";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import type { KitchenInventoryItem } from "@/hooks/useKitchenInventory";
import { GuidedCooking, IngredientShopping } from "./RecipeTools";
import { RecipeImport } from "./RecipeImport";
import { RecipeIngredients } from "./RecipeIngredients";
import { fetchAndSaveAiRecipeDetails } from "./aiRecipe";
import { useKeyboardSafeStyle } from "./keyboardSafe";
import { SwipeToDelete } from "./SwipeToDelete";
import { useUndo } from "./useUndo";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { MEAL_SLOTS, RATING_LABEL, SLOT_LABEL, isMealSlot, normalizeName, type MealSlot } from "./plan/mealPlan";

type Filter = "all" | "favorites" | MealSlot;

function apiError(error: unknown, fallback = "Something went wrong.") {
  const e = error as { data?: { error?: string }; message?: string };
  return e?.data?.error || e?.message || fallback;
}

/**
 * The family's cookbook: search, filter by when it's eaten or favorites, and
 * open any recipe big. The first visit sorts untagged recipes into
 * breakfast/lunch/dinner/snack once (server: POST /recipes/auto-tag).
 */
export function Cookbook({
  propertyId,
  inventory,
  thisWeeksMealNames,
  focusRecipeName,
  onClearFocus,
  onAddToPlan,
}: {
  propertyId: string;
  inventory: KitchenInventoryItem[];
  thisWeeksMealNames: string[];
  focusRecipeName?: string | null;
  onClearFocus?: () => void;
  onAddToPlan: (name: string, slot?: MealSlot) => void;
}) {
  const queryClient = useQueryClient();
  const params = { propertyId };
  const key = getGetRecipesQueryKey(params);
  const { data: recipes, isLoading } = useGetRecipes(params, { query: { queryKey: key, enabled: !!propertyId } });
  const createRecipe = useCreateRecipe();
  const deleteRecipe = useDeleteRecipe();
  const updateRecipe = useUpdateRecipe();
  const [hidden, setHidden] = useState<Set<string>>(() => new Set());
  const [listError, setListError] = useState("");
  const undo = useUndo(setListError);
  const autoTag = useAutoTagRecipes();
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<Filter>("all");
  const [openId, setOpenId] = useState<string | null>(null);
  const [adding, setAdding] = useState<"type" | "photo" | null>(null);
  const [newName, setNewName] = useState("");
  const [addError, setAddError] = useState("");
  const triedTagging = useRef(false);

  const invalidate = () => queryClient.invalidateQueries({ queryKey: key });

  // Sort untagged recipes once per visit; the server remembers the answer.
  useEffect(() => {
    if (!recipes || triedTagging.current || !propertyId) return;
    if (!recipes.some(recipe => recipe.mealTypes == null)) return;
    triedTagging.current = true;
    autoTag.mutate({ data: { propertyId } }, { onSuccess: result => { if (result.tagged > 0) void invalidate(); } });
  }, [recipes, propertyId]);

  useEffect(() => {
    if (!focusRecipeName || !recipes) return;
    const found = recipes.find(r => normalizeName(r.name) === normalizeName(focusRecipeName));
    if (found) setOpenId(found.id);
    onClearFocus?.();
  }, [focusRecipeName, recipes]);

  if (isLoading) {
    return <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">{[1, 2, 3].map(i => <div key={i} className="h-28 animate-pulse rounded-2xl bg-muted" />)}</div>;
  }

  const all = (recipes ?? []).filter(recipe => !hidden.has(recipe.id));
  const hide = (ids: string[], on: boolean) => setHidden(prev => {
    const next = new Set(prev);
    for (const id of ids) on ? next.add(id) : next.delete(id);
    return next;
  });

  // Deleting waits a few seconds behind an Undo bar (useUndo).
  const deleteLater = (recipe: Recipe) => {
    setListError("");
    if (openId === recipe.id) setOpenId(null);
    hide([recipe.id], true);
    undo.offer(`Deleted “${recipe.name}”`, async () => {
      await deleteRecipe.mutateAsync({ id: recipe.id });
      await invalidate();
      hide([recipe.id], false);
    }, () => hide([recipe.id], false));
  };

  // Same name twice ("Home pizza night"): keep the fullest copy, fold in the
  // others' favorite, meal types and notes, then delete the rest.
  const duplicates = findDuplicates(all);
  const mergeDuplicates = (group: Recipe[]) => {
    setListError("");
    const [keep, ...rest] = [...group].sort(fullestFirst);
    const types = [...new Set(group.flatMap(r => (r.mealTypes ?? []).filter(isMealSlot)))];
    const notes = keep.notes?.trim() ? keep.notes : rest.find(r => r.notes?.trim())?.notes ?? null;
    const favorite = group.some(r => r.favorite);
    const ids = rest.map(r => r.id);
    hide(ids, true);
    undo.offer(`Merged ${group.length} “${keep.name}” recipes`, async () => {
      await updateRecipe.mutateAsync({ id: keep.id, data: { favorite, mealTypes: types, notes } });
      for (const id of ids) await deleteRecipe.mutateAsync({ id });
      await invalidate();
      hide(ids, false);
    }, () => hide(ids, false));
  };
  const q = query.trim().toLowerCase();
  const thisWeek = new Set(thisWeeksMealNames.map(normalizeName));
  const counts: Record<Filter, number> = {
    all: all.length,
    favorites: all.filter(r => r.favorite).length,
    breakfast: 0, lunch: 0, dinner: 0, snack: 0,
  };
  for (const recipe of all) for (const slot of recipe.mealTypes ?? []) if (isMealSlot(slot)) counts[slot] += 1;
  const shown = all
    .filter(recipe => !q || recipe.name.toLowerCase().includes(q))
    .filter(recipe => filter === "all" ? true : filter === "favorites" ? recipe.favorite : (recipe.mealTypes ?? []).includes(filter))
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }));
  const shownThisWeek = !q && filter === "all" ? shown.filter(r => thisWeek.has(normalizeName(r.name))) : [];
  const openRecipe = all.find(r => r.id === openId) ?? null;

  const addTyped = (event: React.FormEvent) => {
    event.preventDefault();
    if (!newName.trim()) return;
    setAddError("");
    createRecipe.mutate(
      { data: { name: newName.trim(), propertyId, sourceType: "ai", notes: null } },
      {
        onSuccess: recipe => { setNewName(""); setAdding(null); void invalidate(); setOpenId(recipe.id); },
        onError: err => setAddError(apiError(err)),
      },
    );
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-col gap-2 lg:flex-row">
        <div className="relative flex-1">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <input value={query} onChange={e => setQuery(e.target.value)} placeholder={`Search ${all.length} recipes`} aria-label="Search the cookbook" className="min-h-11 w-full rounded-xl border border-border bg-background pl-9 pr-9 text-sm font-medium focus:border-primary focus:outline-none" />
          {query && <button type="button" onClick={() => setQuery("")} aria-label="Clear search" className="absolute right-2 top-1/2 flex h-8 w-8 -translate-y-1/2 items-center justify-center rounded-full text-muted-foreground hover:bg-muted"><X className="h-4 w-4" /></button>}
        </div>
        <div className="flex gap-2">
          <button type="button" onClick={() => setAdding(adding === "type" ? null : "type")} className="flex min-h-11 flex-1 items-center justify-center gap-1.5 rounded-xl bg-primary px-4 text-sm font-bold text-primary-foreground lg:flex-none"><Plus className="h-4 w-4" /> Add recipe</button>
          <button type="button" onClick={() => setAdding(adding === "photo" ? null : "photo")} className="flex min-h-11 flex-1 items-center justify-center gap-1.5 rounded-xl border border-border bg-card px-4 text-sm font-bold lg:flex-none"><Camera className="h-4 w-4" /> From a photo</button>
        </div>
      </div>

      {adding === "type" && (
        <form onSubmit={addTyped} className="flex flex-col gap-2 rounded-2xl border-2 border-primary/20 bg-card p-3 sm:flex-row">
          <input autoFocus value={newName} onChange={e => setNewName(e.target.value)} maxLength={300} placeholder="Recipe name, e.g. Chicken quesadillas" className="min-h-11 flex-1 rounded-xl border border-border bg-background px-3 text-sm" />
          <button type="submit" disabled={!newName.trim() || createRecipe.isPending} className="min-h-11 rounded-xl bg-primary px-4 text-sm font-bold text-primary-foreground disabled:opacity-50">Save — we'll write the recipe</button>
          {addError && <p role="alert" className="text-xs text-destructive">{addError}</p>}
        </form>
      )}
      {adding === "photo" && <RecipeImport propertyId={propertyId} onSaved={async recipe => { setAdding(null); setOpenId(recipe.id); }} />}

      {duplicates.map(group => (
        <div key={group[0].id} className="flex flex-wrap items-center gap-2 rounded-2xl border border-amber-300/60 bg-amber-50 px-3 py-2 text-sm text-amber-900 dark:bg-amber-950/30 dark:text-amber-100" data-testid="duplicate-recipes">
          <Copy className="h-4 w-4 shrink-0" aria-hidden />
          <span className="min-w-0 flex-1">{group.length} recipes are called “{group[0].name}”.</span>
          <button type="button" onClick={() => mergeDuplicates(group)} className="min-h-10 rounded-xl bg-amber-600 px-3 text-sm font-bold text-white">Merge into one</button>
        </div>
      ))}
      {listError && <p role="alert" className="text-sm font-medium text-destructive">{listError}</p>}

      <div className="flex gap-1.5 overflow-x-auto pb-1" role="group" aria-label="Filter recipes">
        {(["all", "favorites", ...MEAL_SLOTS] as Filter[]).map(key => (
          <button key={key} type="button" aria-pressed={filter === key} onClick={() => setFilter(key)} className={`flex min-h-9 shrink-0 items-center gap-1 rounded-full border px-3 text-xs font-bold ${filter === key ? "border-primary bg-primary text-primary-foreground" : "border-border bg-background text-muted-foreground hover:text-foreground"}`}>
            {key === "favorites" && <Star className="h-3 w-3" />}
            {key === "all" ? "All" : key === "favorites" ? "Favorites" : SLOT_LABEL[key]} ({counts[key]})
          </button>
        ))}
      </div>

      {all.length === 0 ? (
        <div className="flex flex-col items-center gap-2 py-16 text-center text-muted-foreground">
          <BookOpen className="h-10 w-10 opacity-20" />
          <p className="text-sm font-medium">No recipes yet</p>
          <p className="max-w-xs text-xs">Add one above, or open a planned meal and choose “Save to cookbook”.</p>
        </div>
      ) : shown.length === 0 ? (
        <p className="py-12 text-center text-sm text-muted-foreground">{q ? `No recipes match “${query}”.` : filter === "favorites" ? "No favorites yet: tap the star on a recipe." : `No ${filter} recipes yet.`}</p>
      ) : (
        <>
          {shownThisWeek.length > 0 && (
            <section>
              <h3 className="mb-2 px-1 text-xs font-bold uppercase tracking-wider text-primary">On this week's plan</h3>
              <RecipeGrid recipes={shownThisWeek} onOpen={setOpenId} onDelete={deleteLater} />
            </section>
          )}
          <section>
            {shownThisWeek.length > 0 && <h3 className="mb-2 px-1 text-xs font-bold uppercase tracking-wider text-muted-foreground">All recipes A–Z</h3>}
            <RecipeGrid recipes={shown} onOpen={setOpenId} onDelete={deleteLater} />
          </section>
        </>
      )}

      <RecipeDialog
        recipe={openRecipe}
        propertyId={propertyId}
        inventory={inventory}
        onClose={() => setOpenId(null)}
        onChanged={invalidate}
        onAddToPlan={onAddToPlan}
        onDelete={deleteLater}
      />
      {undo.bar}
    </div>
  );
}

function RecipeGrid({ recipes, onOpen, onDelete }: { recipes: Recipe[]; onOpen: (id: string) => void; onDelete: (recipe: Recipe) => void }) {
  return (
    <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
      {recipes.map(recipe => (
        <SwipeToDelete key={recipe.id} label={recipe.name} onDelete={() => onDelete(recipe)}>
          <div className="relative h-full">
            <button type="button" onClick={() => onOpen(recipe.id)} className="flex h-full min-h-[5.5rem] w-full flex-col justify-between gap-2 rounded-2xl border border-border/60 bg-card p-3 pr-12 text-left transition-shadow hover:border-border hover:shadow-md" data-testid="recipe-card">
              <span className="flex items-start gap-2">
                <span className="line-clamp-2 min-w-0 flex-1 font-semibold leading-snug">{recipe.name}</span>
                {recipe.favorite && <Star className="mt-0.5 h-4 w-4 shrink-0 fill-amber-400 text-amber-500" aria-label="Favorite" />}
              </span>
              <span className="flex flex-wrap items-center gap-1.5 text-[11px] text-muted-foreground">
                {(recipe.mealTypes ?? []).filter(isMealSlot).map(slot => <span key={slot} className="rounded-full bg-muted px-2 py-0.5 font-bold">{SLOT_LABEL[slot]}</span>)}
                {recipe.timesCooked > 0 && <span>{recipe.timesCooked}× made</span>}
                {recipe.aggregateRating && <span>{RATING_LABEL[recipe.aggregateRating]}</span>}
                {recipe.instructions.length === 0 && <span className="italic">No steps yet</span>}
              </span>
            </button>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button type="button" aria-label={`More for ${recipe.name}`} className="absolute right-1.5 top-1.5 flex h-10 w-10 items-center justify-center rounded-full text-muted-foreground hover:bg-muted hover:text-foreground">
                  <MoreHorizontal className="h-4 w-4" />
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem onSelect={() => onOpen(recipe.id)}><BookOpen className="mr-2 h-4 w-4" /> Open</DropdownMenuItem>
                <DropdownMenuItem onSelect={() => onDelete(recipe)} className="text-destructive focus:text-destructive"><Trash2 className="mr-2 h-4 w-4" /> Delete</DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </SwipeToDelete>
      ))}
    </div>
  );
}

function recipeContent(recipe: Recipe) {
  return recipe.instructions.length * 2 + recipe.ingredients.length + recipe.timesCooked + (recipe.notes?.trim() ? 1 : 0);
}

function fullestFirst(a: Recipe, b: Recipe) {
  return recipeContent(b) - recipeContent(a) || Number(a.id) - Number(b.id);
}

function findDuplicates(recipes: Recipe[]): Recipe[][] {
  const byName = new Map<string, Recipe[]>();
  for (const recipe of recipes) {
    const key = normalizeName(recipe.name);
    if (!key) continue;
    byName.set(key, [...(byName.get(key) ?? []), recipe]);
  }
  return [...byName.values()].filter(group => group.length > 1);
}

function RecipeDialog({ recipe, propertyId, inventory, onClose, onChanged, onAddToPlan, onDelete }: {
  recipe: Recipe | null;
  propertyId: string;
  inventory: KitchenInventoryItem[];
  onClose: () => void;
  onChanged: () => Promise<unknown> | void;
  onAddToPlan: (name: string, slot?: MealSlot) => void;
  onDelete: (recipe: Recipe) => void;
}) {
  const updateRecipe = useUpdateRecipe();
  const [generating, setGenerating] = useState(false);
  const [error, setError] = useState("");
  const [notes, setNotes] = useState("");
  const [notesSaved, setNotesSaved] = useState(false);
  const [cooking, setCooking] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const tried = useRef<string | null>(null);

  useEffect(() => {
    if (!recipe) return;
    setNotes(recipe.notes ?? "");
    setNotesSaved(false);
    setError("");
    setConfirmDelete(false);
    // AI-sourced entries without steps get filled in when opened.
    if (recipe.sourceType === "ai" && recipe.instructions.length === 0 && tried.current !== recipe.id) {
      tried.current = recipe.id;
      void generate(recipe);
    }
  }, [recipe?.id]);

  const generate = async (target: Recipe) => {
    setGenerating(true);
    setError("");
    try {
      await fetchAndSaveAiRecipeDetails(target, args => updateRecipe.mutateAsync(args));
      await onChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not write this recipe.");
    } finally {
      setGenerating(false);
    }
  };

  const save = async (data: Record<string, unknown>) => {
    if (!recipe) return;
    setError("");
    try {
      await updateRecipe.mutateAsync({ id: recipe.id, data });
      await onChanged();
    } catch (err) {
      setError(apiError(err, "That didn't save."));
    }
  };

  const keyboardSafe = useKeyboardSafeStyle(!!recipe);

  if (cooking && recipe) return <GuidedCooking recipe={recipe} onClose={() => setCooking(false)} />;

  const types = (recipe?.mealTypes ?? []).filter(isMealSlot);
  const href = recipe?.sourceUrl ? (() => { try { const u = new URL(recipe.sourceUrl!); return u.protocol.startsWith("http") ? u.toString() : null; } catch { return null; } })() : null;

  return (
    <Dialog open={!!recipe} onOpenChange={open => { if (!open) onClose(); }}>
      {recipe && (
        <DialogContent className="gap-5 sm:max-w-2xl" style={keyboardSafe} data-testid="recipe-detail">
          <DialogHeader className="pr-10 text-left">
            <div className="flex items-start gap-3">
              <DialogTitle className="min-w-0 flex-1 text-3xl leading-tight">{recipe.name}</DialogTitle>
              <button type="button" aria-pressed={!!recipe.favorite} onClick={() => void save({ favorite: !recipe.favorite })} className={`flex min-h-10 shrink-0 items-center gap-1.5 rounded-xl border px-3 text-sm font-bold ${recipe.favorite ? "border-amber-300 bg-amber-50 text-amber-700 dark:bg-amber-950/40 dark:text-amber-200" : "border-border text-muted-foreground"}`}>
                <Star className={`h-4 w-4 ${recipe.favorite ? "fill-amber-400 text-amber-500" : ""}`} /> {recipe.favorite ? "Favorite" : "Add to favorites"}
              </button>
            </div>
            <p className="flex flex-wrap gap-x-3 text-sm text-muted-foreground">
              {recipe.prepMinutes ? <span>Prep {recipe.prepMinutes} min</span> : null}
              {recipe.cookMinutes ? <span>Cook {recipe.cookMinutes} min</span> : null}
              {recipe.timesCooked > 0 && <span>{recipe.timesCooked}× made</span>}
              {recipe.aggregateRating && <span className="inline-flex items-center gap-1">{recipe.aggregateRating === "love" ? <ThumbsUp className="h-3.5 w-3.5" /> : recipe.aggregateRating === "skip" ? <ThumbsDown className="h-3.5 w-3.5" /> : <Check className="h-3.5 w-3.5" />}{RATING_LABEL[recipe.aggregateRating]}</span>}
            </p>
          </DialogHeader>

          <div>
            <p className="mb-1.5 text-xs font-bold uppercase tracking-wide text-muted-foreground">Eaten for</p>
            <div className="flex flex-wrap gap-1.5" role="group" aria-label="When this is eaten">
              {MEAL_SLOTS.map(slot => {
                const on = types.includes(slot);
                return (
                  <button key={slot} type="button" aria-pressed={on} onClick={() => {
                    const next = on ? types.filter(t => t !== slot) : [...types, slot];
                    void save({ mealTypes: next });
                  }} className={`min-h-9 rounded-full border px-3 text-xs font-bold ${on ? "border-primary bg-primary text-primary-foreground" : "border-border text-muted-foreground"}`}>
                    {SLOT_LABEL[slot]}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="grid grid-cols-2 gap-2">
            <button type="button" onClick={() => { onAddToPlan(recipe.name, types[0]); onClose(); }} className="flex min-h-12 items-center justify-center gap-2 rounded-xl bg-primary px-3 text-sm font-bold text-primary-foreground">
              <CalendarPlus className="h-4 w-4" /> Add to meal plan
            </button>
            <button type="button" disabled={recipe.instructions.length === 0} onClick={() => setCooking(true)} className="flex min-h-12 items-center justify-center gap-2 rounded-xl border border-primary/30 bg-primary/5 px-3 text-sm font-bold text-primary disabled:opacity-40">
              <ChefHat className="h-4 w-4" /> Cook step by step
            </button>
          </div>

          {error && <p role="alert" className="text-sm font-medium text-destructive">{error}</p>}
          {generating && <p className="rounded-xl bg-primary/5 p-3 text-sm text-primary"><Loader2 className="mr-2 inline h-4 w-4 animate-spin" />Writing the ingredients and steps…</p>}
          {!generating && recipe.instructions.length === 0 && recipe.sourceType !== "ai" && (
            <button type="button" onClick={() => void generate({ ...recipe })} className="min-h-11 rounded-xl border border-dashed border-primary/40 text-sm font-bold text-primary">Write ingredients and steps with AI</button>
          )}

          <RecipeIngredients ingredients={recipe.ingredients} servings={recipe.servings} inventory={inventory} />

          {recipe.instructions.length > 0 && (
            <div>
              <p className="mb-2 text-xs font-bold uppercase tracking-wide text-muted-foreground">Steps</p>
              <ol className="space-y-2.5 text-sm leading-relaxed">
                {recipe.instructions.map((step, index) => (
                  <li key={index} className="flex gap-3"><span className="w-5 shrink-0 font-bold text-primary">{index + 1}</span><span>{step}</span></li>
                ))}
              </ol>
            </div>
          )}

          {recipe.ingredients.length > 0 && <IngredientShopping propertyId={propertyId} recipe={recipe} />}

          <div className="space-y-2">
            <label htmlFor="recipe-notes" className="text-xs font-bold uppercase tracking-wide text-muted-foreground">Notes</label>
            <textarea id="recipe-notes" rows={3} value={notes} maxLength={10000} onChange={e => { setNotes(e.target.value); setNotesSaved(false); }} placeholder="Swaps, what the kids like, double it for leftovers…" className="w-full resize-y rounded-xl border border-border bg-background px-3 py-2 text-sm" />
            <div className="flex items-center justify-end gap-3">
              {notesSaved && <span className="text-xs text-primary">Saved.</span>}
              <button type="button" disabled={notes === (recipe.notes ?? "")} onClick={() => void save({ notes: notes || null }).then(() => setNotesSaved(true))} className="min-h-10 rounded-lg bg-primary px-4 text-sm font-bold text-primary-foreground disabled:opacity-40">Save notes</button>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-4">
            {href ? <a href={href} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1.5 text-sm text-primary hover:underline"><ExternalLink className="h-4 w-4" /> Original recipe</a> : <span />}
            {confirmDelete ? (
              <span className="flex items-center gap-2">
                <span className="text-sm">Delete this recipe?</span>
                <button type="button" onClick={() => setConfirmDelete(false)} className="min-h-10 rounded-lg border border-border px-3 text-sm font-semibold">Keep</button>
                <button type="button" onClick={() => onDelete(recipe)} className="min-h-10 rounded-lg bg-destructive px-3 text-sm font-bold text-destructive-foreground">Delete</button>
              </span>
            ) : (
              <button type="button" onClick={() => setConfirmDelete(true)} className="flex min-h-10 items-center gap-1.5 rounded-lg px-3 text-sm font-semibold text-destructive hover:bg-destructive/5"><Trash2 className="h-4 w-4" /> Delete recipe</button>
            )}
          </div>
        </DialogContent>
      )}
    </Dialog>
  );
}
