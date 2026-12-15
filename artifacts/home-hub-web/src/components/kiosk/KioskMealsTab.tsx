// The Meals tab: the week's meals (school lunch above them on school days), guided cooking on tap.

import { ChefHat } from "lucide-react";
import { isSchoolDay } from "@/components/kiosk/KioskLunch";
import { MealsLunchStrip, mealsTabLunch } from "@/components/kiosk/KioskMealsLunch";
import type { KioskMeal, KioskSummary } from "./kioskTypes";
import { addDays, GLASS, useHeight } from "./kioskLayout";

const MEAL_ORDER = ["breakfast", "lunch", "dinner"];
// Meal plans store 0 = Sunday; the screen lists weeks starting Monday.
const WEEK_DAY_ORDER = [1, 2, 3, 4, 5, 6, 0];

const CLAMP = ["line-clamp-1", "line-clamp-1", "line-clamp-2", "line-clamp-3"];

/**
 * How the week's meals fit the height they have: how many lines each meal
 * gets (never a line cut in half), and on a very short wide window, dinner
 * only rather than three slivers.
 */
function mealsFit(height: number, wide: boolean): { types: string[]; lines: number } {
  if (height <= 0) return { types: MEAL_ORDER, lines: 2 };
  if (wide) {
    // Panel and day padding, the day's name, then per meal: its label and ~25 px lines, 8 px apart.
    const inner = height - 76;
    const perMeal = Math.floor(((inner - 24) / 3 - 16) / 25);
    if (perMeal >= 1) return { types: MEAL_ORDER, lines: Math.min(3, perMeal) };
    return { types: ["dinner"], lines: Math.max(1, Math.min(3, Math.floor((inner - 24) / 25))) };
  }
  // Header row and padding, then seven rows 6 px apart, ~28 px a line.
  const row = (height - 52 - 36) / 7;
  return { types: MEAL_ORDER, lines: row >= 56 ? 2 : 1 };
}

/** A meal with recipe steps opens guided cooking; the rest are plain text. */
function MealName({ meal, className, onCook }: { meal: KioskMeal | undefined; className: string; onCook: (meal: KioskMeal) => void }) {
  if (!meal) return <span className={`${className} text-muted-foreground/70`}>—</span>;
  if (!meal.hasRecipe) return <span className={className}>{meal.meal}</span>;
  // The clamp sits on the inner text (a `block` button would override its
  // display and let a long name wrap past its fixed row), and the button's
  // py-3/-my-3 makes the tap area 24 px taller than the text without moving it.
  return (
    <button type="button" onClick={() => onCook(meal)} aria-label={`Cook ${meal.meal}`} className="-my-3 block w-full min-w-0 rounded-lg py-3 text-left active:bg-primary/10">
      <span className={`${className} font-medium text-primary underline decoration-primary/40 decoration-2 underline-offset-4`}>
        <ChefHat className="mr-1.5 inline h-[1em] w-[1em] align-[-0.125em]" />{meal.meal}
      </span>
    </button>
  );
}

/** The week's meals, with school lunch above them on school days (components/kiosk/KioskMealsLunch.tsx). */
export function MealsTab({ summary, wide, now, onCook }: { summary: KioskSummary; wide: boolean; now: Date; onCook: (meal: KioskMeal) => void }) {
  const lunch = mealsTabLunch(summary.school, summary.today, addDays(summary.today, 1), now, date => isSchoolDay(date, summary.calendar.events, summary.school));
  if (!lunch) return <MealsWeek summary={summary} wide={wide} onCook={onCook} />;
  return (
    <div className="flex h-full flex-col gap-3">
      <MealsLunchStrip lunch={lunch} glass={GLASS} />
      <div className="min-h-0 flex-1"><MealsWeek summary={summary} wide={wide} onCook={onCook} /></div>
    </div>
  );
}

function MealsWeek({ summary, wide, onCook }: { summary: KioskSummary; wide: boolean; onCook: (meal: KioskMeal) => void }) {
  const todayDow = new Date(`${summary.today}T12:00:00`).getDay();
  const [ref, height] = useHeight<HTMLElement>();
  const { types, lines } = mealsFit(height, wide);
  // A wide screen has room across, not down: one column per day.
  if (wide) {
    return (
      <section ref={ref} className={`grid h-full grid-cols-7 gap-2 rounded-[1.75rem] p-3 ${GLASS}`}>
        {WEEK_DAY_ORDER.map((dow, index) => {
          const date = addDays(summary.weekStart, index);
          const isToday = dow === todayDow;
          return (
            <div key={dow} className={`flex min-h-0 min-w-0 flex-col gap-2 rounded-2xl p-3 ${isToday ? "bg-primary/12 ring-1 ring-primary/35" : "odd:bg-muted/40"}`}>
              <p className="text-lg font-semibold leading-tight">
                {new Date(`${date}T12:00:00`).toLocaleDateString(undefined, { weekday: "short" })}
                {isToday && <span className="ml-2 text-xs font-semibold uppercase tracking-wide text-primary">Today</span>}
              </p>
              {types.map(type => {
                const meal = summary.meals.find(item => item.dayOfWeek === dow && item.mealType === type);
                return (
                  <div key={type} className="min-h-0 flex-1 overflow-hidden">
                    <p className="text-xs font-semibold uppercase tracking-[0.12em] text-muted-foreground">{type}</p>
                    <MealName meal={meal} onCook={onCook} className={`${CLAMP[lines]} text-lg leading-snug`} />
                  </div>
                );
              })}
            </div>
          );
        })}
      </section>
    );
  }
  return (
    <section ref={ref} className={`flex h-full flex-col rounded-[1.75rem] px-5 py-3 ${GLASS}`}>
      <div className="grid shrink-0 grid-cols-[7.5rem_repeat(3,minmax(0,1fr))] gap-3 px-3 pb-2 text-xs font-semibold uppercase tracking-[0.14em] text-muted-foreground">
        <span />
        {MEAL_ORDER.map(type => <span key={type}>{type}</span>)}
      </div>
      <ul className="grid min-h-0 flex-1 grid-rows-7 gap-1.5">
        {WEEK_DAY_ORDER.map((dow, index) => {
          const date = addDays(summary.weekStart, index);
          const isToday = dow === todayDow;
          return (
            <li key={dow} className={`grid min-h-0 grid-cols-[7.5rem_repeat(3,minmax(0,1fr))] items-center gap-3 rounded-2xl px-3 ${isToday ? "bg-primary/12 ring-1 ring-primary/35" : "odd:bg-muted/40"}`}>
              <span className="text-lg font-semibold leading-tight">
                {new Date(`${date}T12:00:00`).toLocaleDateString(undefined, { weekday: "short" })}
                {isToday && <span className="block text-xs font-semibold uppercase tracking-wide text-primary">Today</span>}
              </span>
              {MEAL_ORDER.map(type => {
                const meal = summary.meals.find(item => item.dayOfWeek === dow && item.mealType === type);
                return (
                  <MealName key={type} meal={meal} onCook={onCook} className={`${CLAMP[lines]} text-lg leading-snug`} />
                );
              })}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
