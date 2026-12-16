import { useState } from "react";
import { mainHome } from "@/lib/mainHome";
import { KitchenErrorBoundary } from "@/components/meals/KitchenErrorBoundary";
import { KitchenHistoryDialog } from "@/components/meals/history/KitchenHistoryDialog";
import { clearMealWeek } from "@/components/meals/history/kitchenHistoryApi";
import {
  useGetMealPlans, getGetMealPlansQueryKey,
  useCreateMealPlanEntry, useDeleteMealPlanEntry, useUpdateMealPlanEntry,
  useUpsertMealPlanEntries,
  useGetProperties, getGetPropertiesQueryKey,
  useGetGroceryRequests, getGetGroceryRequestsQueryKey,
  useGetRecipes, getGetRecipesQueryKey,
  useCreateRecipe, useUpdateRecipe,
  useGetFamilyMembers, getGetFamilyMembersQueryKey,
  type MealPlanEntry,
} from "@workspace/api-client-react";
import { useActiveMember } from "@/context/ActiveMemberContext";
import { useGetInventory } from "@/hooks/useKitchenInventory";
import { InventorySection } from "@/components/meals/InventorySection";
import { usePreferences } from "@/context/PreferencesContext";
import { useQueryClient } from "@tanstack/react-query";
import { Link, useLocation, useSearch } from "wouter";
import { BookOpen, Camera, ChevronLeft, ChevronRight, History, Loader2, ShoppingCart, Sparkles, Trash2 } from "lucide-react";
import { addWeeks, format, addDays } from "date-fns";
import { PlanWeekDialog } from "@/components/meals/PlanWeekDialog";
import { GuidedCooking } from "@/components/meals/RecipeTools";
import { GrocerySection, resolveCategory } from "@/components/meals/GroceryList";
import { TabSection } from "@/components/settings/TabSection";
import { Cookbook } from "@/components/meals/Cookbook";
import { PantryMealsDialog } from "@/components/meals/PantryScanner";
import { fetchAndSaveAiRecipeDetails } from "@/components/meals/aiRecipe";
import { useMakeShortSteps } from "@/components/meals/shortSteps";
import { WeekPlanner, DayDialog } from "@/components/meals/plan/WeekPlanner";
import { MealPickerDialog, type ImportedUrlRecipe, type PhotoRecipe } from "@/components/meals/plan/MealPickerDialog";
import { MealDetailDialog, type MoveResult } from "@/components/meals/plan/MealDetailDialog";
import { AddToPlanDialog } from "@/components/meals/plan/AddToPlanDialog";
import {
  DAYS, apiDayToIndex, buildMealOptions, dayIndexToApi, findRecipe, isMealSlot, mondayOfWeek, normalizeName,
  type MealSlot,
} from "@/components/meals/plan/mealPlan";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";

type Tab = "meals" | "shopping" | "recipes" | "inventory";

export default function Kitchen() {
  return (
    <KitchenErrorBoundary>
      <Meals />
    </KitchenErrorBoundary>
  );
}

