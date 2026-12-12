import { useEffect, useMemo, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
  useCreateRecipe, useCreateStore, useDeleteStore, useGetStores, useUpdateStore,
  getGetRecipesQueryKey, getGetStoresQueryKey,
  type HouseholdStore, type StoreInputDepartmentsItem,
} from "@workspace/api-client-react";
import { ArrowDown, ArrowUp, Check, Link2, Loader2, Plus, Star, X } from "lucide-react";
import { RecipeImport } from "@/components/meals/RecipeImport";
import {
  kitchenSetupApi,
  type HouseholdAnswers, type KitchenSetupStatus, type PersonalAnswers, type UsualItem,
} from "@/lib/kitchenSetupApi";

// The screens of Meal & shopping setup (pages/KitchenSetup.tsx). One question
// per screen, big buttons, everything optional.

export const DEFAULT_DEPARTMENTS: StoreInputDepartmentsItem[] = [
  { categoryKey: "produce", displayName: "Produce" },
  { categoryKey: "deli", displayName: "Deli & Lunch Meat" },
  { categoryKey: "meat", displayName: "Meat & Seafood" },
  { categoryKey: "dairy", displayName: "Dairy & Eggs" },
  { categoryKey: "bread", displayName: "Bread & Bakery" },
  { categoryKey: "grains", displayName: "Grains & Pasta" },
  { categoryKey: "canned", displayName: "Canned & Pantry" },
  { categoryKey: "snacks", displayName: "Snacks" },
  { categoryKey: "frozen", displayName: "Frozen" },
  { categoryKey: "beverages", displayName: "Beverages" },
  { categoryKey: "household", displayName: "Household" },
  { categoryKey: "other", displayName: "Other" },
];
const COMMON_STORES = ["Trader Joe's", "Target", "Costco", "Cub", "Aldi", "Walmart", "Whole Foods", "Hy-Vee", "Lunds & Byerlys", "Sam's Club"];
const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

const inputClass = "w-full rounded-xl border-2 border-border bg-background px-4 py-3 text-base font-medium text-foreground focus:border-primary focus:outline-none";
const labelClass = "mb-2 block text-sm font-bold text-foreground";

function errorText(err: unknown, fallback: string) {
  const message = (err as { data?: { error?: unknown } } | null)?.data?.error ?? (err instanceof Error ? err.message : null);
  return typeof message === "string" && message ? message : fallback;
}

export function Chip({ selected, onClick, children, label }: { selected: boolean; onClick: () => void; children: React.ReactNode; label?: string }) {
  return (
    <button
      type="button"
      aria-pressed={selected}
      aria-label={label}
      onClick={onClick}
      className={`inline-flex min-h-11 shrink-0 items-center gap-1.5 rounded-full border px-4 text-sm font-bold transition-colors ${selected ? "border-primary bg-primary text-primary-foreground" : "border-border bg-background text-foreground hover:bg-muted"}`}
    >
      {selected && <Check className="h-4 w-4" aria-hidden="true" />}
      {children}
    </button>
  );
}

function storeInput(store: HouseholdStore, change: Partial<{ isDefault: boolean; departments: StoreInputDepartmentsItem[] }>) {
  return {
    name: store.name,
    address: store.address ?? null,
    notes: store.notes ?? null,
    isDefault: change.isDefault ?? store.isDefault,
    departments: change.departments ?? store.departments.map(d => ({ categoryKey: d.categoryKey, displayName: d.displayName })),
  };
}

