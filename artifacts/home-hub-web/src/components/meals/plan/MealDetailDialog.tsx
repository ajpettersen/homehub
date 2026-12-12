import { useEffect, useState } from "react";
import {
  useGetMealRatings, getGetMealRatingsQueryKey, useUpsertMealRating, useDeleteMealRating,
  type FamilyMember, type MealPlanEntry, type MealRating, type Recipe,
} from "@workspace/api-client-react";
import { useQueryClient } from "@tanstack/react-query";
import { ArrowRightLeft, BookOpen, BookmarkPlus, ChefHat, ExternalLink, Loader2, Pencil, ThumbsDown, ThumbsUp, Trash2, Check } from "lucide-react";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import type { KitchenInventoryItem } from "@/hooks/useKitchenInventory";
import { getMatchedInventoryNames } from "@/lib/inventory-utils";
import { cleanItemName } from "@/lib/ingredients";
import { RecipeIngredients } from "../RecipeIngredients";
import { personColor } from "@/lib/personColors";
import { DAYS, MEAL_SLOTS, SLOT_LABEL, isMealSlot, apiDayToIndex, type MealSlot } from "./mealPlan";
import { useKeyboardSafeStyle } from "../keyboardSafe";

export type MoveResult = { ok: true } | { ok: false; occupant: string };