function Meals() {
  const queryClient = useQueryClient();
  const { preferences } = usePreferences();

  // Week state (Mon-anchored)
  const [weekOffset, setWeekOffset] = useState(0);
  const baseMonday = mondayOfWeek(new Date());
  const monday = addWeeks(baseMonday, weekOffset);
  const weekStart = format(monday, "yyyy-MM-dd");

  const { activeMember } = useActiveMember();
  const { data: familyMembers } = useGetFamilyMembers({ query: { queryKey: getGetFamilyMembersQueryKey() } });
  const members = familyMembers ?? [];

  const { data: properties } = useGetProperties({ query: { queryKey: getGetPropertiesQueryKey() } });
  // Kids' grocery asks waiting for a parent (shown above the shopping list).
  const { data: groceryAsks } = useGetGroceryRequests({ query: { queryKey: getGetGroceryRequestsQueryKey(), retry: false } });
  // Counted like the list above the shopping list: one per item asked for.
  const waitingAsks = new Set((groceryAsks ?? []).map(ask => ask.itemKey || `id:${ask.id}`)).size;
  const houseProperty = mainHome(properties);
  const propertyIdStr = houseProperty ? String(houseProperty.id) : "";

  const { data: inventory } = useGetInventory(propertyIdStr);

  const { data: meals, isLoading } = useGetMealPlans(
    { weekStart },
    { query: { queryKey: getGetMealPlansQueryKey({ weekStart }) } },
  );
  const createMeal = useCreateMealPlanEntry();
  const deleteMeal = useDeleteMealPlanEntry();
  const updateMeal = useUpdateMealPlanEntry();
  const upsertMeals = useUpsertMealPlanEntries();

  const [planWeekOpen, setPlanWeekOpen] = useState(false);
  const [deleteWeekOpen, setDeleteWeekOpen] = useState(false);
  const [isDeletingWeek, setIsDeletingWeek] = useState(false);
  const [deleteWeekError, setDeleteWeekError] = useState("");
  const [pastWeeksOpen, setPastWeeksOpen] = useState(false);
  const [picker, setPicker] = useState<{ dayIndex: number; slot: MealSlot; replaceId?: string } | null>(null);
  const [detailId, setDetailId] = useState<string | null>(null);
  const [dayView, setDayView] = useState<number | null>(null);
  const [addToPlan, setAddToPlan] = useState<{ name: string; slot?: MealSlot } | null>(null);
  const [pantryOpen, setPantryOpen] = useState(false);
  const [cookingRecipeId, setCookingRecipeId] = useState<string | null>(null);
  const [openRecipeName, setOpenRecipeName] = useState<string | null>(null);

  const [, setLocation] = useLocation();
  const searchString = useSearch();
  const viewParam = new URLSearchParams(searchString).get("view");
  const internalToUrl: Record<Tab, string> = { meals: "meal-plan", recipes: "cookbook", shopping: "shopping", inventory: "inventory" };
  const urlToInternal: Record<string, Tab> = { "meal-plan": "meals", cookbook: "recipes", shopping: "shopping", inventory: "inventory" };
  const urlTab = viewParam && urlToInternal[viewParam] ? urlToInternal[viewParam] : null;
  const activeTab: Tab = urlTab || (preferences.tabs.meals.defaultView as Tab) || "meals";
  const setActiveTab = (tab: Tab) => {
    const next = new URLSearchParams(searchString);
    next.set("view", internalToUrl[tab]);
    setLocation(`/meals?${next.toString()}`);
  };

  // Every past meal, for the picker (all weeks, this home only).
  const { data: allMeals } = useGetMealPlans({}, { query: { queryKey: getGetMealPlansQueryKey({}), enabled: activeTab === "meals" } });
  const history = (allMeals ?? []).filter(m => !houseProperty || String(m.propertyId) === propertyIdStr);

  const recipesParams = { propertyId: propertyIdStr };
  const recipesKey = getGetRecipesQueryKey(recipesParams);
  const { data: recipes } = useGetRecipes(recipesParams, { query: { queryKey: recipesKey, enabled: !!houseProperty, staleTime: 30_000 } });
  const createRecipe = useCreateRecipe();
  const updateRecipe = useUpdateRecipe();
  const mealOptions = buildMealOptions(recipes, history);
  // Short guided-cooking steps for this week's planned recipes, so the wall
  // screen has them too (it never asks for new ones itself).
  useMakeShortSteps(propertyIdStr, (meals ?? []).map(meal => findRecipe(recipes, meal.meal)), () => void queryClient.invalidateQueries({ queryKey: recipesKey }));

  const invalidateMeals = () => Promise.all([
    queryClient.invalidateQueries({ queryKey: getGetMealPlansQueryKey({ weekStart }) }),
    queryClient.invalidateQueries({ queryKey: getGetMealPlansQueryKey({}) }),
  ]);
  const invalidateRecipes = () => queryClient.invalidateQueries({ queryKey: recipesKey });

  const requireHome = () => {
    if (!houseProperty) throw new Error("Please set up a home first.");
    return houseProperty;
  };

  /** Put a meal in a slot (replacing what's there). */
  const setSlot = async (dayIndex: number, slot: MealSlot, name: string, replaceId?: string) => {
    const home = requireHome();
    if (replaceId) {
      await updateMeal.mutateAsync({ id: replaceId, data: { meal: name } });
    } else {
      await createMeal.mutateAsync({
        data: { weekStart, dayOfWeek: dayIndexToApi(dayIndex), mealType: slot, meal: name, propertyId: home.id },
      });
    }
    await invalidateMeals();
  };

  const saveMealToCookbook = async (name: string) => {
    const home = requireHome();
    if (findRecipe(recipes, name)) return;
    let saved;
    try {
      saved = await createRecipe.mutateAsync({
        data: {
          name,
          propertyId: String(home.id),
          sourceUrl: null,
          notes: null,
          // AI-sourced with no steps yet: filled in now, and retried when opened.
          sourceType: "ai",
        },
      });
    } catch {
      throw new Error("Couldn't save to the cookbook. Please try again.");
    }
    await invalidateRecipes();
    void fetchAndSaveAiRecipeDetails(saved, args => updateRecipe.mutateAsync(args)).then(invalidateRecipes).catch(() => {});
  };

  const handlePhotoMeal = async (dayIndex: number, slot: MealSlot, replaceId: string | undefined, name: string, recipe: PhotoRecipe | null, saveRecipe: boolean) => {
    const home = requireHome();
    if (saveRecipe && !findRecipe(recipes, name)) {
      if (recipe) {
        await createRecipe.mutateAsync({
          data: {
            name,
            propertyId: String(home.id),
            notes: null,
            ingredients: recipe.ingredients.map(item => ({ name: item.name, ...(item.quantity ? { quantity: item.quantity } : {}), category: resolveCategory(item.category) })),
            instructions: recipe.instructions,
            ...(recipe.servings ? { servings: recipe.servings } : {}),
            sourceType: "image",
          },
        });
        await invalidateRecipes();
      } else {
        await saveMealToCookbook(name);
      }
    }
    await setSlot(dayIndex, slot, name, replaceId);
  };

  const handleImportUrlRecipe = async (dayIndex: number, slot: MealSlot, replaceId: string | undefined, recipe: ImportedUrlRecipe, sourceUrl: string) => {
    const home = requireHome();
    const existingRecipe = findRecipe(recipes, recipe.name);
    const structuredRecipe = {
      name: recipe.name.trim(),
      sourceUrl,
      ingredients: recipe.ingredients
        .filter(item => item.name.trim())
        .map(item => ({ name: item.name.trim(), quantity: item.quantity?.trim() || undefined, category: resolveCategory(item.category) })),
      instructions: recipe.instructions.map(step => step.trim()).filter(Boolean),
      servings: recipe.servings ?? undefined,
      prepMinutes: recipe.prepMinutes ?? undefined,
      cookMinutes: recipe.cookMinutes ?? undefined,
      sourceType: "url" as const,
      notes: null,
    };
    if (existingRecipe) await updateRecipe.mutateAsync({ id: existingRecipe.id, data: structuredRecipe });
    else await createRecipe.mutateAsync({ data: { ...structuredRecipe, propertyId: String(home.id) } });
    await invalidateRecipes();
    await setSlot(dayIndex, slot, recipe.name.trim(), replaceId);
  };

  const handleMove = async (meal: MealPlanEntry, dayIndex: number, slot: MealSlot, swap: boolean): Promise<MoveResult> => {
    try {
      await updateMeal.mutateAsync({ id: meal.id, data: { dayOfWeek: dayIndexToApi(dayIndex), mealType: slot, swap } });
    } catch (err) {
      const e = err as { status?: number; data?: { occupant?: string } };
      if (e?.status === 409) return { ok: false, occupant: e.data?.occupant ?? "another meal" };
      throw new Error("That meal didn't move. Please try again.");
    }
    await invalidateMeals();
    return { ok: true };
  };

  const handleDeleteWeek = async () => {
    if (!meals?.length || isDeletingWeek) return;
    setIsDeletingWeek(true);
    setDeleteWeekError("");
    try {
      // One call: the server keeps a copy in Past weeks, then clears.
      await clearMealWeek(requireHome().id.toString(), weekStart);
      await invalidateMeals();
      setDeleteWeekOpen(false);
    } catch (err) {
      setDeleteWeekError(err instanceof Error && err.message ? err.message : "The week could not be cleared. Please try again.");
    } finally {
      setIsDeletingWeek(false);
    }
  };

  const existingMealsForAi = () => (meals ?? []).map(m => ({ dayName: DAYS[apiDayToIndex(m.dayOfWeek)], mealType: m.mealType, meal: m.meal }));

  const handleChat = async (messages: { role: "user" | "assistant"; content: string }[]) => {
    requireHome();
    const res = await fetch(`/api/ai/meal-plan-chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ messages, existingMeals: existingMealsForAi() }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || "Failed to chat. Please try again.");
    return data.message;
  };

  const handleAISuggestWeek = async (plannerMessages: { role: "user" | "assistant"; content: string }[], imagesBase64: string[]) => {
    const home = requireHome();
    const res = await fetch(`/api/ai/suggest-week`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ plannerMessages, imagesBase64, existingMeals: existingMealsForAi() }),
    });

    // Save an inventory snapshot if at least 2 photos were provided
    if (res.ok) {
      const data = await res.clone().json();
      if (imagesBase64.length >= 2 && Array.isArray(data.inventory)) {
        const inventoryResponse = await fetch(`/api/kitchen-inventory`, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ propertyId: String(home.id), items: data.inventory }),
        });
        if (!inventoryResponse.ok) {
          const errorBody = await inventoryResponse.json().catch(() => null);
          throw new Error(errorBody?.error || "The kitchen inventory could not be updated.");
        }
        queryClient.invalidateQueries({ queryKey: ["kitchen-inventory", String(home.id)] });
      }
    }
    if (!res.ok) {
      const errorBody = await res.json().catch(() => null);
      throw new Error(errorBody?.error || "We couldn't build that meal plan. Please try again.");
    }
    const data = await res.json();
    if (!Array.isArray(data?.days)) throw new Error("The meal plan response was incomplete. Please try again.");

    const dayNameToIndex: Record<string, number> = { monday: 0, tuesday: 1, wednesday: 2, thursday: 3, friday: 4, saturday: 5, sunday: 6 };
    const newMeals: Array<{ dayIndex: number; type: MealSlot; text: string }> = [];
    for (const day of data.days) {
      const idx = dayNameToIndex[day.dayName?.toLowerCase()] ?? -1;
      if (idx === -1) continue;
      for (const [type, value] of [["breakfast", day.breakfast], ["lunch", day.lunch], ["dinner", day.dinner]] as [MealSlot, string][]) {
        if (typeof value !== "string" || !value.trim()) continue;
        newMeals.push({ dayIndex: idx, type, text: value.trim() });
      }
    }
    if (newMeals.length === 0) return;
    await upsertMeals.mutateAsync({
      data: {
        fillEmptyOnly: true,
        items: newMeals.map(meal => ({
          weekStart,
          dayOfWeek: dayIndexToApi(meal.dayIndex),
          mealType: meal.type,
          meal: meal.text,
          propertyId: String(home.id),
        })),
      },
    });
    try {
      const existingRecipeNames = new Set((recipes ?? []).map(recipe => normalizeName(recipe.name)));
      const suggestedRecipeNames = [...new Set(newMeals.map(meal => meal.text.trim()).filter(name => !/eat(?:ing)? out|restaurant|takeout|leftovers?/i.test(name)))];
      await Promise.allSettled(
        suggestedRecipeNames
          .filter(name => !existingRecipeNames.has(name.toLowerCase()))
          .map(name => createRecipe.mutateAsync({
            data: { name, propertyId: String(home.id), sourceUrl: null, notes: null, ingredients: [], instructions: [], sourceType: "ai" },
          })),
      );
    } finally {
      await Promise.all([invalidateMeals(), invalidateRecipes()]);
    }
  };

  const isCurrentWeek = weekOffset === 0;
  const isPastWeek = weekOffset < 0;
  const detailMeal = meals?.find(m => m.id === detailId) ?? null;
  const detailDayLabel = detailMeal ? `${DAYS[apiDayToIndex(detailMeal.dayOfWeek)]}, ${format(addDays(monday, apiDayToIndex(detailMeal.dayOfWeek)), "MMM d")}` : "";
  const pickerMeal = picker?.replaceId ? meals?.find(m => m.id === picker.replaceId) : undefined;
  const cookingRecipe = cookingRecipeId ? recipes?.find(r => r.id === cookingRecipeId) : undefined;

  return (
    <div className="animate-in fade-in duration-300">
      {/* Header */}
      <div className="mb-6 flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="font-serif text-4xl md:text-5xl font-bold text-foreground tracking-tight">Kitchen</h1>
          <p className="text-muted-foreground mt-1 font-medium">
            {isCurrentWeek ? "This week" : isPastWeek ? "Past week" : "Next week"} · {format(monday, "MMM d")}–{format(addDays(monday, 6), "MMM d, yyyy")}
          </p>
        </div>

        {houseProperty && activeTab === "meals" && (
          <div className="flex flex-wrap items-center gap-2">
            <div className="flex shrink-0 items-center bg-card border border-border rounded-xl overflow-hidden shadow-sm">
              <button onClick={() => setWeekOffset(w => w - 1)} aria-label="Previous week" className="px-3 py-2.5 hover:bg-muted transition-colors text-muted-foreground hover:text-foreground">
                <ChevronLeft className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={() => setWeekOffset(0)}
                className="min-w-[7.75rem] px-3 py-2.5 text-center text-sm font-bold text-foreground"
                aria-label={`Viewing ${format(monday, "MMMM d")} through ${format(addDays(monday, 6), "MMMM d, yyyy")}. Go to this week`}
              >
                {format(monday, "MMM d")}–{format(addDays(monday, 6), "MMM d")}
              </button>
              <button onClick={() => setWeekOffset(w => w + 1)} aria-label="Next week" className="px-3 py-2.5 hover:bg-muted transition-colors text-muted-foreground hover:text-foreground">
                <ChevronRight className="w-4 h-4" />
              </button>
            </div>
            <button
              onClick={() => setPlanWeekOpen(true)}
              className="flex shrink-0 items-center gap-2 px-4 py-2.5 rounded-xl bg-primary text-primary-foreground font-bold text-sm hover:bg-primary/90 transition-colors shadow-md shadow-primary/20"
              data-testid="button-open-plan-week"
            >
              <Sparkles className="w-4 h-4" /> Plan My Week
            </button>
            <button
              type="button"
              onClick={() => setPantryOpen(true)}
              className="flex shrink-0 items-center gap-2 px-4 py-2.5 rounded-xl border border-primary/30 bg-card text-primary font-bold text-sm hover:bg-primary/5 transition-colors"
              data-testid="button-open-pantry"
            >
              <Camera className="w-4 h-4" /> What can we make?
            </button>
            <button
              type="button"
              onClick={() => { setDeleteWeekError(""); setDeleteWeekOpen(true); }}
              disabled={!meals?.length || isDeletingWeek}
              className="flex shrink-0 items-center gap-2 px-3 py-2.5 rounded-xl border border-destructive/30 bg-card text-destructive font-bold text-sm hover:bg-destructive/5 transition-colors disabled:cursor-not-allowed disabled:opacity-40"
              data-testid="button-delete-week"
            >
              <Trash2 className="w-4 h-4" /> Clear week
            </button>
            <button
              type="button"
              onClick={() => setPastWeeksOpen(true)}
              disabled={!houseProperty}
              className="flex shrink-0 items-center gap-2 px-3 py-2.5 rounded-xl border border-border bg-card text-muted-foreground font-bold text-sm hover:bg-muted transition-colors disabled:opacity-40"
              data-testid="button-past-weeks"
            >
              <History className="w-4 h-4" /> Past weeks
            </button>
          </div>
        )}
      </div>

      <AlertDialog open={deleteWeekOpen} onOpenChange={open => { if (!isDeletingWeek) setDeleteWeekOpen(open); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Clear this week's meal plan?</AlertDialogTitle>
            <AlertDialogDescription>
              This removes all {meals?.length ?? 0} planned meals for {format(monday, "MMM d")}–{format(addDays(monday, 6), "MMM d")}. A copy is kept in Past weeks, so you can repeat it later. To remove just one meal, open it and choose Remove.
            </AlertDialogDescription>
          </AlertDialogHeader>
          {deleteWeekError && <p role="alert" className="text-sm text-destructive">{deleteWeekError}</p>}
          <AlertDialogFooter>
            <AlertDialogCancel disabled={isDeletingWeek}>Keep Week</AlertDialogCancel>
            <AlertDialogAction
              onClick={event => { event.preventDefault(); void handleDeleteWeek(); }}
              disabled={isDeletingWeek}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
            >
              {isDeletingWeek ? <><Loader2 className="mr-2 h-4 w-4 animate-spin" />Clearing…</> : "Clear Week"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <KitchenHistoryDialog
        open={pastWeeksOpen}
        onOpenChange={setPastWeeksOpen}
        kind="meals"
        propertyId={propertyIdStr}
        currentWeekStart={format(baseMonday, "yyyy-MM-dd")}
        targetWeekStart={weekStart}
        targetWeekLabel={`the week of ${format(monday, "MMM d")}`}
        onUsed={() => void invalidateMeals()}
      />

      {/* Tabs */}
      <div className="grid w-full max-w-2xl grid-cols-4 gap-1 rounded-xl bg-muted/50 p-1 mb-6" role="tablist" aria-label="Meal and shopping views">
        {[
          { key: "meals", label: "Meal Plan" },
          { key: "shopping", label: "Shopping List", short: "Shopping" },
          { key: "inventory", label: "Inventory" },
          { key: "recipes", label: "Cookbook" },
        ].map(tab => (
          <button
            key={tab.key}
            onClick={() => setActiveTab(tab.key as Tab)}
            role="tab"
            aria-selected={activeTab === tab.key}
            className={`flex min-w-0 items-center justify-center gap-1 px-1.5 py-2 rounded-lg font-bold text-xs sm:text-sm transition-all ${activeTab === tab.key ? "bg-card shadow-sm text-foreground" : "text-muted-foreground hover:text-foreground"}`}
          >
            <span className="min-w-0 truncate">
              {"short" in tab ? <><span className="sm:hidden">{tab.short}</span><span className="hidden sm:inline">{tab.label}</span></> : tab.label}
            </span>
            {tab.key === "shopping" && waitingAsks > 0 && (
              <span className="shrink-0 rounded-md bg-primary px-1 text-[10px] leading-4 tabular-nums text-primary-foreground sm:px-1.5 sm:text-[11px]" aria-label={`${waitingAsks} asks from the kids waiting`}>{waitingAsks}</span>
            )}
          </button>
        ))}
      </div>

      {!houseProperty && (
        <div className="flex flex-col items-center gap-2 py-8 text-center text-muted-foreground">
          <BookOpen className="h-8 w-8 opacity-20" />
          <p className="text-sm font-medium">Please set up a home first to manage meals and shopping.</p>
        </div>
      )}

      {houseProperty && activeTab === "meals" && (
        <WeekPlanner
          monday={monday}
          meals={meals}
          loading={isLoading}
          onAdd={(dayIndex, slot) => setPicker({ dayIndex, slot })}
          onOpenMeal={meal => setDetailId(meal.id)}
          onOpenDay={setDayView}
        />
      )}

      {houseProperty && activeTab === "shopping" && (
        <div className="max-w-2xl">
          <div className="flex items-center gap-3 mb-6">
            <div className="w-10 h-10 rounded-xl bg-primary/10 flex items-center justify-center">
              <ShoppingCart className="w-5 h-5 text-primary" />
            </div>
            <div>
              <h2 className="font-serif font-bold text-xl">Shopping List</h2>
              <p className="text-sm text-muted-foreground">Check off as you shop</p>
            </div>
          </div>
          <GrocerySection
            propertyId={houseProperty.id}
            inventory={inventory ?? []}
            meals={(meals ?? []).map(m => ({ dayName: DAYS[apiDayToIndex(m.dayOfWeek)] ?? "Day", mealType: m.mealType, meal: m.meal }))}
            recipes={(recipes ?? []).filter(recipe => recipe.ingredients.length > 0).map(recipe => ({ name: recipe.name, ingredients: recipe.ingredients }))}
          />
          {/* Your stores and their aisle order: they live here, not in Settings. */}
          <div className="mt-10"><TabSection id="stores" /></div>
          <Link href="/kitchen-setup" data-testid="link-kitchen-setup"
            className="mt-3 inline-flex min-h-11 items-center gap-1.5 rounded-xl text-sm font-semibold text-primary hover:underline">
            <Sparkles className="h-4 w-4" aria-hidden /> Meal &amp; shopping setup: what you buy where, and how you plan
          </Link>
        </div>
      )}

      {houseProperty && activeTab === "inventory" && <InventorySection propertyId={propertyIdStr} />}

      {houseProperty && activeTab === "recipes" && (
        <Cookbook
          propertyId={propertyIdStr}
          inventory={inventory ?? []}
          thisWeeksMealNames={(meals ?? []).map(m => m.meal)}
          focusRecipeName={openRecipeName}
          onClearFocus={() => setOpenRecipeName(null)}
          onAddToPlan={(name, slot) => setAddToPlan({ name, slot })}
        />
      )}

      {/* Pop-ups */}
      <DayDialog
        dayIndex={dayView}
        monday={monday}
        meals={meals}
        onClose={() => setDayView(null)}
        onChangeDay={setDayView}
        onAdd={(dayIndex, slot) => setPicker({ dayIndex, slot })}
        onOpenMeal={meal => setDetailId(meal.id)}
        onOpenDay={setDayView}
      />

      {picker && (
        <MealPickerDialog
          open
          onOpenChange={open => { if (!open) setPicker(null); }}
          slot={picker.slot}
          dayLabel={`${DAYS[picker.dayIndex]}, ${format(addDays(monday, picker.dayIndex), "MMM d")}`}
          currentMeal={pickerMeal?.meal}
          options={mealOptions}
          onPick={name => setSlot(picker.dayIndex, picker.slot, name, picker.replaceId)}
          onPhotoMeal={(name, recipe, save) => handlePhotoMeal(picker.dayIndex, picker.slot, picker.replaceId, name, recipe, save)}
          onImportUrl={(recipe, url) => handleImportUrlRecipe(picker.dayIndex, picker.slot, picker.replaceId, recipe, url)}
        />
      )}

      <MealDetailDialog
        open={!!detailMeal}
        onOpenChange={open => { if (!open) setDetailId(null); }}
        meal={detailMeal}
        dayLabel={detailDayLabel}
        recipe={detailMeal ? findRecipe(recipes, detailMeal.meal) : undefined}
        members={members}
        activeMemberId={activeMember ? activeMember.id : null}
        inventory={inventory ?? []}
        onChangeMeal={() => {
          if (!detailMeal) return;
          const slot = isMealSlot(detailMeal.mealType) ? detailMeal.mealType : "dinner";
          setDetailId(null);
          setPicker({ dayIndex: apiDayToIndex(detailMeal.dayOfWeek), slot, replaceId: detailMeal.id });
        }}
        onMove={(dayIndex, slot, swap) => (detailMeal ? handleMove(detailMeal, dayIndex, slot, swap) : Promise.resolve({ ok: true } as MoveResult))}
        onDelete={async () => {
          if (!detailMeal) return;
          await deleteMeal.mutateAsync({ id: detailMeal.id });
          await invalidateMeals();
        }}
        onSaveNotes={async notes => {
          if (!detailMeal) return;
          await updateMeal.mutateAsync({ id: detailMeal.id, data: { notes } });
          await invalidateMeals();
        }}
        onSaveToCookbook={async () => { if (detailMeal) await saveMealToCookbook(detailMeal.meal); }}
        onOpenRecipe={() => {
          if (!detailMeal) return;
          setOpenRecipeName(detailMeal.meal);
          setDetailId(null);
          setActiveTab("recipes");
        }}
        onCook={() => {
          const recipe = detailMeal ? findRecipe(recipes, detailMeal.meal) : undefined;
          if (!recipe) return;
          setDetailId(null);
          setCookingRecipeId(recipe.id);
        }}
      />

      <AddToPlanDialog
        mealName={addToPlan?.name ?? null}
        defaultSlot={addToPlan?.slot}
        monday={monday}
        meals={meals}
        onClose={() => setAddToPlan(null)}
        onAdd={async (dayIndex, slot) => {
          if (!addToPlan) return;
          await setSlot(dayIndex, slot, addToPlan.name);
          setActiveTab("meals");
        }}
      />

      {houseProperty && (
        <PantryMealsDialog
          open={pantryOpen}
          onOpenChange={setPantryOpen}
          propertyId={propertyIdStr}
          onPlan={(name, slot) => setAddToPlan({ name, slot })}
        />
      )}

      {cookingRecipe && <GuidedCooking recipe={cookingRecipe} onClose={() => setCookingRecipeId(null)} />}

      <PlanWeekDialog open={planWeekOpen} onOpenChange={setPlanWeekOpen} onChat={handleChat} onPlan={handleAISuggestWeek} />
    </div>
  );
}
