import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { ChefHat, ChevronLeft, ChevronRight, List, Loader2, Mic, Timer, X } from "lucide-react";
import { ingredientView } from "@/lib/ingredients";
import { TimerStrip, type KioskTimer } from "./KioskTimers";

/**
 * Guided cooking on the wall screen: one step at a time in big type, Back and
 * Next, and a timer button for any time a step mentions ("simmer 10 minutes"),
 * which starts one of the screen's own timers. Read-only: it only fetches the
 * recipe (GET /api/kiosk/meals/:id/recipe). Nothing scrolls: long ingredient
 * lists are paged, like every wall screen list.
 */

type Recipe = {
  meal: string;
  servings: number | null;
  prepMinutes: number | null;
  cookMinutes: number | null;
  ingredients: Array<{ name: string; quantity: string | null }>;
  steps: string[];
};

/** Times a step mentions, in minutes ("3-4 minutes" → 3, "1 hour" → 60, "1½ hours" → 90). */
export function stepTimes(step: string): number[] {
  const found: number[] = [];
  const pattern = /(\d+(?:[.,]\d+)?|½)(?:\s*(?:-|–|to)\s*\d+(?:[.,]\d+)?)?\s*(½)?\s*(hours?|hrs?|minutes?|mins?)\b/gi;
  for (const match of step.matchAll(pattern)) {
    const base = match[1] === "½" ? 0.5 : Number(match[1].replace(",", "."));
    const value = base + (match[2] ? 0.5 : 0);
    const minutes = /^h/i.test(match[3]) ? value * 60 : value;
    if (minutes >= 1 && minutes <= 240 && !found.includes(minutes)) found.push(Math.round(minutes));
  }
  return found.slice(0, 2);
}

/** Step text sizes, in px: as big as fits the card, never below readable across a kitchen. */
const STEP_MAX = 76;
const STEP_MIN = 18;

const ROW = 64;

