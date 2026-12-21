import { useEffect, useRef, useState } from "react";
import { useCreateRecipe, useUpdateRecipe, getGetRecipesQueryKey } from "@workspace/api-client-react";
import { useQueryClient } from "@tanstack/react-query";
import { FileImage, Loader2, Plus, Save, Trash2, AlertTriangle } from "lucide-react";
import { ImagePicker, type PickedImage } from "./ImagePicker";
import { NativeSelect } from "@/components/ui/native-select";

type Ingredient = { name: string; quantity?: string; category?: string };
type Draft = { name: string; ingredients: Ingredient[]; instructions: string[]; servings?: number | null; prepMinutes?: number | null; cookMinutes?: number | null; confidence: number; warnings: string[] };
const CATEGORY_OPTIONS = [
  ["produce", "Produce"], ["deli", "Deli & lunch meat"], ["meat", "Meat & seafood"], ["dairy", "Dairy & eggs"],
  ["bread", "Bread & bakery"], ["grains", "Grains & pasta"], ["canned", "Canned & pantry"], ["snacks", "Snacks"],
  ["frozen", "Frozen"], ["beverages", "Beverages"], ["household", "Household"], ["other", "Other"],
] as const;
function normalizeCategory(category?: string) {
  const value = (category ?? "").trim().toLowerCase();
  const aliases: Record<string, string> = { protein: "meat", seafood: "meat", bakery: "bread", pantry: "canned", canned_goods: "canned", dairy_eggs: "dairy" };
  return aliases[value] ?? (CATEGORY_OPTIONS.some(([key]) => key === value) ? value : "other");
}

type Progress = { stage: "shrinking" | "sending" | "reading" | "writing"; name?: string; ingredients?: number; steps?: number; kb?: number };

/**
 * Sends the (already shrunk) photo and reads the server's progress lines
 * (NDJSON) as the model writes, so the phone shows the title and counts
 * arriving instead of a silent spinner. Timings land in
 * window.__homehubRecipePhotoTimings for measuring.
 */
