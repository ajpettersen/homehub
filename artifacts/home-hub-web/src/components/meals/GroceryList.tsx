import React, { useState, useRef } from "react";
import { PageSkeleton, RowBones } from "@/components/brand/PageSkeleton";
import {
  useGetGroceryLists, getGetGroceryListsQueryKey,
  useCreateGroceryList,
  useGetGroceryItems, getGetGroceryItemsQueryKey,
  useSearchGroceryCatalog, getSearchGroceryCatalogQueryKey,
  useUpdateGroceryItem, useAddGroceryItem, useDeleteGroceryItem,
  useGetStores, getGetStoresQueryKey,
  type HouseholdStore,
  type GroceryCategoryKey,
} from "@workspace/api-client-react";
import { useQueryClient } from "@tanstack/react-query";
import { Check, CheckCircle2, Eraser, History, Loader2, Plus, ShoppingBag, Sparkles, Store, Trash2 } from "lucide-react";
import { useUndo } from "./useUndo";
import { KitchenHistoryDialog } from "./history/KitchenHistoryDialog";
import { clearGroceryList } from "./history/kitchenHistoryApi";
import type { KitchenInventoryItem } from "@/hooks/useKitchenInventory";
import { getMatchedInventoryNames } from "@/lib/inventory-utils";
import { GroceryRequests } from "@/components/kitchen/GroceryRequests";
import { ANY_STORE, StoreTabs, type StoreTab, type StoreTabInfo } from "@/components/grocery/StoreTabs";
import { GroceryEstimateCard } from "@/components/grocery/GroceryEstimateCard";
import { scrollToTabSection } from "@/components/settings/TabSection";
import { useSearch } from "wouter";
import { mainShoppingList, openCount, otherListsWithItems, shoppingListLabel } from "@/lib/shoppingLists";

// The Kitchen page's Shopping List tab (moved out of pages/Kitchen.tsx unchanged).

const ALL_CATEGORIES: Record<string, { label: string }> = {
  produce:   { label: "Produce" },
  deli:      { label: "Deli & Lunch Meat" },
  meat:      { label: "Meat & Seafood" },
  dairy:     { label: "Dairy & Eggs" },
  bread:     { label: "Bread & Bakery" },
  grains:    { label: "Grains & Pasta" },
  canned:    { label: "Canned & Pantry" },
  snacks:    { label: "Snacks" },
  frozen:    { label: "Frozen" },
  beverages: { label: "Beverages" },
  household: { label: "Household" },
  other:     { label: "Other" },
};

// Aisle order for a family with no stores yet: the list still works, in
// this order, until a store (with its own aisle order) is added.
const DEFAULT_DEPARTMENTS = Object.entries(ALL_CATEGORIES).map(([categoryKey, { label }]) => ({
  categoryKey,
  displayName: label,
}));

const GROCERY_CATEGORIES = Object.entries(ALL_CATEGORIES).map(([key, { label }]) => ({
  key,
  label,
}));
const LEGACY_MAP: Record<string, string> = {
  protein: "meat",
  bakery:  "bread",
  pantry:  "canned",
};

export function resolveCategory(raw: string | null | undefined): string {
  const k = raw ?? "other";
  return LEGACY_MAP[k] ?? (ALL_CATEGORIES[k] ? k : "other");
}