/** One planned meal, big: what it is, its recipe, notes, ratings, and every action with a label. */
export function MealDetailDialog({
  open,
  onOpenChange,
  meal,
  dayLabel,
  recipe,
  members,
  activeMemberId,
  inventory,
  onChangeMeal,
  onMove,
  onDelete,
  onSaveNotes,
  onSaveToCookbook,
  onOpenRecipe,
  onCook,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  meal: MealPlanEntry | null;
  dayLabel: string;
  recipe?: Recipe;
  members: FamilyMember[];
  activeMemberId: string | null;
  inventory: KitchenInventoryItem[];
  onChangeMeal: () => void;
  onMove: (dayIndex: number, slot: MealSlot, swap: boolean) => Promise<MoveResult>;
  onDelete: () => Promise<void>;
  onSaveNotes: (notes: string) => Promise<void>;
  onSaveToCookbook: () => Promise<void>;
  onOpenRecipe: () => void;
  onCook: () => void;
}) {
  const [notes, setNotes] = useState("");
  const [notesState, setNotesState] = useState<"idle" | "saving" | "saved" | "error">("idle");
  const [moving, setMoving] = useState(false);
  const [moveDay, setMoveDay] = useState(0);
  const [moveSlot, setMoveSlot] = useState<MealSlot>("dinner");
  const [moveConflict, setMoveConflict] = useState<string | null>(null);
  const [busy, setBusy] = useState<"move" | "delete" | "cookbook" | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [error, setError] = useState("");
  const [showSteps, setShowSteps] = useState(false);

  useEffect(() => {
    if (!meal) return;
    setNotes(meal.notes ?? "");
    setNotesState("idle");
    setMoving(false);
    setMoveConflict(null);
    setConfirmDelete(false);
    setError("");
    setShowSteps(false);
    setMoveDay(apiDayToIndex(meal.dayOfWeek));
    setMoveSlot(isMealSlot(meal.mealType) ? meal.mealType : "dinner");
  }, [meal?.id, open]);

  // Notes are typed here: keep the dialog above the on-screen keyboard.
  // (A hook: it must run before the early return below, on every render.)
  const keyboardSafe = useKeyboardSafeStyle(open);

  if (!meal) return null;
  const slot = isMealSlot(meal.mealType) ? meal.mealType : "dinner";
  const have = recipe ? getMatchedInventoryNames(recipe.ingredients, inventory).map(cleanItemName) : [];
  const notesChanged = notes.trim() !== (meal.notes ?? "").trim();

  const run = async (kind: "move" | "delete" | "cookbook", action: () => Promise<void>) => {
    setBusy(kind);
    setError("");
    try {
      await action();
    } catch (err) {
      setError(err instanceof Error ? err.message : "That didn't work. Please try again.");
    } finally {
      setBusy(null);
    }
  };

  const move = (swap: boolean) => run("move", async () => {
    const result = await onMove(moveDay, moveSlot, swap);
    if (!result.ok) { setMoveConflict(result.occupant); return; }
    onOpenChange(false);
  });

  const saveNotes = async () => {
    setNotesState("saving");
    try {
      await onSaveNotes(notes);
      setNotesState("saved");
    } catch {
      setNotesState("error");
    }
  };


  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="gap-5 sm:max-w-2xl" style={keyboardSafe} data-testid="meal-detail">
        <DialogHeader className="pr-10 text-left">
          <p className="text-xs font-bold uppercase tracking-wider text-muted-foreground">{SLOT_LABEL[slot]} · {dayLabel}</p>
          <DialogTitle className="text-3xl leading-tight">{meal.meal}</DialogTitle>
        </DialogHeader>

        <div className="grid grid-cols-3 gap-2">
          <button type="button" onClick={onChangeMeal} className="flex min-h-12 flex-col items-center justify-center gap-0.5 rounded-xl border border-border bg-card text-xs font-bold hover:bg-muted sm:flex-row sm:gap-2 sm:text-sm">
            <Pencil className="h-4 w-4" /> Change meal
          </button>
          <button type="button" aria-expanded={moving} onClick={() => { setMoving(v => !v); setMoveConflict(null); }} className={`flex min-h-12 flex-col items-center justify-center gap-0.5 rounded-xl border text-xs font-bold sm:flex-row sm:gap-2 sm:text-sm ${moving ? "border-primary bg-primary/10 text-primary" : "border-border bg-card hover:bg-muted"}`}>
            <ArrowRightLeft className="h-4 w-4" /> Move
          </button>
          <button type="button" onClick={() => setConfirmDelete(true)} className="flex min-h-12 flex-col items-center justify-center gap-0.5 rounded-xl border border-destructive/30 bg-card text-xs font-bold text-destructive hover:bg-destructive/5 sm:flex-row sm:gap-2 sm:text-sm">
            <Trash2 className="h-4 w-4" /> Remove
          </button>
        </div>

        {confirmDelete && (
          <div role="alertdialog" aria-label="Remove this meal?" className="flex flex-wrap items-center gap-2 rounded-xl border border-destructive/30 bg-destructive/5 p-3">
            <p className="min-w-0 flex-1 text-sm">Remove <strong>{meal.meal}</strong> from {dayLabel}'s {SLOT_LABEL[slot].toLowerCase()}? The rest of the week stays.</p>
            <button type="button" onClick={() => setConfirmDelete(false)} className="min-h-10 rounded-lg border border-border bg-card px-3 text-sm font-semibold">Keep it</button>
            <button type="button" disabled={busy === "delete"} onClick={() => void run("delete", async () => { await onDelete(); onOpenChange(false); })} className="min-h-10 rounded-lg bg-destructive px-3 text-sm font-bold text-destructive-foreground disabled:opacity-60">
              {busy === "delete" ? <Loader2 className="h-4 w-4 animate-spin" /> : "Remove meal"}
            </button>
          </div>
        )}

        {moving && (
          <div className="space-y-3 rounded-xl border border-primary/20 bg-primary/5 p-3">
            <div className="grid grid-cols-2 gap-2">
              <label className="text-xs font-bold uppercase tracking-wider text-muted-foreground">
                Day
                <select value={moveDay} onChange={e => { setMoveDay(Number(e.target.value)); setMoveConflict(null); }} className="mt-1 block min-h-11 w-full rounded-xl border border-border bg-background px-2 text-sm font-semibold normal-case tracking-normal text-foreground">
                  {DAYS.map((day, index) => <option key={day} value={index}>{day}</option>)}
                </select>
              </label>
              <label className="text-xs font-bold uppercase tracking-wider text-muted-foreground">
                Meal
                <select value={moveSlot} onChange={e => { setMoveSlot(e.target.value as MealSlot); setMoveConflict(null); }} className="mt-1 block min-h-11 w-full rounded-xl border border-border bg-background px-2 text-sm font-semibold normal-case tracking-normal text-foreground">
                  {MEAL_SLOTS.map(s => <option key={s} value={s}>{SLOT_LABEL[s]}</option>)}
                </select>
              </label>
            </div>
            {moveConflict ? (
              <div className="space-y-2">
                <p className="text-sm">{DAYS[moveDay]}'s {SLOT_LABEL[moveSlot].toLowerCase()} is already <strong>{moveConflict}</strong>.</p>
                <button type="button" disabled={busy === "move"} onClick={() => void move(true)} className="min-h-11 w-full rounded-xl bg-primary font-bold text-primary-foreground disabled:opacity-60">
                  {busy === "move" ? <Loader2 className="mx-auto h-4 w-4 animate-spin" /> : "Swap the two meals"}
                </button>
              </div>
            ) : (
              <button type="button" disabled={busy === "move"} onClick={() => void move(false)} className="min-h-11 w-full rounded-xl bg-primary font-bold text-primary-foreground disabled:opacity-60">
                {busy === "move" ? <Loader2 className="mx-auto h-4 w-4 animate-spin" /> : `Move to ${DAYS[moveDay]} ${SLOT_LABEL[moveSlot].toLowerCase()}`}
              </button>
            )}
          </div>
        )}

        {error && <p role="alert" className="text-sm font-medium text-destructive">{error}</p>}

        <section className="space-y-2">
          <label htmlFor="meal-notes" className="text-xs font-bold uppercase tracking-wide text-muted-foreground">Notes</label>
          <textarea
            id="meal-notes"
            value={notes}
            maxLength={2000}
            rows={4}
            onChange={e => { setNotes(e.target.value); setNotesState("idle"); }}
            placeholder="Who's cooking, a side dish, leftovers for lunch…"
            className="w-full resize-y rounded-xl border border-border bg-background px-3 py-2 text-base leading-relaxed focus:border-primary focus:outline-none"
          />
          <div className="flex items-center justify-between gap-3">
            <span className="text-xs text-muted-foreground" role="status">
              {notesState === "saved" ? "Notes saved." : notesState === "error" ? "Notes didn't save. Try again." : `${notes.length}/2000`}
            </span>
            <button type="button" disabled={!notesChanged || notesState === "saving"} onClick={() => void saveNotes()} className="min-h-10 rounded-lg bg-primary px-4 text-sm font-bold text-primary-foreground disabled:opacity-40">
              {notesState === "saving" ? <Loader2 className="h-4 w-4 animate-spin" /> : "Save notes"}
            </button>
          </div>
        </section>

        {recipe ? (
          <section className="space-y-3">
            <div className="flex flex-wrap gap-2">
              {recipe.instructions.length > 0 && (
                <button type="button" onClick={onCook} className="flex min-h-11 flex-1 items-center justify-center gap-2 rounded-xl bg-primary px-4 font-bold text-primary-foreground">
                  <ChefHat className="h-4 w-4" /> Cook step by step
                </button>
              )}
              <button type="button" onClick={onOpenRecipe} className="flex min-h-11 flex-1 items-center justify-center gap-2 rounded-xl border border-border bg-card px-4 text-sm font-bold">
                <BookOpen className="h-4 w-4" /> Open in cookbook
              </button>
            </div>
            {have.length > 0 && <p className="text-sm text-muted-foreground"><span className="font-semibold text-primary">In the kitchen:</span> {have.join(", ")}</p>}
            <RecipeIngredients ingredients={recipe.ingredients} servings={recipe.servings} inventory={inventory} />
            {recipe.instructions.length > 0 && (
              <div>
                <button type="button" aria-expanded={showSteps} onClick={() => setShowSteps(v => !v)} className="min-h-10 text-sm font-bold text-primary">
                  {showSteps ? "Hide steps" : `Show the ${recipe.instructions.length} steps`}
                </button>
                {showSteps && (
                  <ol className="mt-2 space-y-2 text-sm">
                    {recipe.instructions.map((step, index) => (
                      <li key={index} className="flex gap-3"><span className="font-bold text-primary">{index + 1}</span><span>{step}</span></li>
                    ))}
                  </ol>
                )}
              </div>
            )}
            {recipe.sourceUrl && safeHref(recipe.sourceUrl) && (
              <a href={safeHref(recipe.sourceUrl)!} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1.5 text-xs text-primary hover:underline">
                <ExternalLink className="h-3 w-3" /> Original recipe
              </a>
            )}
          </section>
        ) : (
          <section className="rounded-xl border border-dashed border-border p-3">
            <p className="mb-2 text-sm text-muted-foreground">Not in the cookbook yet. Save it to get ingredients, steps and step-by-step cooking.</p>
            <button type="button" disabled={busy === "cookbook"} onClick={() => void run("cookbook", onSaveToCookbook)} className="flex min-h-11 w-full items-center justify-center gap-2 rounded-xl border border-primary/30 bg-primary/5 font-bold text-primary disabled:opacity-60">
              {busy === "cookbook" ? <Loader2 className="h-4 w-4 animate-spin" /> : <BookmarkPlus className="h-4 w-4" />} Save to cookbook
            </button>
          </section>
        )}

        {members.length > 0 && <FamilyRatings mealId={meal.id} members={members} activeMemberId={activeMemberId} />}
      </DialogContent>
    </Dialog>
  );
}