async function extractWithProgress(image: PickedImage, onProgress: (p: Progress) => void): Promise<Omit<Draft, "ingredients"> & { ingredients: Ingredient[] }> {
  const started = performance.now();
  onProgress({ stage: "sending", kb: Math.round(image.size / 1024) });
  const response = await fetch("/api/ai/extract-recipe-image", {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/x-ndjson" },
    body: JSON.stringify({ image: image.dataUrl }),
  });
  const headersMs = Math.round(performance.now() - started);
  if (!response.ok || !response.body) {
    const data = await response.json().catch(() => null) as { error?: string } | null;
    throw new Error(data?.error || "We couldn't read that recipe. A flatter, brighter photo usually helps.");
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let firstProgressMs = 0;
  for (;;) {
    const { value, done } = await reader.read();
    if (value) buffer += decoder.decode(value, { stream: true });
    let newline = buffer.indexOf("\n");
    while (newline >= 0) {
      const line = buffer.slice(0, newline).trim();
      buffer = buffer.slice(newline + 1);
      newline = buffer.indexOf("\n");
      if (!line) continue;
      const message = JSON.parse(line) as { stage?: Progress["stage"]; name?: string; ingredients?: number; steps?: number; recipe?: Draft; error?: string };
      if (message.error) throw new Error(message.error === "The image does not appear to contain a recipe" ? "That photo doesn't look like a recipe." : "We couldn't read that recipe. A flatter, brighter photo usually helps.");
      if (message.recipe) {
        (window as unknown as { __homehubRecipePhotoTimings?: unknown[] }).__homehubRecipePhotoTimings ??= [];
        (window as unknown as { __homehubRecipePhotoTimings: unknown[] }).__homehubRecipePhotoTimings.push({
          originalKB: Math.round((image.originalSize ?? image.size) / 1024), sentKB: Math.round(image.size / 1024), shrinkMs: image.shrinkMs ?? 0,
          uploadAndQueueMs: headersMs, firstProgressMs, totalMs: Math.round(performance.now() - started),
        });
        return message.recipe;
      }
      if (message.stage === "writing" && !firstProgressMs) firstProgressMs = Math.round(performance.now() - started);
      if (message.stage) onProgress({ stage: message.stage, name: message.name, ingredients: message.ingredients, steps: message.steps });
    }
    if (done) break;
  }
  throw new Error("We couldn't read that recipe. Please try again.");
}

function progressText(progress: Progress): string {
  if (progress.stage === "shrinking") return "Getting the photo ready…";
  if (progress.stage === "sending") return `Sending the photo${progress.kb ? ` (${progress.kb} KB)` : ""}…`;
  if (progress.stage === "reading" || !progress.name) return "Reading the recipe…";
  const bits = [`“${progress.name}”`];
  if (progress.ingredients) bits.push(`${progress.ingredients} ingredient${progress.ingredients === 1 ? "" : "s"}`);
  if (progress.steps) bits.push(`${progress.steps} step${progress.steps === 1 ? "" : "s"}`);
  return `Found ${bits.join(" · ")}…`;
}

export function RecipeImport({ propertyId, onSaved }: { propertyId: string; onSaved?: (recipe: { id: string; name: string }) => Promise<void> }) {
  const [draft, setDraft] = useState<Draft | null>(null);
  const [error, setError] = useState("");
  const [isPending, setIsPending] = useState(false);
  const [createdRecipe, setCreatedRecipe] = useState<{ id: string; name: string } | null>(null);
  const [progress, setProgress] = useState<Progress | null>(null);
  const [elapsed, setElapsed] = useState(0);
  const startedAt = useRef(0);
  useEffect(() => {
    if (!progress) return;
    const timer = window.setInterval(() => setElapsed(Math.floor((Date.now() - startedAt.current) / 1000)), 1000);
    return () => window.clearInterval(timer);
  }, [!!progress]);
  const begin = () => { startedAt.current = Date.now(); setElapsed(0); setError(""); setProgress({ stage: "shrinking" }); };
  const create = useCreateRecipe();
  const update = useUpdateRecipe();
  const queryClient = useQueryClient();
  const choose = (picked: PickedImage[]) => {
    if (!picked[0] || picked[0].size < 0) { setProgress(null); setError(picked[0]?.name ?? "Please choose a photo."); return; }
    setError("");
    setCreatedRecipe(null);
    if (!startedAt.current) startedAt.current = Date.now();
    void extractWithProgress(picked[0], setProgress)
      .then(value => setDraft({ ...value, ingredients: value.ingredients.map(item => ({ ...item, category: normalizeCategory(item.category) })) }))
      .catch(err => setError(err instanceof Error ? err.message : "We couldn't read that recipe. A flatter, brighter photo usually helps."))
      .finally(() => { setProgress(null); startedAt.current = 0; });
  };
  const save = async () => {
    if (!draft || !draft.name.trim() || isPending) return;
    setIsPending(true);
    setError("");
    try {
      const recipeData = {
        name: draft.name.trim(),
        ingredients: draft.ingredients.filter(i => i.name.trim()),
        instructions: draft.instructions.filter(Boolean),
        servings: draft.servings ?? undefined,
        prepMinutes: draft.prepMinutes ?? undefined,
        cookMinutes: draft.cookMinutes ?? undefined,
        sourceType: "image" as const,
        notes: null,
      };
      let recipe = createdRecipe;
      if (recipe) {
        const updated = await update.mutateAsync({
          id: recipe.id,
          data: recipeData,
        });
        recipe = { id: updated.id, name: updated.name };
        setCreatedRecipe(recipe);
      } else {
        recipe = await create.mutateAsync({
          data: { ...recipeData, propertyId },
        });
        setCreatedRecipe(recipe);
      }
      await queryClient.invalidateQueries({ queryKey: getGetRecipesQueryKey({ propertyId }) });
      if (onSaved && recipe) {
        await onSaved(recipe);
      }
      setDraft(null);
      setCreatedRecipe(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "That recipe could not be saved. Please try again.");
    } finally {
      setIsPending(false);
    }
  };
  const updateIngredient = (index: number, key: keyof Ingredient, value: string) => setDraft(valueDraft => valueDraft && ({ ...valueDraft, ingredients: valueDraft.ingredients.map((item, i) => i === index ? { ...item, [key]: value } : item) }));
  return (
    <section data-testid="recipe-import" className="mb-5 rounded-3xl border border-primary/15 bg-card p-4 shadow-sm">
      <div className="mb-3 flex items-start gap-3"><div className="rounded-2xl bg-primary/10 p-2.5"><FileImage className="h-5 w-5 text-primary" /></div><div><h3 className="font-serif text-lg font-bold">Save a recipe from a photo</h3><p className="text-sm text-muted-foreground">Take a picture of a cookbook page or screen. Review everything before it enters your cookbook.</p></div></div>
      {!draft && !progress && <ImagePicker onPick={choose} onStart={begin} />}
      {error && <p data-testid="status-recipe-import-error" role="alert" className="mt-2 text-sm text-destructive">{error}</p>}
      {progress && <p data-testid="status-recipe-import-loading" role="status" className="mt-4 flex items-center gap-2 rounded-2xl bg-muted/60 p-3 text-sm"><Loader2 className="h-4 w-4 shrink-0 animate-spin" /><span className="min-w-0 flex-1 truncate">{progressText(progress)}</span>{elapsed > 0 && <span className="shrink-0 tabular-nums text-xs text-muted-foreground">{elapsed}s</span>}</p>}
      {draft && <fieldset disabled={isPending || create.isPending || update.isPending} data-testid="recipe-review" className="mt-4 space-y-4 border-t border-border pt-4 disabled:opacity-75">
        <div><label className="text-xs font-bold uppercase tracking-wider text-muted-foreground">Title</label><input data-testid="input-recipe-title" value={draft.name} onChange={e => setDraft({ ...draft, name: e.target.value })} className="mt-1 min-h-11 w-full rounded-xl border border-border bg-background px-3 text-base font-semibold" /></div>
        {(draft.warnings.length > 0 || draft.confidence < .7) && <div data-testid="recipe-review-warning" className="rounded-2xl bg-amber-50 p-3 text-sm text-amber-900"><AlertTriangle className="mr-2 inline h-4 w-4" />Confidence {Math.round(draft.confidence * 100)}%. {draft.warnings.join(" ")}</div>}
         <div><div className="mb-2 flex items-center justify-between"><h4 className="font-semibold">Ingredients</h4><button type="button" data-testid="button-add-ingredient" onClick={() => setDraft({ ...draft, ingredients: [...draft.ingredients, { name: "", quantity: "", category: "other" }] })} className="min-h-11 rounded-xl px-2 text-primary"><Plus className="mr-1 inline h-4 w-4" />Add</button></div>{draft.ingredients.map((item, index) => <div key={index} className="mb-2 grid grid-cols-[1fr_1fr_1fr_auto] gap-2"><input data-testid={`input-ingredient-name-${index}`} value={item.name} onChange={e => updateIngredient(index, "name", e.target.value)} placeholder="Ingredient" className="min-h-11 min-w-0 rounded-xl border border-border bg-background px-2 text-sm" /><input data-testid={`input-ingredient-quantity-${index}`} value={item.quantity ?? ""} onChange={e => updateIngredient(index, "quantity", e.target.value)} placeholder="Quantity" className="min-h-11 min-w-0 rounded-xl border border-border bg-background px-2 text-sm" /><NativeSelect data-testid={`select-ingredient-category-${index}`} aria-label={`Category for ingredient ${index + 1}`} title="Ingredient category" value={normalizeCategory(item.category)} onChange={e => updateIngredient(index, "category", e.target.value)} className="w-full">{CATEGORY_OPTIONS.map(([key, label]) => <option key={key} value={key}>{label}</option>)}</NativeSelect><button type="button" aria-label={`Remove ingredient ${index + 1}`} title="Remove ingredient" data-testid={`button-remove-ingredient-${index}`} onClick={() => setDraft({ ...draft, ingredients: draft.ingredients.filter((_, i) => i !== index) })} className="min-h-11 min-w-11 rounded-xl text-muted-foreground hover:text-destructive"><Trash2 className="mx-auto h-4 w-4" /></button></div>)}</div>
        <div><div className="mb-2 flex items-center justify-between"><h4 className="font-semibold">Instructions</h4><button type="button" data-testid="button-add-step" onClick={() => setDraft({ ...draft, instructions: [...draft.instructions, ""] })} className="min-h-11 rounded-xl px-2 text-primary"><Plus className="mr-1 inline h-4 w-4" />Add step</button></div>{draft.instructions.map((step, index) => <div key={index} className="mb-2 flex gap-2"><span className="flex h-11 w-7 shrink-0 items-center justify-center font-serif text-lg text-primary">{index + 1}</span><textarea data-testid={`input-recipe-step-${index}`} value={step} onChange={e => setDraft({ ...draft, instructions: draft.instructions.map((s, i) => i === index ? e.target.value : s) })} rows={2} className="min-w-0 flex-1 rounded-xl border border-border bg-background p-2 text-sm" /><button type="button" data-testid={`button-remove-step-${index}`} onClick={() => setDraft({ ...draft, instructions: draft.instructions.filter((_, i) => i !== index) })} className="min-h-11 min-w-11 rounded-xl text-muted-foreground hover:text-destructive"><Trash2 className="mx-auto h-4 w-4" /></button></div>)}</div>
        <div className="grid grid-cols-3 gap-2"><input data-testid="input-recipe-servings" type="number" value={draft.servings ?? ""} onChange={e => setDraft({ ...draft, servings: Number(e.target.value) || null })} placeholder="Serves" className="min-h-11 rounded-xl border border-border bg-background px-2 text-sm" /><input data-testid="input-recipe-prep" type="number" value={draft.prepMinutes ?? ""} onChange={e => setDraft({ ...draft, prepMinutes: Number(e.target.value) || null })} placeholder="Prep min" className="min-h-11 rounded-xl border border-border bg-background px-2 text-sm" /><input data-testid="input-recipe-cook" type="number" value={draft.cookMinutes ?? ""} onChange={e => setDraft({ ...draft, cookMinutes: Number(e.target.value) || null })} placeholder="Cook min" className="min-h-11 rounded-xl border border-border bg-background px-2 text-sm" /></div>
         <div className="flex gap-2"><button type="button" disabled={isPending || create.isPending || update.isPending} data-testid="button-discard-recipe-review" onClick={() => { setDraft(null); setCreatedRecipe(null); }} className="min-h-11 flex-1 rounded-xl border border-border font-semibold disabled:opacity-50">Discard</button><button type="button" data-testid="button-save-imported-recipe" disabled={isPending || create.isPending || update.isPending || !draft.name.trim()} onClick={() => void save()} className="min-h-11 flex-1 rounded-xl bg-primary font-bold text-primary-foreground disabled:opacity-50">{(isPending || create.isPending || update.isPending) ? <Loader2 className="mx-auto h-4 w-4 animate-spin" /> : <><Save className="mr-2 inline h-4 w-4" />Save recipe</>}</button></div>
      </fieldset>}
    </section>
  );
}