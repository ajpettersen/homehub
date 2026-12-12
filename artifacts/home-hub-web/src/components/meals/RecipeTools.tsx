import { useEffect, useRef, useState } from "react";
import { useAddGroceryItem, useCreateGroceryList, useGetGroceryItems, useGetGroceryLists, getGetGroceryItemsQueryKey, getGetGroceryListsQueryKey } from "@workspace/api-client-react";
import { useQueryClient } from "@tanstack/react-query";
import { ChevronLeft, ChevronRight, List, ShoppingCart, Square, Volume2, X } from "lucide-react";
import { canSpeak, speakStep, stopStepSpeech, useStoredSwitch } from "@/lib/stepSpeech";
import { requestShortSteps } from "./shortSteps";

type Ingredient = { name: string; quantity?: string; category?: string };
type RecipeLike = { id: string; name: string; propertyId?: string; ingredients?: Ingredient[]; instructions?: string[]; shortSteps?: string[] | null };
const CATEGORY_ALIASES: Record<string, string> = { protein: "meat", seafood: "meat", bakery: "bread", pantry: "canned", canned_goods: "canned", dairy_eggs: "dairy" };
const normalizeCategory = (category?: string) => {
  const value = (category ?? "").trim().toLowerCase();
  return CATEGORY_ALIASES[value] ?? (["produce", "deli", "meat", "dairy", "bread", "grains", "canned", "snacks", "frozen", "beverages", "household", "other"].includes(value) ? value : "other");
};

export function IngredientShopping({ propertyId, recipe }: { propertyId: string; recipe: RecipeLike }) {
  const ingredients = recipe.ingredients ?? [];
  const [selected, setSelected] = useState(() => new Set(ingredients.map((_, i) => i)));
  const [status, setStatus] = useState("");
  const queryClient = useQueryClient();
  const { data: lists } = useGetGroceryLists({ query: { queryKey: getGetGroceryListsQueryKey() } });
  const list = lists?.find(item => String(item.propertyId) === String(propertyId));
  const { data: existing } = useGetGroceryItems(list?.id ?? "", { query: { queryKey: getGetGroceryItemsQueryKey(list?.id ?? ""), enabled: !!list?.id } });
  const createList = useCreateGroceryList();
  const add = useAddGroceryItem();
  const toggle = (i: number) => setSelected(current => { const next = new Set(current); next.has(i) ? next.delete(i) : next.add(i); return next; });
  const addSelected = async () => {
    setStatus("");
    let target = list;
    if (!target) {
      try { target = await new Promise<any>((resolve, reject) => createList.mutate({ data: { name: "Weekly Shopping", propertyId } }, { onSuccess: resolve, onError: reject })); queryClient.invalidateQueries({ queryKey: getGetGroceryListsQueryKey() }); } catch { setStatus("Could not create a shopping list."); return; }
    }
    const seen = new Set((existing ?? []).map(item => item.name.trim().toLowerCase()));
    const chosen = ingredients.filter((_, i) => selected.has(i));
    let added = 0;
    for (const item of chosen) if (!seen.has(item.name.trim().toLowerCase())) {
      try { await new Promise<void>((resolve, reject) => add.mutate({ id: target!.id, data: { name: item.name, quantity: item.quantity ?? null, category: normalizeCategory(item.category) } }, { onSuccess: () => resolve(), onError: reject })); seen.add(item.name.trim().toLowerCase()); added++; } catch { /* report below */ }
    }
    if (target) {
      queryClient.invalidateQueries({ queryKey: getGetGroceryItemsQueryKey(target.id) });
      queryClient.invalidateQueries({ queryKey: getGetGroceryListsQueryKey() });
    }
    setStatus(added ? `${added} ingredient${added === 1 ? "" : "s"} added to your shopping list.` : "Those ingredients are already on your shopping list.");
  };
  if (!ingredients.length) return null;
  return <div data-testid={`ingredient-shopping-${recipe.id}`} className="mt-3 rounded-2xl border border-border bg-background p-3"><div className="mb-2 flex items-center justify-between"><p className="font-semibold">Add ingredients to list</p><span className="text-xs text-muted-foreground">{selected.size} selected</span></div>{ingredients.map((item, i) => <label key={`${item.name}-${i}`} data-testid={`checkbox-ingredient-${recipe.id}-${i}`} className="flex min-h-11 items-center gap-3 border-b border-border/50 py-2 text-sm last:border-0"><input type="checkbox" checked={selected.has(i)} onChange={() => toggle(i)} className="h-5 w-5 accent-[hsl(var(--primary))]" /><span className="flex-1">{item.name}</span><span className="text-xs text-muted-foreground">{item.quantity}</span></label>)}<button type="button" data-testid={`button-add-ingredients-${recipe.id}`} disabled={!selected.size || add.isPending || createList.isPending} onClick={() => void addSelected()} className="mt-3 min-h-11 w-full rounded-xl bg-primary/10 font-bold text-primary disabled:opacity-50"><ShoppingCart className="mr-2 inline h-4 w-4" />Add selected to Shopping List</button>{status && <p data-testid={`status-grocery-${recipe.id}`} role="status" className="mt-2 text-center text-sm text-primary">{status}</p>}</div>;
}

