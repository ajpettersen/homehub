import React, { useEffect, useMemo, useRef, useState } from "react";
import { BookOpen, Camera, Check, Link as LinkIcon, Loader2, Pencil, Plus, Star, ThumbsDown, ThumbsUp } from "lucide-react";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { ImagePicker, type PickedImage } from "../ImagePicker";
import { useKeyboardSafeStyle } from "../keyboardSafe";
import { optionFitsSlot, RATING_LABEL, SLOT_LABEL, type MealOption, type MealSlot } from "./mealPlan";

export type PhotoRecipe = {
  ingredients: Array<{ name: string; quantity?: string; category?: string }>;
  instructions: string[];
  servings: number | null;
};

export type ImportedUrlRecipe = {
  name: string;
  ingredients: Array<{ name: string; quantity?: string | null; category?: string | null }>;
  instructions: string[];
  servings?: number | null;
  prepMinutes?: number | null;
  cookMinutes?: number | null;
};

type Filter = "slot" | "favorites" | "all";

/**
 * The one way to choose a meal for a slot: type anything, or pick from the
 * family's meals (A–Z, this slot's first), or read it from a photo or a link.
 */
export function MealPickerDialog({
  open,
  onOpenChange,
  slot,
  dayLabel,
  currentMeal,
  options,
  onPick,
  onPhotoMeal,
  onImportUrl,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  slot: MealSlot;
  dayLabel: string;
  currentMeal?: string;
  options: MealOption[];
  onPick: (name: string) => Promise<void>;
  /** A meal read from a photo; saves its recipe to the cookbook when asked. */
  onPhotoMeal: (name: string, recipe: PhotoRecipe | null, saveRecipe: boolean) => Promise<void>;
  onImportUrl: (recipe: ImportedUrlRecipe, url: string) => Promise<void>;
}) {
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<Filter>("slot");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [mode, setMode] = useState<"list" | "photo" | "link">("list");
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return;
    setQuery("");
    setFilter("slot");
    setBusy(null);
    setError("");
    setMode("list");
  }, [open, slot, dayLabel]);

  const slotLabel = SLOT_LABEL[slot];
  const q = query.trim().toLowerCase();
  const slotCount = options.filter(option => optionFitsSlot(option, slot)).length;
  const favoriteCount = options.filter(option => option.favorite).length;
  const shown = useMemo(() => options.filter(option => {
    if (q) return option.name.toLowerCase().includes(q);
    if (filter === "favorites") return option.favorite;
    if (filter === "slot") return optionFitsSlot(option, slot);
    return true;
  }), [options, q, filter, slot]);
  const exactMatch = q ? options.some(option => option.name.toLowerCase() === q) : false;

  const pick = async (name: string) => {
    if (busy) return;
    setBusy(name);
    setError("");
    try {
      await onPick(name);
      onOpenChange(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : "That meal didn't save. Please try again.");
    } finally {
      setBusy(null);
    }
  };

  // Only typing brings up the keyboard: on a tablet it covered the list.
  const keyboardSafe = useKeyboardSafeStyle(open);

  return (
    <Dialog open={open} onOpenChange={value => { if (!busy) onOpenChange(value); }}>
      <DialogContent
        className="flex max-h-[min(44rem,calc(100dvh-1rem))] flex-col gap-3 overflow-hidden sm:max-w-xl"
        style={keyboardSafe}
        // Focus the dialog itself, never the text box: focusing it opens the
        // on-screen keyboard before anyone has decided to type.
        onOpenAutoFocus={event => { event.preventDefault(); (event.currentTarget as HTMLElement | null)?.focus({ preventScroll: true }); }}
      >
        <DialogHeader className="pr-10 text-left">
          <p className="text-xs font-bold uppercase tracking-wider text-muted-foreground">{dayLabel}</p>
          <DialogTitle className="text-2xl">{currentMeal ? `Change ${slotLabel.toLowerCase()}` : `What's for ${slotLabel.toLowerCase()}?`}</DialogTitle>
          {currentMeal && <p className="text-sm text-muted-foreground">Now: <span className="font-semibold text-foreground">{currentMeal}</span></p>}
        </DialogHeader>

        {mode === "photo" ? (
          <PhotoMeal slotLabel={slotLabel} onBack={() => setMode("list")} onDone={async (name, recipe, save) => {
            await onPhotoMeal(name, recipe, save);
            onOpenChange(false);
          }} />
        ) : mode === "link" ? (
          <LinkMeal slotLabel={slotLabel} onBack={() => setMode("list")} onDone={async (recipe, url) => {
            await onImportUrl(recipe, url);
            onOpenChange(false);
          }} />
        ) : (
          <>
            <form
              onSubmit={event => { event.preventDefault(); if (query.trim()) void pick(query.trim()); }}
              className="relative"
            >
              <Pencil className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-primary" />
              <input
                ref={inputRef}
                value={query}
                onChange={event => { setQuery(event.target.value); setError(""); }}
                maxLength={100}
                placeholder="Type a meal, or search"
                enterKeyHint="done"
                autoComplete="off"
                aria-label={`Type ${slotLabel.toLowerCase()} or search`}
                className="min-h-12 w-full rounded-xl border-2 border-dashed border-primary/40 bg-primary/5 pl-9 pr-3 text-base font-semibold placeholder:text-primary/80 focus:border-solid focus:border-primary focus:bg-background focus:outline-none"
              />
            </form>

            {query.trim() && !exactMatch && (
              <button
                type="button"
                disabled={!!busy}
                onClick={() => void pick(query.trim())}
                className="flex min-h-12 w-full items-center gap-3 rounded-xl bg-primary px-4 text-left font-bold text-primary-foreground disabled:opacity-60"
              >
                {busy === query.trim() ? <Loader2 className="h-4 w-4 animate-spin" /> : <Plus className="h-4 w-4" />}
                <span className="min-w-0 flex-1 truncate">Add “{query.trim()}”</span>
                <span className="shrink-0 text-xs font-semibold opacity-80">as {slotLabel.toLowerCase()}</span>
              </button>
            )}

            {!q && (
              <div className="flex flex-wrap gap-1.5" role="group" aria-label="Which meals to show">
                {([
                  ["slot", `${slotLabel} meals (${slotCount})`],
                  ["favorites", `Favorites (${favoriteCount})`],
                  ["all", `All meals (${options.length})`],
                ] as Array<[Filter, string]>).map(([key, label]) => (
                  <button
                    key={key}
                    type="button"
                    aria-pressed={filter === key}
                    onClick={() => setFilter(key)}
                    className={`min-h-9 rounded-full border px-3 text-xs font-bold ${filter === key ? "border-primary bg-primary text-primary-foreground" : "border-border bg-background text-muted-foreground hover:text-foreground"}`}
                  >
                    {label}
                  </button>
                ))}
              </div>
            )}

            {error && <p role="alert" className="text-sm font-medium text-destructive">{error}</p>}

            <div className="min-h-0 flex-1 overflow-y-auto rounded-xl border border-border bg-card" data-testid="meal-picker-list">
              {shown.length === 0 ? (
                <p className="px-4 py-8 text-center text-sm text-muted-foreground">
                  {q ? "No saved meal matches. Add it as typed above." : filter === "favorites" ? "No favorites yet. Star recipes in the Cookbook." : `No ${slotLabel.toLowerCase()} meals saved yet. Type one above.`}
                </p>
              ) : (
                <ul className="divide-y divide-border/60">
                  {shown.map(option => (
                    <li key={option.name.toLowerCase()}>
                      <button
                        type="button"
                        disabled={!!busy}
                        onClick={() => void pick(option.name)}
                        className="flex min-h-14 w-full items-center gap-3 px-4 py-2 text-left hover:bg-primary/5 disabled:opacity-60"
                      >
                        <div className="min-w-0 flex-1">
                          <p className="truncate text-base font-semibold text-foreground">{option.name}</p>
                          <MealOptionDetails option={option} slot={slot} />
                        </div>
                        {option.favorite && <Star className="h-4 w-4 shrink-0 fill-amber-400 text-amber-500" aria-label="Favorite" />}
                        {busy === option.name ? <Loader2 className="h-4 w-4 shrink-0 animate-spin text-primary" /> : null}
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>

            <div className="grid grid-cols-2 gap-2">
              <button type="button" onClick={() => setMode("photo")} className="flex min-h-11 items-center justify-center gap-2 rounded-xl border border-primary/25 bg-primary/5 text-sm font-bold text-primary">
                <Camera className="h-4 w-4" /> From a photo
              </button>
              <button type="button" onClick={() => setMode("link")} className="flex min-h-11 items-center justify-center gap-2 rounded-xl border border-border bg-card text-sm font-bold">
                <LinkIcon className="h-4 w-4" /> From a recipe link
              </button>
            </div>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}

function MealOptionDetails({ option, slot }: { option: MealOption; slot: MealSlot }) {
  const bits: React.ReactNode[] = [];
  if (option.recipe) bits.push(<span key="cookbook" className="inline-flex items-center gap-1"><BookOpen className="h-3 w-3" />Cookbook</span>);
  if (option.timesPlanned > 0) bits.push(<span key="planned">Planned {option.timesPlanned}×</span>);
  const rating = option.recipe?.aggregateRating;
  if (rating) {
    bits.push(
      <span key="rating" className="inline-flex items-center gap-1">
        {rating === "skip" ? <ThumbsDown className="h-3 w-3" /> : rating === "love" ? <ThumbsUp className="h-3 w-3" /> : <Check className="h-3 w-3" />}
        {RATING_LABEL[rating]}
      </span>,
    );
  }
  if (option.slots.length && !option.slots.includes(slot)) {
    bits.push(<span key="slots">Usually {option.slots.map(s => SLOT_LABEL[s].toLowerCase()).join(" or ")}</span>);
  }
  if (!bits.length) return null;
  return <p className="mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-muted-foreground">{bits}</p>;
}

function PhotoMeal({ slotLabel, onBack, onDone }: {
  slotLabel: string;
  onBack: () => void;
  onDone: (name: string, recipe: PhotoRecipe | null, saveRecipe: boolean) => Promise<void>;
}) {
  const [reading, setReading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [preview, setPreview] = useState<string | null>(null);
  const [found, setFound] = useState<{ name: string; recipe: PhotoRecipe | null } | null>(null);
  const [name, setName] = useState("");
  const [saveRecipe, setSaveRecipe] = useState(true);

  const read = async (picked: PickedImage[]) => {
    const image = picked[0];
    if (!image || image.size < 0) { setError(image?.name ?? "Please choose a photo."); return; }
    setError("");
    setPreview(image.dataUrl);
    setFound(null);
    setReading(true);
    try {
      const res = await fetch("/api/ai/meal-from-photo", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ image: image.dataUrl }),
      });
      const data = await res.json().catch(() => null) as { name?: string; recipe?: PhotoRecipe | null; error?: string } | null;
      if (!res.ok || !data?.name) throw new Error(data?.error || "We couldn't read that picture.");
      setFound({ name: data.name, recipe: data.recipe ?? null });
      setName(data.name);
      setSaveRecipe(!!data.recipe);
    } catch (err) {
      setError(err instanceof Error ? err.message : "We couldn't read that picture.");
    } finally {
      setReading(false);
    }
  };

  const done = async () => {
    if (!name.trim() || saving) return;
    setSaving(true);
    setError("");
    try {
      await onDone(name.trim(), found?.recipe ?? null, saveRecipe);
    } catch (err) {
      setError(err instanceof Error ? err.message : "That meal didn't save.");
      setSaving(false);
    }
  };

  return (
    <div className="space-y-3 overflow-y-auto">
      <p className="text-sm text-muted-foreground">A photo of the dish, a screenshot from a site or social post, or a recipe page. We'll name the meal and keep the recipe if the picture shows one.</p>
      <ImagePicker onPick={picked => void read(picked)} />
      {preview && <img src={preview} alt="Chosen meal" className="max-h-40 w-full rounded-xl object-cover" />}
      {reading && <p className="text-sm text-muted-foreground"><Loader2 className="mr-2 inline h-4 w-4 animate-spin" />Looking at the picture…</p>}
      {found && (
        <div className="space-y-3 rounded-xl border border-primary/20 bg-primary/5 p-3">
          <label className="block text-xs font-bold uppercase tracking-wider text-muted-foreground" htmlFor="photo-meal-name">Meal</label>
          <input id="photo-meal-name" value={name} maxLength={100} onChange={e => setName(e.target.value)} className="min-h-11 w-full rounded-xl border border-border bg-background px-3 text-base font-semibold" />
          {found.recipe ? (
            <label className="flex min-h-11 items-center gap-3 text-sm">
              <input type="checkbox" checked={saveRecipe} onChange={e => setSaveRecipe(e.target.checked)} className="h-5 w-5 accent-[hsl(var(--primary))]" />
              Save the recipe to the cookbook ({found.recipe.ingredients.length} ingredients, {found.recipe.instructions.length} steps)
            </label>
          ) : (
            <label className="flex min-h-11 items-center gap-3 text-sm">
              <input type="checkbox" checked={saveRecipe} onChange={e => setSaveRecipe(e.target.checked)} className="h-5 w-5 accent-[hsl(var(--primary))]" />
              Also save to the cookbook (we'll write a recipe for it)
            </label>
          )}
          <button type="button" disabled={saving || !name.trim()} onClick={() => void done()} className="min-h-12 w-full rounded-xl bg-primary font-bold text-primary-foreground disabled:opacity-50">
            {saving ? <Loader2 className="mx-auto h-4 w-4 animate-spin" /> : `Add as ${slotLabel.toLowerCase()}`}
          </button>
        </div>
      )}
      {error && <p role="alert" className="text-sm font-medium text-destructive">{error}</p>}
      <button type="button" onClick={onBack} className="min-h-11 w-full rounded-xl border border-border text-sm font-semibold">Back to the list</button>
    </div>
  );
}

function LinkMeal({ slotLabel, onBack, onDone }: {
  slotLabel: string;
  onBack: () => void;
  onDone: (recipe: ImportedUrlRecipe, url: string) => Promise<void>;
}) {
  const [url, setUrl] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!url.trim() || loading) return;
    setLoading(true);
    setError("");
    try {
      const res = await fetch("/api/ai/extract-recipe-url", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ url: url.trim() }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error(data?.error ?? "Couldn't read that page. Try a direct recipe link.");
      await onDone(data as ImportedUrlRecipe, url.trim());
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't read that page. Try a direct recipe link.");
      setLoading(false);
    }
  };
  return (
    <form onSubmit={submit} className="space-y-3">
      <p className="text-sm text-muted-foreground">Paste a recipe's web address. We'll save the recipe to the cookbook and add it as {slotLabel.toLowerCase()}.</p>
      <input value={url} onChange={e => setUrl(e.target.value)} type="url" inputMode="url" placeholder="https://…" autoFocus className="min-h-12 w-full rounded-xl border-2 border-border bg-background px-3 text-base focus:border-primary focus:outline-none" />
      {error && <p role="alert" className="text-sm font-medium text-destructive">{error}</p>}
      <button type="submit" disabled={loading || !url.trim()} className="min-h-12 w-full rounded-xl bg-primary font-bold text-primary-foreground disabled:opacity-50">
        {loading ? <><Loader2 className="mr-2 inline h-4 w-4 animate-spin" />Reading the recipe…</> : "Add from link"}
      </button>
      <button type="button" onClick={onBack} className="min-h-11 w-full rounded-xl border border-border text-sm font-semibold">Back to the list</button>
    </form>
  );
}