export function KioskCooking({ mealId, mealName, timeZone, glass, timers, onStartTimer, onRemoveTimer, onTalk, onClose }: {
  mealId: string;
  mealName: string;
  timeZone: string;
  glass: string;
  timers: KioskTimer[];
  onStartTimer: (minutes: number, label: string) => void;
  onRemoveTimer: (id: string) => void;
  /** Talk, since the cooking view covers the tab bar ("set a timer for 5 minutes"). */
  onTalk: () => void;
  onClose: () => void;
}) {
  const [recipe, setRecipe] = useState<Recipe | null>(null);
  const [error, setError] = useState("");
  const [step, setStep] = useState(0);
  const [view, setView] = useState<"steps" | "ingredients">("steps");
  const [page, setPage] = useState(0);
  const [started, setStarted] = useState<string | null>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const fitRef = useRef<HTMLDivElement>(null);
  const textRef = useRef<HTMLParagraphElement>(null);
  const [perPage, setPerPage] = useState(6);

  useEffect(() => {
    let cancelled = false;
    fetch(`/api/kiosk/meals/${encodeURIComponent(mealId)}/recipe?timezone=${encodeURIComponent(timeZone)}`, { cache: "no-store" })
      .then(async response => {
        if (!response.ok) throw new Error(response.status === 404 ? "This meal has no recipe steps yet." : "Couldn't load the recipe.");
        return response.json() as Promise<Recipe>;
      })
      .then(data => { if (!cancelled) setRecipe(data); })
      .catch(err => { if (!cancelled) setError(err instanceof Error ? err.message : "Couldn't load the recipe."); });
    return () => { cancelled = true; };
  }, [mealId, timeZone]);

  // Rows have a fixed height, so a page is however many fit.
  useLayoutEffect(() => {
    const el = listRef.current;
    if (!el) return;
    const measure = () => setPerPage(Math.max(1, Math.floor((el.clientHeight + 8) / (ROW + 8))));
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [view, recipe]);

  const steps = recipe?.steps ?? [];
  const text = steps[step] ?? "";

  // The step text takes the biggest size that fits the space it has (so a
  // short step is huge and a long one still fits a short window). Set on the
  // element directly; React never manages its font size.
  useLayoutEffect(() => {
    const box = fitRef.current;
    const el = textRef.current;
    if (!box || !el) return;
    const fit = () => {
      const room = box.clientHeight;
      if (room <= 0) return;
      let low = STEP_MIN;
      let high = Math.min(STEP_MAX, Math.max(STEP_MIN, Math.floor(box.clientWidth / 9)));
      while (low < high) {
        const mid = Math.ceil((low + high) / 2);
        el.style.fontSize = `${mid}px`;
        if (el.scrollHeight <= room && el.scrollWidth <= box.clientWidth) low = mid;
        else high = mid - 1;
      }
      el.style.fontSize = `${low}px`;
    };
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(box);
    return () => observer.disconnect();
  }, [text, view, recipe]);

  useEffect(() => {
    if (!started) return;
    const timer = setTimeout(() => setStarted(null), 3_000);
    return () => clearTimeout(timer);
  }, [started]);

  const times = stepTimes(text);
  const ingredients = recipe?.ingredients ?? [];
  const pages = Math.max(1, Math.ceil(ingredients.length / perPage));
  const shownIngredients = ingredients.slice(page * perPage, page * perPage + perPage);
  const big = "flex min-h-16 items-center justify-center gap-2 rounded-[1.5rem] px-5 text-xl font-bold disabled:opacity-35";

  return (
    <div className="absolute inset-0 z-40 flex flex-col gap-3 bg-background/95 p-4 backdrop-blur-xl" role="dialog" aria-label={`Cooking ${mealName}`}>
      <header className="flex shrink-0 items-center gap-3">
        <ChefHat className="h-8 w-8 shrink-0 text-primary" />
        <div className="min-w-0 flex-1">
          <p className="truncate text-2xl font-bold">{recipe?.meal ?? mealName}</p>
          {recipe && <p className="truncate text-base text-muted-foreground">{view === "steps" ? (steps.length ? `Step ${step + 1} of ${steps.length}` : "No steps yet") : `${ingredients.length} ingredients${recipe.servings ? ` · serves ${recipe.servings}` : ""}`}</p>}
        </div>
        {recipe && ingredients.length > 0 && (
          <button type="button" onClick={() => { setView(view === "steps" ? "ingredients" : "steps"); setPage(0); }} className={`${big} border border-border bg-card`}>
            {view === "steps" ? <><List className="h-6 w-6" /> Ingredients</> : <><ChefHat className="h-6 w-6" /> Steps</>}
          </button>
        )}
        <button type="button" onClick={onTalk} className={`${big} border border-border bg-card`}>
          <Mic className="h-6 w-6" /> Talk
        </button>
        <button type="button" onClick={onClose} aria-label="Stop cooking" className={`${big} border border-border bg-card`}>
          <X className="h-6 w-6" /> Done
        </button>
      </header>

      <TimerStrip timers={timers} onRemove={onRemoveTimer} glass={glass} />

      {!recipe ? (
        <div className="flex flex-1 items-center justify-center text-2xl text-muted-foreground">
          {error ? error : <><Loader2 className="mr-3 h-8 w-8 animate-spin" /> Getting the recipe…</>}
        </div>
      ) : view === "ingredients" ? (
        <>
          <ul ref={listRef} className="flex min-h-0 flex-1 flex-col gap-2 overflow-hidden">
            {shownIngredients.map((item, index) => {
              const shown = ingredientView(item);
              return (
                <li key={`${item.name}-${index}`} style={{ height: ROW }} className={`flex shrink-0 items-center gap-4 rounded-2xl px-5 ${glass}`}>
                  <span className="min-w-0 flex-1 truncate text-2xl font-semibold">{shown.name}</span>
                  {shown.amount && <span className="shrink-0 text-2xl font-bold tabular-nums text-muted-foreground">{shown.amount}</span>}
                </li>
              );
            })}
          </ul>
          {pages > 1 && (
            <div className="grid shrink-0 grid-cols-[1fr_auto_1fr] items-center gap-3">
              <button type="button" disabled={page === 0} onClick={() => setPage(p => p - 1)} className={`${big} bg-card`}><ChevronLeft className="h-7 w-7" /> Back</button>
              <span className="text-lg font-semibold text-muted-foreground">{page + 1} / {pages}</span>
              <button type="button" disabled={page >= pages - 1} onClick={() => setPage(p => p + 1)} className={`${big} bg-card`}>Next <ChevronRight className="h-7 w-7" /></button>
            </div>
          )}
        </>
      ) : (
        <>
          <div className={`flex min-h-0 flex-1 flex-col overflow-hidden rounded-[1.75rem] p-6 ${glass}`}>
            <div className="mb-5 h-2 shrink-0 overflow-hidden rounded-full bg-primary/15">
              <div className="h-full rounded-full bg-primary transition-all" style={{ width: `${steps.length ? ((step + 1) / steps.length) * 100 : 0}%` }} />
            </div>
            <div ref={fitRef} className="flex min-h-0 flex-1 flex-col justify-center overflow-hidden">
              <p ref={textRef} className="shrink-0 font-serif font-semibold leading-snug [overflow-wrap:anywhere]">{text || "This recipe has no steps yet."}</p>
            </div>
            {times.length > 0 && (
              <div className="mt-5 flex shrink-0 flex-wrap items-center gap-3">
                {times.map(minutes => (
                  <button
                    key={minutes}
                    type="button"
                    onClick={() => {
                      onStartTimer(minutes, `${(recipe.meal || mealName).slice(0, 40)}: step ${step + 1}`);
                      setStarted(`${minutes}-minute timer started`);
                    }}
                    className="flex min-h-16 items-center gap-2 rounded-[1.5rem] bg-primary px-6 text-xl font-bold text-primary-foreground shadow-md shadow-primary/30"
                  >
                    <Timer className="h-6 w-6" /> Start {minutes >= 60 && minutes % 60 === 0 ? `${minutes / 60} hr` : `${minutes} min`} timer
                  </button>
                ))}
                {started && <span role="status" className="text-xl font-semibold text-primary">{started}</span>}
              </div>
            )}
          </div>
          <div className="grid shrink-0 grid-cols-2 gap-3">
            <button type="button" disabled={step === 0} onClick={() => setStep(s => s - 1)} className={`${big} min-h-20 bg-card text-2xl`}><ChevronLeft className="h-8 w-8" /> Back</button>
            {step < steps.length - 1 ? (
              <button type="button" onClick={() => setStep(s => s + 1)} className={`${big} min-h-20 bg-primary text-2xl text-primary-foreground`}>Next <ChevronRight className="h-8 w-8" /></button>
            ) : (
              <button type="button" onClick={onClose} className={`${big} min-h-20 bg-primary text-2xl text-primary-foreground`}>All done</button>
            )}
          </div>
        </>
      )}
    </div>
  );
}