export type MealForShopping = { dayName: string; mealType: string; meal: string };
export type RecipeForShopping = {
  name: string;
  ingredients: Array<{ name: string; quantity?: string | null }>;
};
export function GrocerySection({ propertyId, meals, recipes, inventory }: { propertyId: string; meals: MealForShopping[]; recipes: RecipeForShopping[]; inventory: KitchenInventoryItem[] }) {
  const queryClient = useQueryClient();

  const { data: lists } = useGetGroceryLists({ query: { queryKey: getGetGroceryListsQueryKey() } });
  const createList = useCreateGroceryList();
  const hasAttemptedCreate = useRef(false);

  const propertyLists = lists?.filter(list => String(list.propertyId) === String(propertyId)) ?? [];
  // An Activity link names the list its items went to (`?list=`); otherwise
  // the main home's list. Every list stays one tap away below.
  const wantedFromLink = new URLSearchParams(useSearch()).get("list");
  const [picked, setPicked] = useState<string | null>(null);
  const mainList = mainShoppingList(lists, propertyId, picked ?? wantedFromLink);

  // Auto-create a "Weekly Shopping" list if none exist
  React.useEffect(() => {
    if (lists && propertyLists.length === 0 && propertyId && !createList.isPending && !hasAttemptedCreate.current) {
      hasAttemptedCreate.current = true;
      createList.mutate(
        { data: { name: "Weekly Shopping", propertyId } },
        { onSuccess: () => queryClient.invalidateQueries({ queryKey: getGetGroceryListsQueryKey() }) }
      );
    }
  }, [lists, propertyId]);

  if (!mainList) {
    if (createList.isError) {
      return (
        <div className="flex flex-col items-center gap-2 py-8 text-center text-muted-foreground">
          <p className="text-sm font-medium text-destructive">Failed to setup shopping list.</p>
          <button onClick={() => { hasAttemptedCreate.current = false; createList.reset(); }} className="px-3 py-1.5 text-xs font-bold bg-primary/10 text-primary rounded-lg">Retry</button>
        </div>
      );
    }
    return (
      <div className="flex items-center gap-2 text-muted-foreground py-8 justify-center">
        <Loader2 className="w-5 h-5 animate-spin" /> Setting up shopping list…
      </div>
    );
  }

  const allLists = lists ?? [];
  const elsewhere = otherListsWithItems(allLists, mainList.id);
  return (
    <>
      <GroceryRequests listId={String(mainList.id)} listName={mainList.name} />
      {allLists.length > 1 && (
        <div className="mb-4" role="group" aria-label="Shopping lists">
          <div className="flex flex-wrap gap-1.5">
            {allLists.map(list => {
              const selected = list.id === mainList.id;
              const open = openCount(list);
              return (
                <button
                  key={list.id}
                  type="button"
                  aria-pressed={selected}
                  onClick={() => setPicked(list.id)}
                  data-testid={`shopping-list-${list.id}`}
                  className={`inline-flex min-h-11 max-w-full items-center gap-1.5 rounded-full border px-3.5 text-sm font-semibold transition-colors ${selected ? "border-primary bg-primary text-primary-foreground" : "border-border bg-card text-foreground hover:bg-muted"}`}
                >
                  <span className="truncate">{shoppingListLabel(list, allLists)}</span>
                  <span className={`rounded-md px-1.5 text-xs tabular-nums ${selected ? "bg-primary-foreground/20" : "bg-muted text-muted-foreground"}`} aria-label={`${open} to buy`}>{open}</span>
                </button>
              );
            })}
          </div>
          {openCount(mainList) === 0 && elsewhere.length > 0 && (
            <p className="mt-2 text-sm text-muted-foreground" role="status">
              Nothing to buy on {mainList.name}.{" "}
              <button type="button" onClick={() => setPicked(elsewhere[0].id)} className="min-h-9 font-semibold text-primary hover:underline">
                {openCount(elsewhere[0])} {openCount(elsewhere[0]) === 1 ? "item is" : "items are"} on {shoppingListLabel(elsewhere[0], allLists)}
              </button>
            </p>
          )}
        </div>
      )}
      <GroceryListDetail key={mainList.id} list={mainList} meals={meals} recipes={recipes} inventory={inventory} />
    </>
  );
}

/** Small "which store" tag on a grocery item; tap to move it to another store (remembered for next time). */
function GroceryItemStoreButton({ item, stores, onChange }: { item: any; stores: HouseholdStore[]; onChange: (storeId: string | null) => void }) {
  const [open, setOpen] = useState(false);
  const current = stores.find(s => s.id === item.storeId) ?? null;
  const options: Array<{ id: string | null; name: string }> = [...stores.map(s => ({ id: s.id as string | null, name: s.name })), { id: null, name: ANY_STORE }];

  return (
    <div className="relative shrink-0" onClick={e => e.stopPropagation()}>
      <button
        type="button"
        onClick={() => setOpen(v => !v)}
        aria-label={`${item.name}: ${current?.name ?? ANY_STORE}. Move to another store`}
        className="flex min-h-8 max-w-28 items-center gap-1 rounded-full border border-border/60 bg-muted/40 px-2.5 py-1 text-[10px] font-bold text-muted-foreground hover:border-primary/40 hover:text-primary transition-colors"
      >
        <Store className="w-3 h-3 shrink-0" />
        <span className="truncate">{current?.name ?? ANY_STORE}</span>
      </button>
      {open && (
        <>
          <div className="fixed inset-0 z-30" onClick={() => setOpen(false)} />
          <div className="absolute right-0 top-full mt-1 z-40 bg-card border border-border rounded-2xl shadow-lg p-1.5 min-w-[200px]">
            <p className="px-3 pb-1 pt-1.5 text-[10px] font-bold uppercase tracking-wide text-muted-foreground">Buy at</p>
            {options.map(option => {
              const selected = (current?.id ?? null) === option.id;
              return (
                <button
                  key={option.id ?? "any"}
                  onClick={() => { if (!selected) onChange(option.id); setOpen(false); }}
                  className={`flex min-h-11 w-full items-center gap-2 rounded-lg px-3 text-left text-sm transition-colors ${selected ? "bg-primary/10 text-primary font-bold" : "hover:bg-muted font-medium"}`}
                >
                  {selected && <Check className="w-3.5 h-3.5 shrink-0" />}
                  <span className={selected ? "" : "ml-[1.375rem]"}>{option.name}</span>
                </button>
              );
            })}
          </div>
        </>
      )}
    </div>
  );
}