/**
 * Step-by-step cooking in the app. Each step shows its short, plain version
 * (made once on the server, see shortSteps.ts) with the full text a tap away,
 * and can be read aloud with the browser's own voice, by hand or on every Next.
 */
export function GuidedCooking({ recipe, onClose }: { recipe: RecipeLike; onClose: () => void }) {
  const steps = recipe.instructions ?? [];
  const [madeShort, setMadeShort] = useState<string[] | null>(null);
  const short = recipe.shortSteps?.length === steps.length ? recipe.shortSteps : madeShort?.length === steps.length ? madeShort : null;
  const [current, setCurrent] = useState(0);
  const [showFull, setShowFull] = useState(false);
  const [speaking, setSpeaking] = useState(false);
  const [autoRead, setAutoRead] = useStoredSwitch("homehub-cooking-auto-read");
  const mountedRef = useRef(true);
  const readCount = useRef(0);
  const shown = (index: number) => (showFull || !short ? steps[index] : short[index]) ?? "";
  const hasShorter = !!short && short[current] !== steps[current];

  useEffect(() => {
    const lock = "wakeLock" in navigator ? (navigator as Navigator & { wakeLock?: { request: (type: "screen") => Promise<{ release: () => Promise<void> }> } }).wakeLock : undefined;
    let sentinel: { release: () => Promise<void> } | undefined;
    void lock?.request("screen").then(value => {
      if (!mountedRef.current) { void value.release(); return; }
      sentinel = value;
    }).catch(() => undefined);
    return () => {
      mountedRef.current = false;
      stopStepSpeech();
      void sentinel?.release();
    };
  }, []);

  // No short steps yet (an older recipe): ask for them once.
  useEffect(() => {
    if (recipe.shortSteps || !recipe.propertyId || steps.length === 0) return;
    let cancelled = false;
    void requestShortSteps(recipe.propertyId, [recipe.id]).then(made => {
      if (!cancelled && made[recipe.id]) setMadeShort(made[recipe.id]);
    });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [recipe.id]);

  const read = (index: number) => {
    const text = shown(index);
    if (!text || !canSpeak()) return;
    const mine = ++readCount.current;
    setSpeaking(true);
    speakStep(`Step ${index + 1}. ${text}`, () => { if (mountedRef.current && readCount.current === mine) setSpeaking(false); });
  };
  const stop = () => { readCount.current++; stopStepSpeech(); setSpeaking(false); };
  const go = (index: number) => {
    stop();
    setCurrent(index);
    if (autoRead) read(index);
  };

  if (!steps.length) return null;
  const big = "flex min-h-12 items-center justify-center gap-2 rounded-xl font-semibold disabled:opacity-40";
  return <div data-testid="guided-cooking" className="fixed inset-0 z-50 flex min-h-[100dvh] flex-col bg-[#fff8ed] px-4 pb-[calc(env(safe-area-inset-bottom)+1rem)] pt-[calc(env(safe-area-inset-top)+1rem)] text-foreground dark:bg-background">
    <header className="mx-auto flex w-full max-w-xl items-center justify-between gap-2">
      <button type="button" aria-label="Close guided cooking" title="Close guided cooking" data-testid="button-close-guided-cooking" onClick={() => { stop(); onClose(); }} className="min-h-11 min-w-11 rounded-xl border border-border bg-card"><X className="mx-auto h-5 w-5" /></button>
      <p className="min-w-0 truncate text-sm font-bold text-muted-foreground">{recipe.name}</p>
      {canSpeak() ? (
        <button type="button" role="switch" aria-checked={autoRead} data-testid="switch-guided-auto-read" onClick={() => setAutoRead(!autoRead)} className={`flex min-h-11 shrink-0 items-center gap-2 rounded-xl border px-3 text-sm font-semibold ${autoRead ? "border-primary bg-primary/10 text-primary" : "border-border bg-card text-muted-foreground"}`}>
          <span className={`relative h-5 w-9 rounded-full transition-colors ${autoRead ? "bg-primary" : "bg-muted-foreground/30"}`}><span className={`absolute top-0.5 h-4 w-4 rounded-full bg-white transition-all ${autoRead ? "left-[1.125rem]" : "left-0.5"}`} /></span>
          Read each step
        </button>
      ) : <span className="min-w-11" />}
    </header>
    <main className="mx-auto flex w-full max-w-xl flex-1 flex-col justify-center py-6">
      <p className="mb-3 text-sm font-semibold text-primary">Step {current + 1} of {steps.length}</p>
      <div className="mb-6 h-2 overflow-hidden rounded-full bg-primary/10"><div className="h-full rounded-full bg-primary transition-all" style={{ width: `${((current + 1) / steps.length) * 100}%` }} /></div>
      <div data-testid={`text-guided-step-${current}`} className="flex min-h-[230px] flex-col rounded-3xl border border-primary/15 bg-card p-6 shadow-sm">
        <p className={`flex-1 font-serif leading-snug ${showFull || !short ? "text-xl" : "text-3xl"}`}>{shown(current)}</p>
        {hasShorter && (
          <button type="button" data-testid="button-guided-full-step" onClick={() => setShowFull(!showFull)} className="mt-4 self-start text-sm font-semibold text-primary underline underline-offset-4">
            {showFull ? "Show the short step" : "Show the full step"}
          </button>
        )}
      </div>
      <div className="mt-5 grid grid-cols-3 gap-2">
        <button type="button" aria-label="Previous step" data-testid="button-guided-previous" disabled={current === 0} onClick={() => go(current - 1)} className={`${big} border border-border bg-card`}><ChevronLeft className="h-5 w-5" /> Back</button>
        {canSpeak() ? (
          <button type="button" data-testid="button-guided-read" onClick={() => (speaking ? stop() : read(current))} className={`${big} bg-primary text-primary-foreground`}>
            {speaking ? <><Square className="h-4 w-4" /> Stop</> : <><Volume2 className="h-5 w-5" /> Read</>}
          </button>
        ) : <span />}
        <button type="button" aria-label="Next step" data-testid="button-guided-next" disabled={current === steps.length - 1} onClick={() => go(current + 1)} className={`${big} border border-border bg-card`}>Next <ChevronRight className="h-5 w-5" /></button>
      </div>
    </main>
    <details data-testid="guided-step-list" className="mx-auto w-full max-w-xl rounded-2xl border border-border bg-card"><summary className="flex min-h-12 cursor-pointer items-center gap-2 px-4 font-semibold"><List className="h-4 w-4 text-primary" /> All steps</summary><div className="max-h-[40dvh] space-y-1 overflow-y-auto p-2">{steps.map((_, index) => <button type="button" data-testid={`button-guided-step-${index}`} key={index} onClick={() => go(index)} className={`flex min-h-11 w-full items-start gap-3 rounded-xl p-2 text-left text-sm ${current === index ? "bg-primary/10 text-primary" : "hover:bg-muted"}`}><span className="font-bold">{index + 1}</span><span>{shown(index)}</span></button>)}</div></details>
  </div>;
}
