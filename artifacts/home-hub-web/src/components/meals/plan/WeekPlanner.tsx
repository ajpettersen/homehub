import { addDays, format } from "date-fns";
import { ChevronLeft, ChevronRight, Maximize2, MessageSquareText, Plus } from "lucide-react";
import type { MealPlanEntry } from "@workspace/api-client-react";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DAYS, DAY_SHORT, MEAL_SLOTS, SLOT_ACCENT, SLOT_LABEL, dayIndexToApi, type MealSlot } from "./mealPlan";

type Handlers = {
  onAdd: (dayIndex: number, slot: MealSlot) => void;
  onOpenMeal: (meal: MealPlanEntry) => void;
  onOpenDay: (dayIndex: number) => void;
};

function mealFor(meals: MealPlanEntry[] | undefined, dayIndex: number, slot: MealSlot) {
  const apiDay = dayIndexToApi(dayIndex);
  return meals?.find(m => m.dayOfWeek === apiDay && m.mealType === slot);
}

/**
 * The week. Laptop and wider: a real grid, days across and meals down, so the
 * whole week fits on one screen. Phones and tablets: one compact card per day (two across on tablets). Every meal
 * opens big; every day opens big.
 */
export function WeekPlanner({ monday, meals, loading, ...handlers }: { monday: Date; meals: MealPlanEntry[] | undefined; loading: boolean } & Handlers) {
  const today = format(new Date(), "yyyy-MM-dd");
  const days = DAYS.map((day, index) => {
    const date = addDays(monday, index);
    return { day, index, date, isToday: format(date, "yyyy-MM-dd") === today };
  });

  return (
    <>
      {/* Grid: lg and up (the sidebar leaves too little room below that) */}
      <div className="hidden lg:block" data-testid="week-grid">
        <div className="grid grid-cols-[4.75rem_repeat(7,minmax(0,1fr))] gap-1.5 xl:gap-2">
          <div />
          {days.map(({ day, index, date, isToday }) => (
            <button
              key={day}
              type="button"
              onClick={() => handlers.onOpenDay(index)}
              aria-label={`Open ${day}, ${format(date, "MMMM d")}`}
              className={`group flex min-h-12 flex-col items-center justify-center rounded-xl border px-1 py-1.5 transition-colors ${isToday ? "border-primary/40 bg-primary/10 text-primary" : "border-transparent hover:border-border hover:bg-muted/50"}`}
            >
              <span className="flex items-center gap-1 text-sm font-bold">{DAY_SHORT[index]}<Maximize2 className="h-3 w-3 opacity-0 transition-opacity group-hover:opacity-60" aria-hidden /></span>
              <span className="text-xs font-medium text-muted-foreground">{format(date, "MMM d")}</span>
            </button>
          ))}
          {MEAL_SLOTS.map(slot => (
            <SlotRow key={slot} slot={slot} days={days} meals={meals} loading={loading} handlers={handlers} />
          ))}
        </div>
      </div>

      {/* Phones */}
      <div className="grid gap-2 sm:grid-cols-2 lg:hidden" data-testid="week-list">
        {days.map(({ day, index, date, isToday }) => (
          <section key={day} className={`rounded-2xl border bg-card p-3 ${isToday ? "border-primary/40 shadow-sm" : "border-border/60"}`}>
            <button type="button" onClick={() => handlers.onOpenDay(index)} className="mb-1.5 flex min-h-9 w-full items-center justify-between text-left">
              <span className={`font-bold ${isToday ? "text-primary" : "text-foreground"}`}>{day}{isToday && <span className="ml-2 rounded-md bg-primary/10 px-1.5 py-0.5 text-[11px]">Today</span>}</span>
              <span className="flex items-center gap-1 text-xs font-medium text-muted-foreground">{format(date, "MMM d")}<ChevronRight className="h-4 w-4" /></span>
            </button>
            {loading ? (
              <div className="h-16 animate-pulse rounded-xl bg-muted" />
            ) : (
              <ul className="divide-y divide-border/50">
                {MEAL_SLOTS.map(slot => {
                  const meal = mealFor(meals, index, slot);
                  if (!meal && slot === "snack") return null;
                  return (
                    <li key={slot}>
                      <button
                        type="button"
                        onClick={() => (meal ? handlers.onOpenMeal(meal) : handlers.onAdd(index, slot))}
                        className="flex min-h-11 w-full items-center gap-3 py-1.5 text-left"
                      >
                        <span className="w-[4.5rem] shrink-0 text-[11px] font-bold uppercase tracking-wider text-muted-foreground">{SLOT_LABEL[slot]}</span>
                        {meal ? (
                          <span className="min-w-0 flex-1 truncate text-sm font-semibold">{meal.meal}</span>
                        ) : (
                          <span className="flex flex-1 items-center gap-1 text-sm text-muted-foreground/80"><Plus className="h-3.5 w-3.5" />Add</span>
                        )}
                        {meal?.notes && <MessageSquareText className="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-label="Has notes" />}
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>
        ))}
      </div>
    </>
  );
}

function SlotRow({ slot, days, meals, loading, handlers }: {
  slot: MealSlot;
  days: Array<{ day: string; index: number; date: Date; isToday: boolean }>;
  meals: MealPlanEntry[] | undefined;
  loading: boolean;
  handlers: Handlers;
}) {
  const tall = slot === "snack" ? "min-h-[3.25rem]" : "min-h-[5.5rem] xl:min-h-[6.5rem]";
  return (
    <>
      <div className="flex items-center text-[11px] font-bold uppercase tracking-wider text-muted-foreground">{SLOT_LABEL[slot]}</div>
      {days.map(({ day, index, isToday }) => {
        const meal = mealFor(meals, index, slot);
        if (loading) return <div key={day} className={`${tall} animate-pulse rounded-xl bg-muted`} />;
        if (!meal) {
          return (
            <button
              key={day}
              type="button"
              onClick={() => handlers.onAdd(index, slot)}
              aria-label={`Add ${SLOT_LABEL[slot].toLowerCase()} for ${day}`}
              className={`${tall} group flex items-center justify-center rounded-xl border border-dashed ${isToday ? "border-primary/30" : "border-border/60"} text-muted-foreground/60 transition-colors hover:border-primary/50 hover:bg-primary/5 hover:text-primary`}
            >
              <Plus className="h-4 w-4" />
            </button>
          );
        }
        return (
          <button
            key={day}
            type="button"
            onClick={() => handlers.onOpenMeal(meal)}
            title={meal.meal}
            className={`${tall} flex flex-col items-start justify-between gap-1 rounded-xl border p-2 text-left transition-shadow hover:shadow-md ${SLOT_ACCENT[slot]}`}
          >
            <span className={`${slot === "snack" ? "line-clamp-2" : "line-clamp-3"} [overflow-wrap:anywhere] text-[13px] font-semibold leading-snug text-foreground xl:text-sm`}>{meal.meal}</span>
            {meal.notes && (
              <span className="flex max-w-full items-center gap-1 text-[11px] text-muted-foreground">
                <MessageSquareText className="h-3 w-3 shrink-0" aria-hidden /><span className="truncate">{meal.notes}</span>
              </span>
            )}
          </button>
        );
      })}
    </>
  );
}

/** One day, big: every meal with its whole name and notes. Arrows walk the week. */
export function DayDialog({ dayIndex, monday, meals, onClose, onChangeDay, ...handlers }: {
  dayIndex: number | null;
  monday: Date;
  meals: MealPlanEntry[] | undefined;
  onClose: () => void;
  onChangeDay: (dayIndex: number) => void;
} & Handlers) {
  const open = dayIndex !== null;
  const index = dayIndex ?? 0;
  const date = addDays(monday, index);
  return (
    <Dialog open={open} onOpenChange={value => { if (!value) onClose(); }}>
      <DialogContent className="gap-4 sm:max-w-2xl" data-testid="day-view">
        <DialogHeader className="pr-10 text-left">
          <div className="flex items-center gap-2">
            <button type="button" aria-label="Previous day" disabled={index === 0} onClick={() => onChangeDay(index - 1)} className="flex h-10 w-10 items-center justify-center rounded-xl border border-border disabled:opacity-30">
              <ChevronLeft className="h-5 w-5" />
            </button>
            <div className="min-w-0 flex-1 text-center">
              <DialogTitle className="text-2xl">{DAYS[index]}</DialogTitle>
              <p className="text-sm text-muted-foreground">{format(date, "MMMM d")}</p>
            </div>
            <button type="button" aria-label="Next day" disabled={index === 6} onClick={() => onChangeDay(index + 1)} className="flex h-10 w-10 items-center justify-center rounded-xl border border-border disabled:opacity-30">
              <ChevronRight className="h-5 w-5" />
            </button>
          </div>
        </DialogHeader>
        <div className="grid gap-2 sm:grid-cols-2">
          {MEAL_SLOTS.map(slot => {
            const meal = mealFor(meals, index, slot);
            return meal ? (
              <button key={slot} type="button" onClick={() => handlers.onOpenMeal(meal)} className={`flex min-h-[7rem] flex-col items-start gap-1.5 rounded-2xl border p-4 text-left hover:shadow-md ${SLOT_ACCENT[slot]}`}>
                <span className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground">{SLOT_LABEL[slot]}</span>
                <span className="break-words text-lg font-semibold leading-snug">{meal.meal}</span>
                {meal.notes && <span className="whitespace-pre-wrap break-words text-sm text-muted-foreground">{meal.notes}</span>}
              </button>
            ) : (
              <button key={slot} type="button" onClick={() => handlers.onAdd(index, slot)} className="flex min-h-[7rem] flex-col items-start justify-center gap-1 rounded-2xl border border-dashed border-border p-4 text-left text-muted-foreground hover:border-primary/50 hover:bg-primary/5 hover:text-primary">
                <span className="text-[11px] font-bold uppercase tracking-wider">{SLOT_LABEL[slot]}</span>
                <span className="flex items-center gap-1 font-semibold"><Plus className="h-4 w-4" /> Add {SLOT_LABEL[slot].toLowerCase()}</span>
              </button>
            );
          })}
        </div>
      </DialogContent>
    </Dialog>
  );
}
