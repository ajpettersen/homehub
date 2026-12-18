import { FitText } from "./KioskFitText";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { ChefHat, ChevronLeft, ChevronRight, List, Loader2, Mic, Square, Timer, Volume2, X } from "lucide-react";
import { ingredientView } from "@/lib/ingredients";
import { speakOnDevice, stopSpeaking } from "@/lib/kioskAudio";
import { useStoredSwitch } from "@/lib/stepSpeech";
import { TimerStrip, type KioskTimer } from "./KioskTimers";
import { cookingTimerLabel } from "./cookingTimerLabel";

/**
 * Guided cooking on the wall screen: one step at a time in big type (the short,
 * plain version when the app has made one; the full text a tap away), Back
 * and Next, Read (the tablet's own voice, optionally on every Next), and a timer button for any time a step mentions ("simmer 10 minutes"),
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
  /** One short step per step (same order), made in the app; null if none yet. */
  shortSteps: string[] | null;
};

const SPEECH_OWNER = "cooking";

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
const STEP_MAX = 56;
const STEP_MIN = 18;

const ROW = 56;

export function KioskCooking({ mealId, mealName, timeZone, glass, timers, onStartTimer, onRemoveTimer, onOpenTimer, onTalk, onClose }: {
  mealId: string;
  mealName: string;
  timeZone: string;
  glass: string;
  timers: KioskTimer[];
  onStartTimer: (minutes: number, label: string) => void;
  onRemoveTimer: (id: string) => void;
  /** Tapping a running timer opens it big. */
  onOpenTimer: (id: string) => void;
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
  const [showFull, setShowFull] = useState(false);
  const [speaking, setSpeaking] = useState(false);
  const [autoRead, setAutoRead] = useStoredSwitch("kiosk-cooking-auto-read");
  const readCount = useRef(0);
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
  const short = recipe?.shortSteps?.length === steps.length ? recipe.shortSteps : null;
  const shownStep = (index: number) => (showFull || !short ? steps[index] : short[index]) ?? "";
  const text = shownStep(step);
  const hasShorter = !!short && short[step] !== steps[step];

  // Reading stops when cooking closes.
  useEffect(() => () => stopSpeaking(SPEECH_OWNER), []);
  const read = (index: number, full = showFull) => {
    const line = (full || !short ? steps[index] : short[index]) ?? "";
    if (!line) return;
    stopSpeaking(SPEECH_OWNER);
    const mine = ++readCount.current;
    setSpeaking(true);
    void speakOnDevice(`Step ${index + 1}. ${line}`, SPEECH_OWNER).finally(() => { if (readCount.current === mine) setSpeaking(false); });
  };
  const stopReading = () => { readCount.current++; stopSpeaking(SPEECH_OWNER); setSpeaking(false); };
  const go = (index: number) => {
    stopReading();
    setStep(index);
    setShowFull(false);
    if (autoRead) read(index, false);
  };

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
  }, [text, view, recipe, showFull]);

  useEffect(() => {
    if (!started) return;
    const timer = setTimeout(() => setStarted(null), 3_000);
    return () => clearTimeout(timer);
  }, [started]);

  // Times come from the full step, which is what the short one was made from.
  const times = stepTimes(steps[step] ?? "");
  const ingredients = recipe?.ingredients ?? [];
  const pages = Math.max(1, Math.ceil(ingredients.length / perPage));
  const shownIngredients = ingredients.slice(page * perPage, page * perPage + perPage);
  const big = "flex min-h-14 items-center justify-center gap-2 rounded-[1.5rem] px-5 text-lg font-semibold disabled:opacity-35";
  // Controls under the step: a little lower on short windows, so the step keeps the room.
  const control = "flex min-h-14 items-center gap-2 rounded-[1.5rem] text-lg font-semibold [@media(max-height:720px)]:min-h-14";

  return (
    <div className="absolute inset-0 z-40 flex flex-col gap-3 bg-background/95 p-4 backdrop-blur-xl" role="dialog" aria-label={`Cooking ${mealName}`}>
      <header className="flex shrink-0 items-center gap-3">
        <ChefHat className="h-6 w-6 shrink-0 text-primary" />
        <div className="min-w-0 flex-1">
          <FitText className="text-xl font-semibold" min={0.75}>{recipe?.meal ?? mealName}</FitText>
          {recipe && (
            <p className="text-base text-muted-foreground">
              {view === "steps" ? (steps.length ? `Step ${step + 1} of ${steps.length}` : "No steps yet") : `${ingredients.length} ingredients${recipe.servings ? ` · serves ${recipe.servings}` : ""}`}
              {/* Up here rather than beside the timer buttons, so it never re-wraps the controls (and resizes the step) for 3 seconds. */}
              <span role="status" className="font-semibold text-primary">{started ? ` · ${started}` : ""}</span>
            </p>
          )}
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

      <TimerStrip timers={timers} onRemove={onRemoveTimer} onOpen={onOpenTimer} glass={glass} />

      {!recipe ? (
        <div className="flex flex-1 items-center justify-center text-xl text-muted-foreground">
          {error ? error : <><Loader2 className="mr-3 h-6 w-6 animate-spin" /> Getting the recipe…</>}
        </div>
      ) : view === "ingredients" ? (
        <>
          <ul ref={listRef} className="flex min-h-0 flex-1 flex-col gap-2 overflow-hidden">
            {shownIngredients.map((item, index) => {
              const shown = ingredientView(item);
              return (
                <li key={`${item.name}-${index}`} style={{ height: ROW }} className={`flex shrink-0 items-center gap-4 rounded-2xl px-5 ${glass}`}>
                  <FitText className="min-w-0 flex-1 text-xl" min={0.7}>{shown.name}</FitText>
                  {shown.amount && <span className="shrink-0 text-xl font-semibold tabular-nums text-muted-foreground">{shown.amount}</span>}
                </li>
              );
            })}
          </ul>
          {pages > 1 && (
            <div className="grid shrink-0 grid-cols-[1fr_auto_1fr] items-center gap-3">
              <button type="button" disabled={page === 0} onClick={() => setPage(p => p - 1)} className={`${big} bg-card`}><ChevronLeft className="h-6 w-6" /> Back</button>
              <span className="text-lg font-semibold text-muted-foreground">{page + 1} / {pages}</span>
              <button type="button" disabled={page >= pages - 1} onClick={() => setPage(p => p + 1)} className={`${big} bg-card`}>Next <ChevronRight className="h-6 w-6" /></button>
            </div>
          )}
        </>
      ) : (
        <>
          <div className={`flex min-h-0 flex-1 flex-col overflow-hidden rounded-[1.75rem] p-6 [@media(max-height:720px)]:p-5 ${glass}`}>
            <div className="mb-5 h-2 shrink-0 [@media(max-height:720px)]:mb-3 overflow-hidden rounded-full bg-primary/15">
              <div className="h-full rounded-full bg-primary transition-all" style={{ width: `${steps.length ? ((step + 1) / steps.length) * 100 : 0}%` }} />
            </div>
            <div ref={fitRef} className="flex min-h-0 flex-1 flex-col justify-center overflow-hidden">
              <p ref={textRef} className="shrink-0 font-serif font-normal leading-snug break-words">{text || "This recipe has no steps yet."}</p>
            </div>
            {steps.length > 0 && (
              // One row for reading and timers, so a step with a timer doesn't
              // lose another row of text; the timers wrap under it only when
              // the screen is too narrow for both.
              <div className="mt-5 flex shrink-0 flex-wrap items-center gap-3 [@media(max-height:720px)]:mt-3">
                <div className="flex flex-wrap items-center gap-3">
                  <button
                    type="button"
                    onClick={() => (speaking ? stopReading() : read(step))}
                    className={`${control} border border-border bg-card px-6`}
                  >
                    {speaking ? <><Square className="h-6 w-6" /> Stop</> : <><Volume2 className="h-6 w-6" /> Read</>}
                  </button>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={autoRead}
                    onClick={() => setAutoRead(!autoRead)}
                    className={`${control} gap-3 border px-5 ${autoRead ? "border-primary bg-primary/10 text-primary" : "border-border bg-card text-muted-foreground"}`}
                  >
                    <span className={`relative h-7 w-12 shrink-0 rounded-full transition-colors ${autoRead ? "bg-primary" : "bg-muted-foreground/30"}`}>
                      <span className={`absolute top-1 h-5 w-5 rounded-full bg-white transition-all ${autoRead ? "left-6" : "left-1"}`} />
                    </span>
                    Read each step
                  </button>
                  {hasShorter && (
                    <button type="button" onClick={() => setShowFull(!showFull)} className={`${control} px-4 font-semibold text-primary underline decoration-primary/40 decoration-2 underline-offset-4`}>
                      {showFull ? "Short step" : "Full step"}
                    </button>
                  )}
                </div>
                {times.length > 0 && (
                  <div className="ml-auto flex flex-wrap items-center gap-3">
                    {times.map(minutes => {
                      const length = minutes >= 60 && minutes % 60 === 0 ? `${minutes / 60} hr` : `${minutes} min`;
                      return (
                        <button
                          key={minutes}
                          type="button"
                          aria-label={`Start ${length} timer`}
                          onClick={() => {
                            onStartTimer(minutes, cookingTimerLabel(recipe.meal || mealName, steps[step] ?? "", step + 1));
                            setStarted(`${minutes}-minute timer started`);
                          }}
                          className={`${control} bg-primary px-6 text-primary-foreground shadow-md shadow-primary/30`}
                        >
                          {/* "Start" only where there's room: on a 1024-wide tablet it would push two timers onto a row of their own. */}
                          <Timer className="h-6 w-6" /> <span><span className="[@media(max-width:1100px)]:hidden">Start </span>{length} timer</span>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            )}
          </div>
          <div className="grid shrink-0 grid-cols-2 gap-3">
            <button type="button" disabled={step === 0} onClick={() => go(step - 1)} className={`${big} min-h-16 [@media(max-height:720px)]:min-h-14 bg-card text-xl`}><ChevronLeft className="h-6 w-6" /> Back</button>
            {step < steps.length - 1 ? (
              <button type="button" onClick={() => go(step + 1)} className={`${big} min-h-16 [@media(max-height:720px)]:min-h-14 bg-primary text-xl text-primary-foreground`}>Next <ChevronRight className="h-6 w-6" /></button>
            ) : (
              <button type="button" onClick={onClose} className={`${big} min-h-16 [@media(max-height:720px)]:min-h-14 bg-primary text-xl text-primary-foreground`}>All done</button>
            )}
          </div>
        </>
      )}
    </div>
  );
}
