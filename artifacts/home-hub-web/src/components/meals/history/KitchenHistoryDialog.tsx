import { useEffect, useState } from "react";
import { PageSkeleton, RowBones } from "@/components/brand/PageSkeleton";
import { ChevronDown, History, Loader2, RotateCcw } from "lucide-react";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { loadHistory, repeatMealWeek, reuseGroceryList, type HistoryEntry } from "./kitchenHistoryApi";

const DAY = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONDAY_FIRST = [1, 2, 3, 4, 5, 6, 0];

/**
 * Past shopping lists or past weeks of meals, newest first, each with one
 * button to use it again: a list's items go back on the current list
 * (unchecked, skipping ones already there); a week's meals fill the empty
 * slots of the week being viewed.
 */
export function KitchenHistoryDialog({ open, onOpenChange, kind, propertyId, currentWeekStart, targetWeekStart, targetWeekLabel, listId, onUsed }: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  kind: "groceries" | "meals";
  propertyId: string;
  /** This calendar week's Monday: weeks before it are "past". */
  currentWeekStart: string;
  /** Meals: the week the meals go into (the one on screen). */
  targetWeekStart?: string;
  targetWeekLabel?: string;
  /** Groceries: the list items go onto. */
  listId?: string;
  onUsed: () => void;
}) {
  const [entries, setEntries] = useState<HistoryEntry[] | null>(null);
  const [needsMigration, setNeedsMigration] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [done, setDone] = useState<{ id: string; text: string } | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);

  useEffect(() => {
    if (!open || !propertyId) return;
    setEntries(null);
    setError("");
    setDone(null);
    setOpenId(null);
    loadHistory(propertyId, kind, currentWeekStart)
      .then(result => { setEntries(result.entries); setNeedsMigration(result.needsMigration); })
      .catch(err => setError(err instanceof Error ? err.message : "Couldn't load history."));
  }, [open, propertyId, kind, currentWeekStart]);

  const use = async (entry: HistoryEntry) => {
    setBusy(entry.id);
    setError("");
    setDone(null);
    try {
      if (kind === "groceries") {
        if (!listId || !entry.archiveId) return;
        const result = await reuseGroceryList(entry.archiveId, listId);
        setDone({ id: entry.id, text: result.added === 0 ? "Everything on it is already on your list." : `Added ${result.added} item${result.added === 1 ? "" : "s"}${result.skipped ? ` (${result.skipped} already there)` : ""}.` });
      } else {
        if (!targetWeekStart) return;
        const result = await repeatMealWeek(propertyId, targetWeekStart, entry.archiveId ? { archiveId: entry.archiveId } : { fromWeekStart: entry.weekStart ?? undefined });
        setDone({ id: entry.id, text: result.added === 0 ? "Those slots are already planned this week." : `Added ${result.added} meal${result.added === 1 ? "" : "s"}${result.skipped ? `; ${result.skipped} slot${result.skipped === 1 ? " was" : "s were"} already planned` : ""}.` });
      }
      onUsed();
    } catch (err) {
      setError(err instanceof Error ? err.message : "That didn't work. Please try again.");
    } finally {
      setBusy(null);
    }
  };

  const title = kind === "groceries" ? "Past shopping lists" : "Past weeks";
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[85dvh] gap-4 overflow-y-auto sm:max-w-lg" data-testid={`history-${kind}`}>
        <DialogHeader className="text-left">
          <DialogTitle className="flex items-center gap-2"><History className="h-5 w-5 text-primary" /> {title}</DialogTitle>
          <p className="text-sm text-muted-foreground">
            {kind === "groceries"
              ? "Lists you cleared are kept here. Add one back to your current list."
              : `Repeat a week's meals into ${targetWeekLabel ?? "this week"}. Meals you've already planned stay.`}
          </p>
        </DialogHeader>

        {error && <p role="alert" className="text-sm font-medium text-destructive">{error}</p>}
        {needsMigration && <p className="rounded-xl bg-muted p-3 text-xs text-muted-foreground">Cleared {kind === "groceries" ? "lists" : "weeks"} will start showing here after the next update.</p>}
        {entries === null && !error && <PageSkeleton label="Loading…" className="py-2"><RowBones rows={3} /></PageSkeleton>}
        {entries?.length === 0 && (
          <p className="py-6 text-center text-sm text-muted-foreground">
            {kind === "groceries" ? "Nothing yet. When you clear a list, it's kept here." : "No past weeks yet."}
          </p>
        )}

        <ul className="space-y-2">
          {entries?.map(entry => {
            const expanded = openId === entry.id;
            const preview = kind === "groceries"
              ? (entry.items ?? []).map(item => item.name)
              : (entry.meals ?? []).map(meal => meal.meal);
            return (
              <li key={entry.id} className="rounded-2xl border border-border/70 bg-card">
                <button type="button" onClick={() => setOpenId(expanded ? null : entry.id)} aria-expanded={expanded} className="flex w-full items-start gap-3 p-3 text-left">
                  <span className="min-w-0 flex-1">
                    <span className="block font-semibold">{entry.label}</span>
                    <span className="block text-xs text-muted-foreground">
                      {entry.count} {kind === "groceries" ? (entry.count === 1 ? "item" : "items") : (entry.count === 1 ? "meal" : "meals")}
                      {entry.reason === "finished" ? " · after shopping" : ""}
                    </span>
                    {!expanded && <span className="mt-1 block truncate text-xs text-muted-foreground">{preview.slice(0, 6).join(", ")}</span>}
                  </span>
                  <ChevronDown className={`mt-1 h-4 w-4 shrink-0 text-muted-foreground transition-transform ${expanded ? "rotate-180" : ""}`} aria-hidden />
                </button>
                {expanded && (
                  <div className="border-t border-border/60 px-3 py-2 text-sm">
                    {kind === "groceries" ? (
                      <ul className="columns-2 gap-4 text-sm">
                        {(entry.items ?? []).map((item, i) => <li key={i} className="truncate">{item.name}{item.quantity ? <span className="text-muted-foreground"> · {item.quantity}</span> : null}</li>)}
                      </ul>
                    ) : (
                      <ul className="space-y-1">
                        {MONDAY_FIRST.map(day => {
                          const meals = (entry.meals ?? []).filter(meal => meal.dayOfWeek === day);
                          if (!meals.length) return null;
                          return <li key={day} className="flex gap-2"><span className="w-9 shrink-0 font-semibold text-muted-foreground">{DAY[day]}</span><span className="min-w-0">{meals.map(meal => meal.meal).join(" · ")}</span></li>;
                        })}
                      </ul>
                    )}
                  </div>
                )}
                <div className="flex flex-wrap items-center gap-2 px-3 pb-3">
                  <button type="button" disabled={busy !== null} onClick={() => void use(entry)} className="flex min-h-11 items-center gap-1.5 rounded-xl bg-primary px-4 text-sm font-bold text-primary-foreground disabled:opacity-50">
                    {busy === entry.id ? <Loader2 className="h-4 w-4 animate-spin" /> : <RotateCcw className="h-4 w-4" />}
                    {kind === "groceries" ? "Use this list again" : "Repeat these meals"}
                  </button>
                  {done?.id === entry.id && <span role="status" className="text-sm text-primary">{done.text}</span>}
                </div>
              </li>
            );
          })}
        </ul>
      </DialogContent>
    </Dialog>
  );
}
