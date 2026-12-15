// The Meals tab: the week's meals, guided cooking on tap. Each day shows only the meals it has
// (lib/kioskMealsWeek.ts): planned ones, and on school days the school breakfast and lunch menus
// where nothing is planned. An empty day is one calm line; days already gone stay, dimmed.

import { ChefHat, School } from "lucide-react";
import { isSchoolDay } from "@/components/kiosk/KioskLunch";
import { mealsWeek, type MealDay, type MealRow } from "@/lib/kioskMealsWeek";
import type { KioskMeal, KioskSummary } from "./kioskTypes";
import { GLASS, useHeight } from "./kioskLayout";

const CLAMP = ["line-clamp-1", "line-clamp-1", "line-clamp-2", "line-clamp-3"];
const TYPE_LABEL = { breakfast: "Breakfast", lunch: "Lunch", dinner: "Dinner" } as const;

/** Lines each meal name gets in a day column, so the busiest day still fits (never a line cut in half). */
function columnLines(height: number, busiest: number): number {
  if (height <= 0 || busiest === 0) return 2;
  // Panel and day padding and the day's name (~76 px), then per row: its 16 px label, 25 px lines, 8 px apart.
  const perRow = Math.floor(((height - 76) / busiest - 16 - 8) / 25);
  return Math.max(1, Math.min(3, perRow));
}

/** A planned meal with recipe steps opens guided cooking; the rest are plain text. */
function MealText({ row, className, onCook }: { row: MealRow<KioskMeal>; className: string; onCook: (meal: KioskMeal) => void }) {
  if (row.source === "school") return <span className={className}>{row.text}</span>;
  const meal = row.meal;
  if (!meal.hasRecipe) return <span className={className}>{meal.meal}</span>;
  // The clamp sits on the inner text (a `block` button would override its display and let a long name wrap
  // past its row), and the button's py-3/-my-3 makes the tap area 24 px taller than the text without moving it.
  return (
    <button type="button" onClick={() => onCook(meal)} aria-label={`Cook ${meal.meal}`} className="-my-3 block w-full min-w-0 rounded-lg py-3 text-left active:bg-primary/10">
      <span className={`${className} font-medium text-primary underline decoration-primary/40 decoration-2 underline-offset-4`}>
        <ChefHat className="mr-1.5 inline h-[1em] w-[1em] align-[-0.125em]" />{meal.meal}
      </span>
    </button>
  );
}

/** "Lunch", or for a school menu "School lunch" ("School lunch · Holden" when the kids' menus differ). */
function RowLabel({ row }: { row: MealRow<KioskMeal> }) {
  return (
    <p className="flex min-w-0 items-center gap-1.5 truncate text-xs font-semibold uppercase leading-4 tracking-[0.12em] text-muted-foreground">
      {row.source === "school" && <School aria-hidden className="h-3.5 w-3.5 shrink-0" />}
      <span className="truncate">{row.source === "school" ? `School ${row.type}${row.label ? ` · ${row.label}` : ""}` : TYPE_LABEL[row.type]}</span>
    </p>
  );
}

function dayName(date: string): string {
  return new Date(`${date}T12:00:00`).toLocaleDateString(undefined, { weekday: "short" });
}

const dayTone = (day: MealDay<KioskMeal>) => day.isToday ? "bg-primary/12 ring-1 ring-primary/35" : day.past ? "opacity-55" : "odd:bg-muted/40";

export function MealsTab({ summary, wide, onCook }: { summary: KioskSummary; wide: boolean; now?: Date; onCook: (meal: KioskMeal) => void }) {
  const days = mealsWeek({
    weekStart: summary.weekStart, today: summary.today, meals: summary.meals,
    isSchoolDay: date => isSchoolDay(date, summary.calendar.events, summary.school),
    menuWeek: summary.school?.menuWeek,
  });
  const [ref, height] = useHeight<HTMLElement>();
  // A wide screen has room across, not down: one column per day.
  if (wide) {
    const lines = columnLines(height, Math.max(0, ...days.map(day => day.rows.length)));
    return (
      <section ref={ref} className={`grid h-full grid-cols-7 gap-2 rounded-[1.75rem] p-3 ${GLASS}`}>
        {days.map(day => (
          <div key={day.date} className={`flex min-h-0 min-w-0 flex-col gap-2 overflow-hidden rounded-2xl p-3 ${dayTone(day)}`}>
            <p className="text-lg font-semibold leading-tight">
              {dayName(day.date)}
              {day.isToday && <span className="ml-2 text-xs font-semibold uppercase tracking-wide text-primary">Today</span>}
            </p>
            {day.rows.length === 0
              ? <p className="text-base text-muted-foreground">Nothing planned</p>
              : day.rows.map(row => (
                <div key={row.key} className="min-w-0 shrink-0">
                  <RowLabel row={row} />
                  <MealText row={row} onCook={onCook} className={`${CLAMP[lines]} text-lg leading-snug`} />
                </div>
              ))}
          </div>
        ))}
      </section>
    );
  }
  // Tall: a row per day, its meals side by side (as many as it has), one line each.
  return (
    <section ref={ref} className={`flex h-full flex-col rounded-[1.75rem] px-5 py-3 ${GLASS}`}>
      <ul className="grid min-h-0 flex-1 grid-rows-7 gap-1.5">
        {days.map(day => (
          <li key={day.date} className={`grid min-h-0 grid-cols-[6.5rem_minmax(0,1fr)] items-center gap-3 rounded-2xl px-3 ${dayTone(day)}`}>
            <span className="text-lg font-semibold leading-tight">
              {dayName(day.date)}
              {day.isToday && <span className="block text-xs font-semibold uppercase tracking-wide text-primary">Today</span>}
            </span>
            {day.rows.length === 0
              ? <span className="text-base text-muted-foreground">Nothing planned</span>
              : (
                <span className="grid min-w-0 gap-3" style={{ gridTemplateColumns: `repeat(${Math.min(day.rows.length, 4)}, minmax(0, 1fr))` }}>
                  {day.rows.slice(0, 4).map(row => (
                    <span key={row.key} className="block min-w-0">
                      <RowLabel row={row} />
                      <MealText row={row} onCook={onCook} className="line-clamp-1 text-lg leading-snug" />
                    </span>
                  ))}
                </span>
              )}
          </li>
        ))}
      </ul>
    </section>
  );
}