function GroceryListDetail({ list, meals, recipes, inventory }: { list: any; meals: MealForShopping[]; recipes: RecipeForShopping[]; inventory: KitchenInventoryItem[] }) {
  const queryClient = useQueryClient();
  const { data: storeList, isLoading: storesLoading } = useGetStores({ query: { queryKey: getGetStoresQueryKey() } });

  const activeStoreId = list.storeId ?? storeList?.find(s => s.isDefault)?.id ?? storeList?.[0]?.id;
  const store = storeList?.find(s => s.id === activeStoreId) ?? storeList?.[0];

  const { data: allItems } = useGetGroceryItems(list.id, { query: { queryKey: getGetGroceryItemsQueryKey(list.id) } });
  // Items cleared a moment ago stay hidden while the Undo bar shows.
  const [hiddenIds, setHiddenIds] = useState<Set<string>>(() => new Set());
  const items = allItems?.filter(item => !hiddenIds.has(String(item.id)));
  const [historyOpen, setHistoryOpen] = useState(false);
  const undo = useUndo(setItemActionErrorLater);
  const addItem = useAddGroceryItem();
  const updateItem = useUpdateGroceryItem();
  const deleteItem = useDeleteGroceryItem();

  const [newItem, setNewItem] = useState("");
  const [newCategory, setNewCategory] = useState("produce");
  const [newQty, setNewQty] = useState("");
  const [addingOpen, setAddingOpen] = useState(false);
  const [catalogCategory, setCatalogCategory] = useState<GroceryCategoryKey | "">("");
  const [itemActionError, setItemActionError] = useState("");
  function setItemActionErrorLater(message: string) { setItemActionError(message); }
  const [addItemMessage, setAddItemMessage] = useState("");
  const [addItemError, setAddItemError] = useState("");
  // Which store's part of the list is showing, and where a new item goes:
  // "auto" lets the server use the store this family usually buys it at.
  const [tab, setTabState] = useState<StoreTab>("all");
  const [buyAt, setBuyAt] = useState<"auto" | "any" | string>("auto");
  const setTab = (next: StoreTab) => { setTabState(next); setBuyAt(next === "all" ? "auto" : next); };
  const [aiShoppingLoading, setAiShoppingLoading] = useState(false);
  const [aiShoppingError, setAiShoppingError] = useState<string | null>(null);
  const [generatedInventoryMatches, setGeneratedInventoryMatches] = useState<Array<{ name: string; quantity?: string | null }>>([]);
  const inputRef = useRef<HTMLInputElement>(null);
  const deferredCatalogQuery = React.useDeferredValue(newItem.trim());
  const catalogParams = {
    query: deferredCatalogQuery || undefined,
    category: catalogCategory || undefined,
    limit: 60,
  };
  const { data: catalogItems, isFetching: catalogLoading } = useSearchGroceryCatalog(
    catalogParams,
    {
      query: {
        queryKey: getSearchGroceryCatalogQueryKey(catalogParams),
        enabled: addingOpen,
        staleTime: 5 * 60_000,
      },
    },
  );
  const mealPlanSignature = meals.map(meal => `${meal.dayName}:${meal.mealType}:${meal.meal}`).join("|");
  const inventorySignature = inventory.map(item => `${item.id}:${item.name}:${item.quantity ?? ""}`).join("|");
  React.useEffect(() => {
    setGeneratedInventoryMatches([]);
  }, [mealPlanSignature, inventorySignature]);

  const handleBuildFromMeals = async () => {
    if (meals.length === 0) return;
    setAiShoppingLoading(true);
    setAiShoppingError(null);
    try {
      const plannedMealNames = new Set(meals.map(meal => meal.meal.trim().toLowerCase()));
      const plannedRecipes = recipes.filter(recipe => plannedMealNames.has(recipe.name.trim().toLowerCase()));
      const res = await fetch(`/api/ai/shopping-list`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ meals, recipes: plannedRecipes }),
      });
      const data = await res.json().catch(() => null) as {
        items?: Array<{ name: string; quantity: string | null; category: string }>;
        error?: string;
      } | null;
      if (!res.ok) throw new Error(data?.error || "The shopping list could not be generated.");
      if (!Array.isArray(data?.items)) return;

      const inventoryMatches = new Map<string, { name: string; quantity?: string | null }>();
      const seenNames = new Set(
        (items ?? []).filter(i => !i.checked).map(i => i.name.toLowerCase().trim())
      );

      const failedItems: string[] = [];
      for (const item of data.items) {
        const matchedNames = getMatchedInventoryNames([{ name: item.name }], inventory);
        if (matchedNames.length > 0) {
          for (const matchedName of matchedNames) {
            const inventoryItem = inventory.find(candidate => candidate.name.trim().toLowerCase() === matchedName.trim().toLowerCase());
            inventoryMatches.set(matchedName.trim().toLowerCase(), {
              name: matchedName,
              quantity: inventoryItem?.quantity,
            });
          }
          continue;
        }
        const key = item.name.toLowerCase().trim();
        if (seenNames.has(key)) continue;
        seenNames.add(key);
        const added = await new Promise<boolean>((resolve) => {
          addItem.mutate(
            { id: list.id, data: { name: item.name, quantity: item.quantity ?? null, category: item.category } },
            { onSuccess: () => resolve(true), onError: () => resolve(false) }
          );
        });
        if (!added) failedItems.push(item.name);
      }
      setGeneratedInventoryMatches([...inventoryMatches.values()]);

      queryClient.invalidateQueries({ queryKey: getGetGroceryItemsQueryKey(list.id) });
      queryClient.invalidateQueries({ queryKey: getGetGroceryListsQueryKey() });

      if (failedItems.length > 0) {
        setAiShoppingError(
          `Added the rest, but ${failedItems.length} item${failedItems.length === 1 ? "" : "s"} didn't save: ${failedItems.join(", ")}. You can add ${failedItems.length === 1 ? "it" : "them"} manually.`,
        );
      }
    } catch (err) {
      console.error("Build from meals error:", err);
      setAiShoppingError(err instanceof Error ? err.message : "Failed to build list — please try again.");
    } finally {
      setAiShoppingLoading(false);
    }
  };

  const invalidate = () => {
    queryClient.invalidateQueries({ queryKey: getGetGroceryItemsQueryKey(list.id) });
    queryClient.invalidateQueries({ queryKey: getGetGroceryListsQueryKey() });
  };

  const getMutationError = (error: unknown) => {
    const apiError = error as { data?: { error?: string }; message?: string };
    return apiError.data?.error || apiError.message || "That item could not be added. Please try again.";
  };

  const addNamedItem = async (name: string, category: GroceryCategoryKey | string) => {
    const normalized = name.trim().toLowerCase();
    if (!normalized) return;
    const existing = (items ?? []).find(item => item.name.trim().toLowerCase() === normalized);
    setAddItemError("");
    setAddItemMessage("");
    try {
      const saved = await addItem.mutateAsync({
        id: list.id,
        data: { name: name.trim(), quantity: newQty.trim() || null, category, ...(buyAt === "auto" ? {} : { storeId: buyAt === "any" ? null : buyAt }) },
      });
      setNewItem("");
      setNewQty("");
      const placedAt = (storeList ?? []).find(s => s.id === saved?.storeId)?.name;
      const where = (storeList ?? []).length > 1 ? ` under ${placedAt ?? ANY_STORE}` : "";
      setAddItemMessage(
        existing?.checked
          ? `${name.trim()} moved back to your active list.`
          : existing
            ? `${name.trim()} is already on your list.`
            : `${name.trim()} added${where}.`,
      );
      await invalidate();
    } catch (error) {
      setAddItemError(getMutationError(error));
    }
  };

  const handleAdd = (e: React.FormEvent) => {
    e.preventDefault();
    void addNamedItem(newItem, newCategory);
  };

  const handleCheck = (item: any) => {
    setItemActionError("");
    updateItem.mutate(
      { id: item.id, data: { checked: !item.checked } },
      { onSuccess: invalidate, onError: () => setItemActionError(`Couldn't update ${item.name}. Please try again.`) },
    );
  };

  const handleDelete = (id: string) => {
    const item = (items ?? []).find(i => i.id === id);
    setItemActionError("");
    deleteItem.mutate(
      { id },
      { onSuccess: invalidate, onError: () => setItemActionError(`Couldn't remove ${item?.name ?? "that item"}. Please try again.`) },
    );
  };

  const handleSetItemStore = (item: any, storeId: string | null) => {
    setItemActionError("");
    updateItem.mutate(
      { id: item.id, data: { storeId } },
      { onSuccess: invalidate, onError: () => setItemActionError(`Couldn't change the store for ${item.name}. Please try again.`) },
    );
  };

  // One tap clears the list (or just the cart after shopping). The server
  // keeps a copy in history; the clear itself waits behind Undo.
  const clearItems = (which: "all" | "checked", only?: Array<{ id: string }>) => {
    const targets = only ?? (items ?? []).filter(item => which === "all" || item.checked);
    if (targets.length === 0) return;
    setItemActionError("");
    const ids = targets.map(item => String(item.id));
    const setHidden = (on: boolean) => setHiddenIds(prev => {
      const next = new Set(prev);
      for (const id of ids) on ? next.add(id) : next.delete(id);
      return next;
    });
    setHidden(true);
    const label = which === "all" ? `Cleared ${targets.length} item${targets.length === 1 ? "" : "s"}` : `Cleared ${targets.length} from the cart`;
    undo.offer(label, async () => {
      await clearGroceryList(String(list.id), { itemIds: ids, only: which === "checked" ? "checked" : undefined });
      await queryClient.invalidateQueries({ queryKey: getGetGroceryItemsQueryKey(list.id) });
      setHidden(false);
    }, () => setHidden(false));
  };


  if (storesLoading) {
    return (
      <PageSkeleton label="Loading stores…"><RowBones rows={4} /></PageSkeleton>
    );
  }

  // A new family has no stores (onboarding never asks), and the list must
  // still work: one list in the default aisle order, no store tabs or tags.
  const stores = storeList ?? [];
  const noStores = stores.length === 0;

  // One list, many stores. An item belongs to its own store; one with no
  // store (or a store that's gone) is "Any store". A store's tab shows that
  // store's items in its walking order, then the Any-store ones.
  const placeOf = (item: { storeId?: string | null }): string => stores.some(s => s.id === item.storeId) ? item.storeId as string : "any";
  const onTab = (item: { storeId?: string | null }) => tab === "all" || placeOf(item) === tab || placeOf(item) === "any";
  const allUnchecked = items?.filter(i => !i.checked) ?? [];
  const unchecked = allUnchecked.filter(onTab);
  const checked   = (items?.filter(i => i.checked) ?? []).filter(onTab);

  const departmentsOf = (s: typeof store) => (s?.departments?.length ? s.departments : DEFAULT_DEPARTMENTS);
  const storeDepartments = departmentsOf(store);
  const tabStore = stores.find(s => s.id === tab) ?? store;

  const sortedStores = [...stores].sort((a, b) => {
    if (a.id === store?.id) return -1;
    if (b.id === store?.id) return 1;
    return a.name.localeCompare(b.name);
  });
  const countAt = (place: string) => allUnchecked.filter(item => placeOf(item) === place).length;
  const anyCount = countAt("any");
  const tabs: StoreTabInfo[] = [
    { id: "all", label: "All", count: allUnchecked.length },
    ...sortedStores.map(s => ({ id: s.id, label: s.name, count: countAt(s.id) })),
    ...(anyCount > 0 || tab === "any" ? [{ id: "any", label: ANY_STORE, count: anyCount }] : []),
  ];

  const storeSections = [...sortedStores.map(s => s.id), "any"].map(place => {
    const groupStore = stores.find(s => s.id === place);
    const groupItems = unchecked.filter(item => placeOf(item) === place);
    // Any-store items follow the walking order of the store being shopped.
    const groupDepartments = departmentsOf(groupStore ?? tabStore);
    const orderedKeys = groupDepartments.map(d => d.categoryKey);

    const bySection = groupDepartments
      .map(dept => ({
        key: dept.categoryKey,
        label: dept.displayName,
        items: groupItems.filter(i => resolveCategory(i.category) === dept.categoryKey),
      }))
      .filter(g => g.items.length > 0);

    const mappedKeys = new Set<string>(orderedKeys);
    const unmappedItems = groupItems.filter(i => !mappedKeys.has(resolveCategory(i.category)));
    if (unmappedItems.length > 0) {
      bySection.push({ key: "other", label: "Other", items: unmappedItems });
    }

    return { storeId: place, storeName: groupStore?.name ?? ANY_STORE, bySection };
  }).filter(section => section.bySection.length > 0);
  const multiStore = storeSections.length > 1;
  const estimateSignature = (items ?? []).map(item => `${item.id}:${item.checked ? 1 : 0}:${item.quantity ?? ""}:${item.storeId ?? ""}`).join("|");

  const categoryOptions = storeDepartments.map(dept => {
    return {
      key: dept.categoryKey,
      label: dept.displayName,
    };
  });

  const plannedMealNames = new Set(meals.map(meal => meal.meal.trim().toLowerCase()));
  const availableForMeals = new Map<string, { name: string; quantity?: string | null; meals: Set<string> }>();
  for (const recipe of recipes) {
    if (!plannedMealNames.has(recipe.name.trim().toLowerCase())) continue;
    for (const matchedName of getMatchedInventoryNames(recipe.ingredients, inventory)) {
      const key = matchedName.trim().toLowerCase();
      const existing = availableForMeals.get(key);
      if (existing) {
        existing.meals.add(recipe.name);
      } else {
        const inventoryItem = inventory.find(item => item.name.trim().toLowerCase() === key);
        availableForMeals.set(key, {
          name: matchedName,
          quantity: inventoryItem?.quantity,
          meals: new Set([recipe.name]),
        });
      }
    }
  }
  for (const matchedItem of generatedInventoryMatches) {
    const key = matchedItem.name.trim().toLowerCase();
    if (!availableForMeals.has(key)) {
      availableForMeals.set(key, {
        name: matchedItem.name,
        quantity: matchedItem.quantity,
        meals: new Set(),
      });
    }
  }
  const availableMealIngredients = [...availableForMeals.values()].sort((a, b) => a.name.localeCompare(b.name));

  return (
    <div className="space-y-4">
      {/* Build from meal plan */}
      <div className="flex flex-col gap-1.5">
        <button
          onClick={handleBuildFromMeals}
          disabled={aiShoppingLoading || meals.length === 0}
          title={meals.length === 0 ? "Add meals to your plan first" : "Generate a shopping list from this week's meals"}
          className="w-full flex items-center justify-center gap-2 px-4 py-3 rounded-2xl bg-primary text-primary-foreground font-bold text-sm hover:bg-primary/90 transition-colors shadow-md shadow-primary/20 disabled:opacity-50 disabled:cursor-not-allowed"
        >
          {aiShoppingLoading ? <Loader2 className="w-4 h-4 animate-spin" /> : <Sparkles className="w-4 h-4" />}
          {aiShoppingLoading ? "Building list from meals…" : "Build list from meal plan"}
        </button>
        {aiShoppingError && (
          <p className="text-xs text-destructive text-center">{aiShoppingError}</p>
        )}
        {meals.length === 0 && (
          <p className="text-xs text-muted-foreground text-center">Switch to Meal Plan tab and add meals first.</p>
        )}
      </div>

      {/* Store tabs: one list, narrowed to a store */}
      {stores.length > 1 && <StoreTabs tabs={tabs} value={tab} onChange={setTab} />}
      <div className="flex items-center justify-end gap-1.5">
        <button
          type="button"
          onClick={() => setHistoryOpen(true)}
          className="flex min-h-11 items-center gap-1.5 rounded-xl border border-border/60 px-3 text-xs font-bold text-muted-foreground hover:bg-muted"
          data-testid="button-grocery-history"
        >
          <History className="h-3.5 w-3.5" />
          History
        </button>
        <button
          type="button"
          disabled={(items ?? []).length === 0}
          onClick={() => clearItems("all")}
          className="flex min-h-11 items-center gap-1.5 rounded-xl border border-destructive/25 px-3 text-xs font-bold text-destructive hover:bg-destructive/5 disabled:opacity-40"
          data-testid="button-clear-list"
        >
          <Eraser className="h-3.5 w-3.5" />
          Clear list
        </button>
      </div>

      {itemActionError && (
        <p role="alert" className="text-sm font-medium text-destructive">{itemActionError}</p>
      )}


      {/* Add form */}
      {addingOpen ? (
        <form onSubmit={handleAdd} className="bg-card p-3 rounded-2xl border-2 border-primary/20 shadow-sm space-y-3">
          <div>
            <label htmlFor="grocery-catalog-search" className="mb-1 block text-xs font-bold uppercase tracking-wide text-muted-foreground">
              Find an item
            </label>
            <div className="relative">
              <input
                id="grocery-catalog-search"
                ref={inputRef}
                autoFocus
                value={newItem}
                onChange={e => { setNewItem(e.target.value); setAddItemError(""); setAddItemMessage(""); }}
                placeholder="Search groceries and household items"
                autoComplete="off"
                className="w-full bg-background border border-border rounded-xl px-3 py-2 pr-9 text-sm focus:outline-none focus:border-primary font-medium"
              />
              {catalogLoading && <Loader2 className="absolute right-3 top-2.5 h-4 w-4 animate-spin text-muted-foreground" />}
            </div>
          </div>
          <div className="flex gap-1.5 overflow-x-auto pb-1">
            <button
              type="button"
              onClick={() => setCatalogCategory("")}
              className={`shrink-0 rounded-full border px-3 py-1.5 min-h-9 text-xs font-bold ${catalogCategory === "" ? "border-primary bg-primary text-primary-foreground" : "border-border bg-background text-muted-foreground"}`}
            >
              All
            </button>
            {categoryOptions.map(cat => (
              <button
                key={`catalog-${cat.key}`}
                type="button"
                onClick={() => setCatalogCategory(cat.key as GroceryCategoryKey)}
                className={`shrink-0 rounded-full border px-3 py-1.5 min-h-9 text-xs font-bold ${catalogCategory === cat.key ? "border-primary bg-primary text-primary-foreground" : "border-border bg-background text-muted-foreground"}`}
              >
                {cat.label}
              </button>
            ))}
          </div>
          <div className="max-h-56 space-y-1 overflow-y-auto rounded-xl border border-border bg-background p-1">
            {(catalogItems ?? []).map(item => (
              <button
                key={item.id}
                type="button"
                disabled={addItem.isPending}
                onClick={() => void addNamedItem(item.name, item.category)}
                className="flex min-h-11 w-full items-center justify-between gap-3 rounded-lg px-3 text-left text-sm font-semibold hover:bg-primary/10 disabled:opacity-50"
              >
                <span>{item.name}</span>
                <span className="shrink-0 text-[10px] font-bold uppercase tracking-wide text-muted-foreground">
                  {ALL_CATEGORIES[item.category]?.label ?? "Other"}
                </span>
              </button>
            ))}
            {!catalogLoading && (catalogItems ?? []).length === 0 && (
              <p className="px-3 py-4 text-center text-sm text-muted-foreground">
                No catalog match. You can still add it as a custom item below.
              </p>
            )}
          </div>
          <input
            value={newQty}
            onChange={e => setNewQty(e.target.value)}
            placeholder="Quantity or note (e.g. 3 lbs, optional)"
            className="w-full bg-background border border-border rounded-xl px-3 py-2 text-sm focus:outline-none focus:border-primary font-medium"
          />
          {stores.length > 1 && (
            <div>
              <p className="mb-1 text-xs font-bold uppercase tracking-wide text-muted-foreground">Buy at</p>
              <div className="flex gap-1.5 overflow-x-auto pb-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
                {[{ id: "auto", name: "Usual store" }, ...sortedStores.map(s => ({ id: s.id as string, name: s.name })), { id: "any", name: ANY_STORE }].map(option => (
                  <button
                    key={`new-item-store-${option.id}`}
                    type="button"
                    aria-pressed={buyAt === option.id}
                    onClick={() => setBuyAt(option.id)}
                    className={`shrink-0 rounded-full border px-3 py-1.5 min-h-9 text-xs font-bold ${buyAt === option.id ? "border-primary bg-primary text-primary-foreground" : "border-border bg-background text-muted-foreground"}`}
                  >
                    {option.name}
                  </button>
                ))}
              </div>
              {buyAt === "auto" && <p className="text-xs text-muted-foreground">Goes where you usually buy it, else {store?.name ?? "your main store"}.</p>}
            </div>
          )}
          <details>
            <summary className="min-h-9 cursor-pointer text-xs font-semibold text-muted-foreground">
              Custom item category: {ALL_CATEGORIES[newCategory]?.label ?? "Other"}
            </summary>
            <div className="flex flex-wrap gap-1.5 pt-1">
              {categoryOptions.map(cat => (
                <button
                  key={cat.key}
                  type="button"
                  onClick={() => setNewCategory(cat.key as GroceryCategoryKey)}
                  className={`px-2.5 py-1.5 min-h-[36px] rounded-lg text-xs font-bold border transition-colors ${newCategory === cat.key ? "bg-primary text-primary-foreground border-primary" : "bg-muted/50 border-border/50 text-muted-foreground hover:bg-muted"}`}
                >
                  {cat.label}
                </button>
              ))}
            </div>
          </details>
          {addItemError && <p role="alert" className="text-sm font-medium text-destructive">{addItemError}</p>}
          {addItemMessage && <p role="status" className="text-sm font-medium text-primary">{addItemMessage}</p>}
          <div className="flex gap-2">
            <button type="button" onClick={() => { setAddingOpen(false); setAddItemError(""); setAddItemMessage(""); }} className="min-h-[44px] flex-1 rounded-xl border-2 border-border font-bold text-sm hover:bg-muted transition-colors">
              Cancel
            </button>
            <button type="submit" disabled={addItem.isPending} className="min-h-[44px] flex-1 rounded-xl bg-primary text-primary-foreground font-bold text-sm hover:bg-primary/90 transition-colors disabled:opacity-50">
              Add custom item
            </button>
          </div>
        </form>
      ) : (
        <button
          onClick={() => setAddingOpen(true)}
          className="min-h-[48px] w-full flex items-center justify-center gap-2 px-4 py-3 rounded-2xl border-2 border-dashed border-primary/30 text-primary font-bold hover:bg-primary/5 hover:border-primary/50 transition-all"
        >
          <Plus className="w-4 h-4" /> Add Item
        </button>
      )}

      {unchecked.length === 0 && checked.length === 0 && (
        <p className="text-muted-foreground text-sm text-center py-8 italic">
          {tab === "all" ? "List is empty — add items above or plan your meals first." : `Nothing to buy at ${tab === "any" || !tabStore ? "any store" : tabStore.name} yet.`}
        </p>
      )}

      {/* Sections, grouped by store first (when items span more than one), then store walk order */}
      {storeSections.map(section => (
        <div key={section.storeId} className="space-y-3">
          {multiStore && (
            <div className="flex items-center gap-1.5 pt-1 px-1">
              <Store className="w-3.5 h-3.5 text-primary" />
              <h3 className="text-sm font-bold text-foreground">{section.storeName}</h3>
            </div>
          )}
          {section.bySection.map(group => (
            <div key={group.key}>
              <p className="text-xs font-bold text-muted-foreground uppercase tracking-wider mb-2 px-1">
                {group.label}
              </p>
              <div className="space-y-1.5">
                {group.items.map(item => (
                  <div
                    key={item.id}
                    role="checkbox"
                    aria-checked={false}
                    tabIndex={0}
                    onClick={() => handleCheck(item)}
                    onKeyDown={e => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); handleCheck(item); } }}
                    className="flex items-center gap-3 px-3 py-3.5 min-h-14 bg-card rounded-xl border border-border/60 group hover:border-border active:bg-muted/50 transition-colors cursor-pointer select-none"
                  >
                    <span className="w-7 h-7 rounded-full border-2 border-border flex items-center justify-center shrink-0 group-hover:border-primary group-active:border-primary transition-colors" />
                    <span className="flex-1 text-sm font-medium">{item.name}</span>
                    {item.quantity && <span className="text-xs text-muted-foreground font-medium">{item.quantity}</span>}
                    {stores.length > 1 && (
                      <GroceryItemStoreButton item={item} stores={stores} onChange={storeId => handleSetItemStore(item, storeId)} />
                    )}
                    <button onClick={e => { e.stopPropagation(); handleDelete(item.id); }} aria-label={`Delete ${item.name}`} className="flex h-11 w-11 shrink-0 items-center justify-center rounded text-muted-foreground opacity-100 transition-all hover:text-destructive sm:h-7 sm:w-7 sm:opacity-0 sm:group-hover:opacity-100">
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ))}
              </div>
            </div>
          ))}
        </div>
      ))}

      {noStores && (items ?? []).length > 0 && (
        <p className="flex items-center gap-1.5 px-1 text-xs text-muted-foreground" data-testid="grocery-add-stores-hint">
          <Store className="h-3.5 w-3.5 shrink-0" />
          <span>
            <a href="#stores" onClick={event => { event.preventDefault(); scrollToTabSection("stores"); }} className="font-semibold text-primary hover:underline">Add your stores</a>
            {" "}for your own aisle order and store prices.
          </span>
        </p>
      )}

      <GroceryEstimateCard
        listId={String(list.id)}
        signature={estimateSignature}
        stores={stores.map(s => ({ id: s.id, name: s.name }))}
        lines={allUnchecked.map(item => ({ name: item.name, storeId: stores.some(s => s.id === item.storeId) ? item.storeId ?? null : null }))}
      />

      {/* In-cart / checked items */}
      {checked.length > 0 && (
        <div>
          <div className="mb-2 flex items-center justify-between gap-2 px-1">
            <p className="text-xs font-bold text-muted-foreground uppercase tracking-wider">✓ In Cart ({checked.length})</p>
            <button type="button" onClick={() => clearItems("checked", tab === "all" ? undefined : checked.map(item => ({ id: String(item.id) })))} className="flex min-h-10 items-center gap-1.5 rounded-xl px-3 text-xs font-bold text-primary hover:bg-primary/5" data-testid="button-done-shopping">
              <ShoppingBag className="h-3.5 w-3.5" /> Done shopping: clear cart
            </button>
          </div>
          <div className="space-y-1.5">
            {checked.map(item => (
              <div
                key={item.id}
                role="checkbox"
                aria-checked={true}
                tabIndex={0}
                onClick={() => handleCheck(item)}
                onKeyDown={e => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); handleCheck(item); } }}
                className="flex items-center gap-3 px-3 py-3.5 min-h-14 bg-muted/30 rounded-xl border border-border/30 group opacity-60 hover:opacity-80 active:opacity-90 transition-opacity cursor-pointer select-none"
              >
                <span className="w-7 h-7 rounded-full bg-primary border-2 border-primary flex items-center justify-center shrink-0">
                  <Check className="w-4 h-4 text-primary-foreground" />
                </span>
                <span className="flex-1 text-sm font-medium line-through text-muted-foreground">{item.name}</span>
                {item.quantity && <span className="text-xs text-muted-foreground">{item.quantity}</span>}
                <button onClick={e => { e.stopPropagation(); handleDelete(item.id); }} aria-label={`Delete ${item.name}`} className="flex h-11 w-11 shrink-0 items-center justify-center rounded text-muted-foreground opacity-100 transition-all hover:text-destructive sm:h-7 sm:w-7 sm:opacity-0 sm:group-hover:opacity-100">
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            ))}
          </div>
        </div>
      )}

      {availableMealIngredients.length > 0 && (
        <section className="rounded-2xl border border-primary/20 bg-primary/5 p-4">
          <div className="mb-3 flex items-start gap-2">
            <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-primary" />
            <div>
              <h3 className="text-sm font-bold text-foreground">Already in your kitchen</h3>
              <p className="text-xs text-muted-foreground">These ingredients are included in this week’s planned recipes. Check what remains before buying more.</p>
            </div>
          </div>
          <div className="space-y-1.5">
            {availableMealIngredients.map(item => (
              <div key={item.name.toLowerCase()} className="flex items-start justify-between gap-3 rounded-xl border border-primary/10 bg-card px-3 py-2">
                <div>
                  <p className="text-sm font-semibold text-foreground">{item.name}</p>
                  <p className="text-xs text-muted-foreground">{item.meals.size > 0 ? [...item.meals].join(", ") : "Used in this week’s meal plan"}</p>
                </div>
                {item.quantity && <span className="shrink-0 text-xs font-medium text-primary">{item.quantity}</span>}
              </div>
            ))}
          </div>
        </section>
      )}

      <KitchenHistoryDialog
        open={historyOpen}
        onOpenChange={setHistoryOpen}
        kind="groceries"
        propertyId={String(list.propertyId)}
        currentWeekStart=""
        listId={String(list.id)}
        onUsed={() => void queryClient.invalidateQueries({ queryKey: getGetGroceryItemsQueryKey(list.id) })}
      />
      {undo.bar}
    </div>
  );
}