function safeHref(url: string): string | null {
  try {
    const u = new URL(url);
    return u.protocol === "http:" || u.protocol === "https:" ? u.toString() : null;
  } catch {
    return null;
  }
}

const CHOICES = [
  { key: "love", label: "Loved it", Icon: ThumbsUp, on: "border-rose-300 bg-rose-50 text-rose-700 dark:bg-rose-950/40 dark:text-rose-200" },
  { key: "ok", label: "Okay", Icon: Check, on: "border-amber-300 bg-amber-50 text-amber-700 dark:bg-amber-950/40 dark:text-amber-200" },
  { key: "skip", label: "Skip", Icon: ThumbsDown, on: "border-border bg-muted text-foreground" },
] as const;

/** "How did everyone like it?": each person, three labelled choices. Tap the chosen one again to clear it. */
function FamilyRatings({ mealId, members, activeMemberId }: { mealId: string; members: FamilyMember[]; activeMemberId: string | null }) {
  const queryClient = useQueryClient();
  const key = getGetMealRatingsQueryKey({ mealPlanId: mealId });
  const { data: ratings } = useGetMealRatings({ mealPlanId: mealId }, { query: { queryKey: key } });
  const upsert = useUpsertMealRating();
  const remove = useDeleteMealRating();
  const [error, setError] = useState("");
  const byMember = new Map<string, MealRating>((ratings ?? []).map(r => [r.memberId, r]));
  const ordered = [...members].sort((a, b) => (a.id === activeMemberId ? -1 : b.id === activeMemberId ? 1 : 0));

  const choose = (member: FamilyMember, rating: "love" | "ok" | "skip") => {
    setError("");
    const current = byMember.get(member.id);
    const done = { onSuccess: () => queryClient.invalidateQueries({ queryKey: key }), onError: () => setError("That rating didn't save. Try again.") };
    if (current?.rating === rating) remove.mutate({ id: current.id }, done);
    else upsert.mutate({ data: { mealPlanId: mealId, memberId: member.id, rating } }, done);
  };

  return (
    <section className="space-y-2 border-t border-border pt-4">
      <p className="text-xs font-bold uppercase tracking-wide text-muted-foreground">How did everyone like it?</p>
      {error && <p role="alert" className="text-xs font-medium text-destructive">{error}</p>}
      <ul className="space-y-2">
        {ordered.map(member => {
          const current = byMember.get(member.id)?.rating;
          return (
            <li key={member.id} className="flex flex-wrap items-center gap-2">
              <span className="flex min-w-[7rem] flex-1 items-center gap-2 text-sm font-semibold">
                <span className="h-3 w-3 shrink-0 rounded-full" style={{ backgroundColor: personColor(member.color) }} aria-hidden />
                <span className="truncate">{member.name}</span>
              </span>
              <span className="flex gap-1" role="group" aria-label={`${member.name}'s rating`}>
                {CHOICES.map(choice => (
                  <button
                    key={choice.key}
                    type="button"
                    aria-pressed={current === choice.key}
                    onClick={() => choose(member, choice.key)}
                    className={`flex min-h-9 items-center gap-1 rounded-full border px-2.5 text-xs font-bold ${current === choice.key ? choice.on : "border-border/70 text-muted-foreground hover:text-foreground"}`}
                  >
                    <choice.Icon className="h-3.5 w-3.5" /> {choice.label}
                  </button>
                ))}
              </span>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