/** Step: which stores the family shops at, and the main one. */
export function StoresStep() {
  const queryClient = useQueryClient();
  const { data: stores, isLoading } = useGetStores({ query: { queryKey: getGetStoresQueryKey() } });
  const createStore = useCreateStore();
  const updateStore = useUpdateStore();
  const deleteStore = useDeleteStore();
  const [name, setName] = useState("");
  const [error, setError] = useState("");
  const refresh = () => queryClient.invalidateQueries({ queryKey: getGetStoresQueryKey() });
  const busy = createStore.isPending || updateStore.isPending || deleteStore.isPending;
  const have = new Set((stores ?? []).map(store => store.name.toLowerCase()));

  const add = (storeName: string) => {
    const clean = storeName.trim();
    if (!clean || have.has(clean.toLowerCase()) || busy) return;
    setError("");
    createStore.mutate(
      { data: { name: clean, address: null, notes: null, isDefault: false, departments: DEFAULT_DEPARTMENTS } },
      { onSuccess: () => { setName(""); void refresh(); }, onError: err => setError(errorText(err, "Couldn't add that store. Please try again.")) },
    );
  };

  if (isLoading) return <Loader2 className="mx-auto h-6 w-6 animate-spin text-muted-foreground" />;
  return (
    <div className="space-y-5">
      {(stores ?? []).length > 0 && (
        <ul className="divide-y divide-border rounded-2xl border border-border bg-card">
          {(stores ?? []).map(store => (
            <li key={store.id} className="flex items-center gap-2 px-3 py-2">
              <span className="min-w-0 flex-1 truncate font-bold text-foreground">{store.name}</span>
              <button
                type="button"
                disabled={busy}
                aria-pressed={store.isDefault}
                onClick={() => {
                  if (store.isDefault) return;
                  setError("");
                  updateStore.mutate({ id: store.id, data: storeInput(store, { isDefault: true }) }, { onSuccess: () => void refresh(), onError: err => setError(errorText(err, "Couldn't save. Please try again.")) });
                }}
                className={`inline-flex min-h-11 items-center gap-1 rounded-xl px-3 text-xs font-bold ${store.isDefault ? "bg-primary/10 text-primary" : "text-muted-foreground hover:bg-muted"}`}
              >
                <Star className="h-4 w-4" fill={store.isDefault ? "currentColor" : "none"} aria-hidden="true" />
                {store.isDefault ? "Main store" : "Make main"}
              </button>
              {(stores ?? []).length > 1 && (
                <button
                  type="button"
                  disabled={busy}
                  aria-label={`Remove ${store.name}`}
                  onClick={() => {
                    setError("");
                    deleteStore.mutate({ id: store.id }, { onSuccess: () => void refresh(), onError: err => setError(errorText(err, "Couldn't remove it. Please try again.")) });
                  }}
                  className="flex h-11 w-11 items-center justify-center rounded-xl text-muted-foreground hover:bg-muted hover:text-foreground"
                >
                  <X className="h-4 w-4" />
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      <div>
        <p className={labelClass}>Tap to add</p>
        <div className="flex flex-wrap gap-2">
          {COMMON_STORES.filter(store => !have.has(store.toLowerCase())).map(store => (
            <button key={store} type="button" disabled={busy} onClick={() => add(store)}
              className="inline-flex min-h-11 items-center gap-1.5 rounded-full border border-border bg-background px-4 text-sm font-bold text-foreground hover:bg-muted disabled:opacity-50">
              <Plus className="h-4 w-4" aria-hidden="true" /> {store}
            </button>
          ))}
        </div>
      </div>
      <form onSubmit={event => { event.preventDefault(); add(name); }} className="flex gap-2">
        <input value={name} onChange={event => setName(event.target.value)} maxLength={120} placeholder="Another store" aria-label="Another store" className={inputClass} />
        <button type="submit" disabled={!name.trim() || busy} className="min-h-12 shrink-0 rounded-xl bg-primary px-5 text-sm font-bold text-primary-foreground disabled:opacity-50">Add</button>
      </form>
      {error && <p role="alert" className="text-sm font-semibold text-destructive">{error}</p>}
    </div>
  );
}

/** Step: each store's aisle order. Saved per store as it's changed. */
export function OrderStep() {
  const queryClient = useQueryClient();
  const { data: stores } = useGetStores({ query: { queryKey: getGetStoresQueryKey() } });
  const updateStore = useUpdateStore();
  const [storeId, setStoreId] = useState<string | null>(null);
  const [error, setError] = useState("");
  const store = stores?.find(candidate => candidate.id === storeId) ?? stores?.[0];
  // Shown from local state so taps feel instant; the server copy follows.
  const [order, setOrder] = useState<StoreInputDepartmentsItem[]>([]);
  useEffect(() => {
    if (store) setOrder(store.departments.map(d => ({ categoryKey: d.categoryKey, displayName: d.displayName })));
  }, [store?.id, store?.updatedAt]);

  if (!store) return <p className="text-sm text-muted-foreground">Add a store first.</p>;

  const save = (next: StoreInputDepartmentsItem[]) => {
    setOrder(next);
    setError("");
    updateStore.mutate(
      { id: store.id, data: storeInput(store, { departments: next }) },
      { onSuccess: () => void queryClient.invalidateQueries({ queryKey: getGetStoresQueryKey() }), onError: err => setError(errorText(err, "Couldn't save the order. Please try again.")) },
    );
  };
  const move = (index: number, by: -1 | 1) => {
    const target = index + by;
    if (target < 0 || target >= order.length) return;
    const next = [...order];
    [next[index], next[target]] = [next[target], next[index]];
    save(next);
  };

  return (
    <div className="space-y-4">
      {(stores ?? []).length > 1 && (
        <div className="-mx-1 flex gap-2 overflow-x-auto px-1 pb-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden" role="tablist" aria-label="Store">
          {(stores ?? []).map(candidate => (
            <Chip key={candidate.id} selected={candidate.id === store.id} onClick={() => setStoreId(candidate.id)}>{candidate.name}</Chip>
          ))}
        </div>
      )}
      <ol className="divide-y divide-border rounded-2xl border border-border bg-card">
        {order.map((department, index) => (
          <li key={department.categoryKey} className="flex items-center gap-2 px-3 py-1.5">
            <span className="w-6 text-center text-sm font-bold tabular-nums text-muted-foreground">{index + 1}</span>
            <span className="min-w-0 flex-1 truncate font-semibold text-foreground">{department.displayName}</span>
            <button type="button" disabled={index === 0} onClick={() => move(index, -1)} aria-label={`Move ${department.displayName} earlier`}
              className="flex h-11 w-11 items-center justify-center rounded-xl border border-border text-foreground hover:bg-muted disabled:opacity-30">
              <ArrowUp className="h-4 w-4" />
            </button>
            <button type="button" disabled={index === order.length - 1} onClick={() => move(index, 1)} aria-label={`Move ${department.displayName} later`}
              className="flex h-11 w-11 items-center justify-center rounded-xl border border-border text-foreground hover:bg-muted disabled:opacity-30">
              <ArrowDown className="h-4 w-4" />
            </button>
          </li>
        ))}
      </ol>
      {(stores ?? []).filter(other => other.id !== store.id).length > 0 && (
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-sm text-muted-foreground">Same order as</span>
          {(stores ?? []).filter(other => other.id !== store.id).map(other => (
            <button key={other.id} type="button"
              onClick={() => {
                const names = new Map(order.map(d => [d.categoryKey, d.displayName]));
                save(other.departments.map(d => ({ categoryKey: d.categoryKey, displayName: names.get(d.categoryKey) ?? d.displayName })));
              }}
              className="min-h-11 rounded-full border border-border bg-background px-4 text-sm font-bold text-foreground hover:bg-muted">
              {other.name}
            </button>
          ))}
        </div>
      )}
      {error && <p role="alert" className="text-sm font-semibold text-destructive">{error}</p>}
    </div>
  );
}

/**
 * Step: what the family buys where. `picks` (item name → store id) lives in
 * the page so "Next" can save it.
 */
export function ItemsStep({ stores, picks, setPicks }: {
  stores: KitchenSetupStatus["stores"];
  picks: Record<string, number>;
  setPicks: (next: Record<string, number>) => void;
}) {
  const [items, setItems] = useState<UsualItem[] | null>(null);
  const [extra, setExtra] = useState<string[]>([]);
  const [name, setName] = useState("");
  const [error, setError] = useState("");
  useEffect(() => {
    let live = true;
    kitchenSetupApi.items()
      .then(list => { if (live) setItems(list); })
      .catch(() => { if (live) { setItems([]); setError("Couldn't load your usual items. You can still type your own."); } });
    return () => { live = false; };
  }, []);

  const rows = useMemo(() => [...extra.map(item => ({ name: item, storeId: null as number | null })), ...(items ?? [])], [items, extra]);
  if (items === null) return <Loader2 className="mx-auto h-6 w-6 animate-spin text-muted-foreground" />;

  return (
    <div className="space-y-4">
      <form
        onSubmit={event => {
          event.preventDefault();
          const clean = name.trim();
          if (clean && !rows.some(row => row.name.toLowerCase() === clean.toLowerCase())) setExtra([clean, ...extra]);
          setName("");
        }}
        className="flex gap-2"
      >
        <input value={name} onChange={event => setName(event.target.value)} maxLength={60} placeholder="Something else, like Takis" aria-label="Add an item" className={inputClass} />
        <button type="submit" disabled={!name.trim()} className="min-h-12 shrink-0 rounded-xl bg-primary px-5 text-sm font-bold text-primary-foreground disabled:opacity-50">Add</button>
      </form>
      {error && <p role="alert" className="text-sm font-semibold text-destructive">{error}</p>}
      <ul className="divide-y divide-border rounded-2xl border border-border bg-card">
        {rows.map(row => {
          const chosen = picks[row.name] ?? row.storeId;
          return (
            <li key={row.name} className="px-3 py-2.5">
              <p className="truncate font-bold text-foreground">{row.name}</p>
              <div className="-mx-1 mt-1.5 flex gap-2 overflow-x-auto px-1 pb-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
                {stores.map(store => (
                  <Chip key={store.id} selected={chosen === store.id} label={`${row.name} at ${store.name}`}
                    onClick={() => {
                      // Tapping the chosen store again un-picks it (for a choice made on this screen).
                      if (picks[row.name] === store.id) {
                        const { [row.name]: _removed, ...rest } = picks;
                        setPicks(rest);
                      } else {
                        setPicks({ ...picks, [row.name]: store.id });
                      }
                    }}>
                    {store.name}
                  </Chip>
                ))}
              </div>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/** Step: how the household plans. */
export function PlanStep({ status, answers, setAnswers }: {
  status: KitchenSetupStatus; answers: HouseholdAnswers; setAnswers: (next: HouseholdAnswers) => void;
}) {
  const toggleCook = (id: number) => setAnswers({
    ...answers,
    cooks: answers.cooks.includes(id) ? answers.cooks.filter(cook => cook !== id) : [...answers.cooks, id],
  });
  return (
    <div className="space-y-6">
      <div>
        <p className={labelClass}>Who usually cooks?</p>
        <div className="flex flex-wrap gap-2">
          {status.parents.map(parent => (
            <Chip key={parent.id} selected={answers.cooks.includes(parent.id)} onClick={() => toggleCook(parent.id)}>{parent.name}</Chip>
          ))}
        </div>
      </div>
      <div>
        <p className={labelClass}>Nights out or takeout in a week</p>
        <div className="flex flex-wrap gap-2">
          {[0, 1, 2, 3, 4, 5].map(count => (
            <Chip key={count} selected={answers.nightsOut === count} onClick={() => setAnswers({ ...answers, nightsOut: answers.nightsOut === count ? null : count })}>
              {count === 5 ? "5+" : count}
            </Chip>
          ))}
        </div>
      </div>
      <div>
        <p className={labelClass}>Main shopping day</p>
        <div className="flex flex-wrap gap-2">
          {DAYS.map((day, index) => (
            <Chip key={day} selected={answers.shoppingDay === index} onClick={() => setAnswers({ ...answers, shoppingDay: answers.shoppingDay === index ? null : index })}>{day}</Chip>
          ))}
        </div>
      </div>
      <div>
        <label htmlFor="setup-budget" className={labelClass}>Weekly grocery budget <span className="font-normal text-muted-foreground">(optional)</span></label>
        <div className="flex items-center gap-2">
          <span className="text-lg font-bold text-muted-foreground" aria-hidden="true">$</span>
          <input
            id="setup-budget"
            inputMode="numeric"
            value={answers.budgetCents === null ? "" : String(Math.round(answers.budgetCents / 100))}
            onChange={event => {
              const digits = event.target.value.replace(/\D/g, "").slice(0, 4);
              setAnswers({ ...answers, budgetCents: digits ? Math.min(Number(digits), 5000) * 100 : null });
            }}
            placeholder="250"
            className={`${inputClass} max-w-[10rem]`}
          />
        </div>
      </div>
      <div>
        <label htmlFor="setup-planning" className={labelClass}>Anything else about how you plan? <span className="font-normal text-muted-foreground">(optional)</span></label>
        <textarea id="setup-planning" rows={3} maxLength={300} value={answers.planning}
          onChange={event => setAnswers({ ...answers, planning: event.target.value })}
          placeholder="We plan on Sunday. Leftovers on Thursdays. Quick dinners on practice nights."
          className={inputClass} />
      </div>
    </div>
  );
}

/** Step: what each kid likes and won't eat. */
export function KidsStep({ status, answers, setAnswers }: {
  status: KitchenSetupStatus; answers: HouseholdAnswers; setAnswers: (next: HouseholdAnswers) => void;
}) {
  const tastes = (id: number) => answers.kids.find(kid => kid.memberId === id) ?? { memberId: id, likes: "", wontEat: "" };
  const change = (id: number, field: "likes" | "wontEat", value: string) => {
    const next = { ...tastes(id), [field]: value };
    setAnswers({ ...answers, kids: [...answers.kids.filter(kid => kid.memberId !== id), next] });
  };
  return (
    <div className="space-y-5">
      {status.kids.map(kid => (
        <fieldset key={kid.id} className="rounded-2xl border border-border bg-card p-4">
          <legend className="px-1 font-bold text-foreground">{kid.name}</legend>
          <label className="block text-sm font-semibold text-muted-foreground">
            Loves
            <input value={tastes(kid.id).likes} maxLength={300} onChange={event => change(kid.id, "likes", event.target.value)}
              placeholder="Tacos, pasta, anything with cheese" className={`${inputClass} mt-1`} />
          </label>
          <label className="mt-3 block text-sm font-semibold text-muted-foreground">
            Won&rsquo;t eat
            <input value={tastes(kid.id).wontEat} maxLength={300} onChange={event => change(kid.id, "wontEat", event.target.value)}
              placeholder="Mushrooms, spicy food" className={`${inputClass} mt-1`} />
          </label>
        </fieldset>
      ))}
    </div>
  );
}

interface LinkRecipe {
  name: string;
  ingredients: Array<{ name: string; quantity: string | null; category: string }>;
  instructions: string[];
  servings: number | null;
  prepMinutes: number | null;
  cookMinutes: number | null;
}

/** Step: favourite recipes, by photo or by link. */
export function RecipesStep({ propertyId }: { propertyId: string }) {
  const queryClient = useQueryClient();
  const createRecipe = useCreateRecipe();
  const [saved, setSaved] = useState<string[]>([]);
  const [url, setUrl] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  if (!propertyId) return <p className="text-sm text-muted-foreground">Add a home in Settings first, then come back to add recipes.</p>;

  const addLink = async () => {
    const link = url.trim();
    if (!link || busy) return;
    setBusy(true);
    setError("");
    try {
      const response = await fetch("/api/ai/extract-recipe-url", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ url: link }),
      });
      const recipe = await response.json().catch(() => ({})) as LinkRecipe & { error?: string };
      if (!response.ok) throw new Error(recipe.error ?? "Couldn't read that page.");
      const created = await createRecipe.mutateAsync({
        data: {
          name: recipe.name,
          propertyId,
          sourceUrl: link,
          sourceType: "url",
          ingredients: recipe.ingredients.map(item => ({ name: item.name, quantity: item.quantity ?? undefined, category: item.category })),
          instructions: recipe.instructions,
          servings: recipe.servings ?? undefined,
          prepMinutes: recipe.prepMinutes ?? undefined,
          cookMinutes: recipe.cookMinutes ?? undefined,
          notes: null,
        },
      });
      setSaved(list => [...list, created.name]);
      setUrl("");
      await queryClient.invalidateQueries({ queryKey: getGetRecipesQueryKey({ propertyId }) });
    } catch (err) {
      setError(errorText(err, "Couldn't save that recipe. Please try again."));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-5">
      {saved.length > 0 && (
        <ul className="space-y-1 rounded-2xl border border-border bg-card p-3" aria-label="Added to your cookbook">
          {saved.map((recipe, index) => (
            <li key={`${recipe}-${index}`} className="flex items-center gap-2 text-sm font-semibold text-foreground">
              <Check className="h-4 w-4 shrink-0 text-primary" aria-hidden="true" /> <span className="truncate">{recipe}</span>
            </li>
          ))}
        </ul>
      )}
      <div>
        <p className={labelClass}>From a photo</p>
        <RecipeImport propertyId={propertyId} onSaved={async recipe => { setSaved(list => [...list, recipe.name]); }} />
      </div>
      <form onSubmit={event => { event.preventDefault(); void addLink(); }}>
        <label htmlFor="setup-recipe-link" className={labelClass}>From a link</label>
        <div className="flex gap-2">
          <input id="setup-recipe-link" type="url" inputMode="url" value={url} onChange={event => setUrl(event.target.value)}
            placeholder="https://…" maxLength={2000} className={inputClass} />
          <button type="submit" disabled={!url.trim() || busy}
            className="inline-flex min-h-12 shrink-0 items-center gap-1.5 rounded-xl bg-primary px-4 text-sm font-bold text-primary-foreground disabled:opacity-50">
            {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Link2 className="h-4 w-4" />} {busy ? "Reading…" : "Add"}
          </button>
        </div>
        {error && <p role="alert" className="mt-2 text-sm font-semibold text-destructive">{error}</p>}
      </form>
    </div>
  );
}

/** Step: this adult's own part. */
export function PersonalStep({ status, answers, setAnswers }: {
  status: KitchenSetupStatus; answers: PersonalAnswers; setAnswers: (next: PersonalAnswers) => void;
}) {
  const toggleNight = (day: number) => setAnswers({
    ...answers,
    cookNights: answers.cookNights.includes(day) ? answers.cookNights.filter(night => night !== day) : [...answers.cookNights, day].sort((a, b) => a - b),
  });
  return (
    <div className="space-y-6">
      <div>
        <p className={labelClass}>Which nights do you usually cook?</p>
        <div className="flex flex-wrap gap-2">
          {DAYS.map((day, index) => (
            <Chip key={day} selected={answers.cookNights.includes(index)} onClick={() => toggleNight(index)}>{day}</Chip>
          ))}
        </div>
      </div>
      {status.stores.length > 0 && (
        <div>
          <p className={labelClass}>Where do you usually shop?</p>
          <div className="flex flex-wrap gap-2">
            {status.stores.map(store => (
              <Chip key={store.id} selected={answers.usualStoreId === store.id}
                onClick={() => setAnswers({ ...answers, usualStoreId: answers.usualStoreId === store.id ? null : store.id })}>
                {store.name}
              </Chip>
            ))}
          </div>
        </div>
      )}
      <label className="block">
        <span className={labelClass}>Food you love</span>
        <input value={answers.likes} maxLength={300} onChange={event => setAnswers({ ...answers, likes: event.target.value })}
          placeholder="Spicy food, big salads, anything on the grill" className={inputClass} />
      </label>
      <label className="block">
        <span className={labelClass}>Food you&rsquo;d rather skip</span>
        <input value={answers.dislikes} maxLength={300} onChange={event => setAnswers({ ...answers, dislikes: event.target.value })}
          placeholder="Olives, fish" className={inputClass} />
      </label>
    </div>
  );
}

/** For the second adult: what the first one already set up. */
export function ReviewStep({ status, onEdit }: { status: KitchenSetupStatus; onEdit: () => void }) {
  const answers = status.household.answers;
  const names = new Map([...status.parents, ...status.kids].map(person => [person.id, person.name]));
  const planning = [
    answers.cooks.length ? `${answers.cooks.map(id => names.get(id)).filter(Boolean).join(" and ")} cook${answers.cooks.length === 1 ? "s" : ""}` : null,
    answers.nightsOut !== null ? `${answers.nightsOut} night${answers.nightsOut === 1 ? "" : "s"} out` : null,
    answers.shoppingDay !== null ? `shop on ${DAYS[answers.shoppingDay]}` : null,
    answers.budgetCents ? `about $${Math.round(answers.budgetCents / 100)} a week` : null,
  ].filter(Boolean).join(" · ");
  const kids = answers.kids.map(kid => names.get(kid.memberId)).filter(Boolean).join(", ");
  const rows: Array<[string, string]> = [
    ["Stores", status.stores.map(store => store.name).join(" · ") || "None yet"],
    ["Planning", planning || "Not filled in"],
    ...(status.kids.length ? [["Kids' tastes", kids ? `Filled in for ${kids}` : "Not filled in"] as [string, string]] : []),
  ];
  return (
    <div className="space-y-4">
      <dl className="divide-y divide-border rounded-2xl border border-border bg-card">
        {rows.map(([label, value]) => (
          <div key={label} className="px-4 py-3">
            <dt className="text-xs font-bold uppercase tracking-wider text-muted-foreground">{label}</dt>
            <dd className="mt-0.5 font-semibold text-foreground">{value}</dd>
          </div>
        ))}
      </dl>
      <button type="button" onClick={onEdit} className="min-h-11 rounded-xl border border-border bg-background px-4 text-sm font-bold text-foreground hover:bg-muted">
        Change something
      </button>
    </div>
  );
}
