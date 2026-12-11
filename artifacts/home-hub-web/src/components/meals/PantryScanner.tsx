import { useState } from "react";
import {
  useScanPantry, useGetGroceryLists, useCreateGroceryList, useAddGroceryItem,
  getGetGroceryListsQueryKey, getGetGroceryItemsQueryKey,
} from "@workspace/api-client-react";
import { useQueryClient } from "@tanstack/react-query";
import { CalendarPlus, Camera, Check, Loader2, ShoppingCart, Sparkles, X } from "lucide-react";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { ImagePicker, type PickedImage } from "./ImagePicker";
import { isMealSlot, SLOT_LABEL, type MealSlot } from "./plan/mealPlan";

type Suggestion = { name: string; description: string; mealType?: string; usesIngredients?: string[]; missingIngredients: string[] };

/**
 * "What can we make?": photos of the fridge and pantry go to the AI, which
 * lists what it sees and suggests meals. Each idea can go on the plan, and
 * what it still needs can go on the shopping list. Nothing is saved unasked.
 */
export function PantryMealsDialog({ open, onOpenChange, propertyId, onPlan }: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  propertyId: string;
  onPlan: (name: string, slot: MealSlot) => void;
}) {
  const [images, setImages] = useState<PickedImage[]>([]);
  const [error, setError] = useState("");
  const [result, setResult] = useState<{ ingredients: string[]; mealSuggestions: Suggestion[] } | null>(null);
  const [added, setAdded] = useState<Record<number, string>>({});
  const scan = useScanPantry();
  const queryClient = useQueryClient();
  const { data: lists } = useGetGroceryLists({ query: { queryKey: getGetGroceryListsQueryKey(), enabled: open } });
  const createList = useCreateGroceryList();
  const addItem = useAddGroceryItem();

  const addImages = (picked: PickedImage[]) => {
    if (picked.some(p => p.size < 0)) { setError(picked[0].name); return; }
    setError("");
    setImages(current => [...current, ...picked].slice(0, 6));
  };
  const submit = () => {
    if (!images.length) return;
    setError("");
    setAdded({});
    scan.mutate({ data: { imagesBase64: images.map(image => image.dataUrl) } }, {
      onSuccess: data => setResult(data as { ingredients: string[]; mealSuggestions: Suggestion[] }),
      onError: () => setError("We couldn't read those photos. Try a brighter, closer view."),
    });
  };

  const addMissing = async (index: number, items: string[]) => {
    setAdded(current => ({ ...current, [index]: "Adding…" }));
    try {
      let list = lists?.find(l => String(l.propertyId) === String(propertyId));
      if (!list) {
        list = await createList.mutateAsync({ data: { name: "Weekly Shopping", propertyId } });
      }
      let count = 0;
      for (const name of items) {
        try {
          await addItem.mutateAsync({ id: list.id, data: { name, quantity: null, category: "other" } });
          count += 1;
        } catch { /* reported below */ }
      }
      queryClient.invalidateQueries({ queryKey: getGetGroceryListsQueryKey() });
      queryClient.invalidateQueries({ queryKey: getGetGroceryItemsQueryKey(list.id) });
      setAdded(current => ({ ...current, [index]: count === items.length ? `Added ${count} to the shopping list` : `Added ${count} of ${items.length}; try again for the rest` }));
    } catch {
      setAdded(current => ({ ...current, [index]: "Couldn't reach the shopping list. Try again." }));
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-2xl" data-testid="pantry-scanner">
        <DialogHeader className="pr-10 text-left">
          <DialogTitle className="flex items-center gap-2 text-2xl"><Camera className="h-6 w-6 text-primary" /> What can we make?</DialogTitle>
          <p className="text-sm text-muted-foreground">Take pictures of the fridge, pantry or freezer (up to 6). We'll spot what's there and suggest meals.</p>
        </DialogHeader>
        <ImagePicker multiple onPick={addImages} />
        {images.length > 0 && (
          <div className="flex gap-2 overflow-x-auto pb-1">
            {images.map((image, index) => (
              <div key={`${image.name}-${index}`} className="relative shrink-0">
                <img data-testid={`img-pantry-preview-${index}`} src={image.dataUrl} alt={`Kitchen photo ${index + 1}`} className="h-20 w-20 rounded-xl object-cover" />
                <button type="button" aria-label={`Remove photo ${index + 1}`} onClick={() => setImages(list => list.filter((_, i) => i !== index))} className="absolute -right-1 -top-1 rounded-full bg-foreground p-1 text-background"><X className="h-3 w-3" /></button>
              </div>
            ))}
          </div>
        )}
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        <button type="button" data-testid="button-scan-pantry" disabled={!images.length || scan.isPending} onClick={submit} className="min-h-12 w-full rounded-xl bg-primary px-4 font-bold text-primary-foreground disabled:opacity-50">
          {scan.isPending ? <><Loader2 className="mr-2 inline h-4 w-4 animate-spin" />Looking closely…</> : <><Sparkles className="mr-2 inline h-4 w-4" />Find meals from {images.length > 1 ? "these photos" : "this photo"}</>}
        </button>
        {result && (
          <div data-testid="pantry-results" className="space-y-4 border-t border-border pt-4">
            <div>
              <p className="mb-1 text-xs font-bold uppercase tracking-wider text-muted-foreground">We spotted</p>
              <p className="text-sm">{result.ingredients.join(" · ") || "Nothing we were sure enough about. Try closer photos."}</p>
            </div>
            <div className="space-y-2">
              <p className="text-xs font-bold uppercase tracking-wider text-muted-foreground">You could make</p>
              {result.mealSuggestions.map((meal, index) => {
                const slot: MealSlot = meal.mealType && isMealSlot(meal.mealType) ? meal.mealType : "dinner";
                return (
                  <div data-testid={`card-meal-suggestion-${index}`} key={`${meal.name}-${index}`} className="space-y-2 rounded-2xl border border-border bg-card p-3">
                    <div>
                      <p className="font-semibold">{meal.name} <span className="ml-1 text-xs font-medium text-muted-foreground">{SLOT_LABEL[slot]}</span></p>
                      {meal.description && <p className="text-sm text-muted-foreground">{meal.description}</p>}
                      {meal.missingIngredients.length > 0 && <p className="mt-1 text-xs text-muted-foreground"><span className="font-semibold">Still need:</span> {meal.missingIngredients.join(", ")}</p>}
                    </div>
                    <div className="flex flex-wrap gap-2">
                      <button type="button" data-testid={`button-add-suggestion-${index}`} onClick={() => onPlan(meal.name, slot)} className="flex min-h-10 items-center gap-1.5 rounded-xl bg-primary/10 px-3 text-sm font-bold text-primary">
                        <CalendarPlus className="h-4 w-4" /> Add to plan
                      </button>
                      {meal.missingIngredients.length > 0 && (
                        added[index] && added[index] !== "Adding…" && !added[index].startsWith("Couldn't") ? (
                          <span className="flex min-h-10 items-center gap-1.5 text-sm text-primary"><Check className="h-4 w-4" />{added[index]}</span>
                        ) : (
                          <button type="button" disabled={added[index] === "Adding…"} onClick={() => void addMissing(index, meal.missingIngredients)} className="flex min-h-10 items-center gap-1.5 rounded-xl border border-border px-3 text-sm font-bold disabled:opacity-60">
                            {added[index] === "Adding…" ? <Loader2 className="h-4 w-4 animate-spin" /> : <ShoppingCart className="h-4 w-4" />} Add what's missing to the list
                          </button>
                        )
                      )}
                    </div>
                    {added[index]?.startsWith("Couldn't") && <p role="alert" className="text-xs text-destructive">{added[index]}</p>}
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
