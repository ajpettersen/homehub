// The Meals tab: the week's meals, guided cooking on tap. Each day shows only the meals it has
// (lib/kioskMealsWeek.ts): planned ones, and on school days the school breakfast menu where no
// breakfast is planned. An empty day is one calm line; days already gone stay, dimmed.

import { ChefHat, School, UtensilsCrossed } from "lucide-react";
import { isSchoolDay } from "@/components/kiosk/kioskSchool";
import { mealsWeek, type MealDay, type MealRow } from "@/lib/kioskMealsWeek";
import type { KioskMeal, KioskSummary } from "./kioskTypes";
import { Card, Empty, GLASS, useHeight } from "./kioskLayout";

const CLAMP = ["line-clamp-1", "line-clamp-1", "line-clamp-2", "line-clamp-3", "line-clamp-4", "line-clamp-5", "line-clamp-6"];
const TYPE_LABEL = { breakfast: "Breakfast", lunch: "Lunch", dinner: "Dinner" } as const;

/**
 * Type and lines for each meal name in a day column, so the busiest day still fits (never a line cut in
 * half): the bigger type with up to six lines when the columns have the room (most weeks), else the
 * smaller with up to three.
 */
function columnFit(height: number, busiest: number): { lines: number; text: string } {
  if (height <= 0 || busiest === 0) return { lines: 2, text: "text-lg leading-snug" };
  // Panel and day padding and the day's name (~84 px), then per row: its 16 px label and 8 px gap, then its lines.
  const perRow = (height - 84) / busiest - 16 - 8;
  const big = Math.floor(perRow / 28);
  if (big >= 3) return { lines: Math.min(6, big), text: "text-xl leading-7" };
  return { lines: Math.max(1, Math.min(3, Math.floor(perRow / 25))), text: "text-lg leading-snug" };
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

/** "Lunch", or for a school menu "School breakfast" ("School breakfast · Holden" when the kids' menus differ). */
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
  // Measured on a wrapper that every branch shares, so a week that starts empty still measures once meals arrive.
  const [ref, height] = useHeight<HTMLDivElement>();
  // A week with nothing at all: one calm card, not seven columns of "Nothing planned".
  if (days.every(day => day.rows.length === 0)) {
    return <div ref={ref} className="h-full min-h-0"><Card title="Meals" Icon={UtensilsCrossed}><Empty>No meals planned this week.</Empty></Card></div>;
  }
  // A wide screen has room across, not down: one column per day.
  if (wide) {
    const fit = columnFit(height, Math.max(0, ...days.map(day => day.rows.length)));
    return (
      <div ref={ref} className="h-full min-h-0">
      <section className={`grid h-full grid-cols-7 gap-2 rounded-[1.75rem] p-3 ${GLASS}`}>
        {days.map(day => (
          <div key={day.date} className={`flex min-h-0 min-w-0 flex-col gap-2 overflow-hidden rounded-2xl p-3 ${dayTone(day)}`}>
            <p className="text-xl font-semibold leading-tight">
              {dayName(day.date)}
              {day.isToday && <span className="ml-2 text-xs font-semibold uppercase tracking-wide text-primary">Today</span>}
            </p>
            {day.rows.length === 0
              ? <p className="text-lg text-muted-foreground">Nothing planned</p>
              : day.rows.map(row => (
                <div key={row.key} className="min-w-0 shrink-0">
                  <RowLabel row={row} />
                  <MealText row={row} onCook={onCook} className={`${CLAMP[fit.lines]} ${fit.text}`} />
                </div>
              ))}
          </div>
        ))}
      </section>
      </div>
    );
  }
  // Tall: a row per day, its meals side by side (at least three columns, so the days line up), on as many lines as the row has room for
  // (panel padding 24 px, 6 px between rows; per meal its 16 px label, then 28 px lines with a little air).
  const rowHeight = (height - 24 - 6 * 6) / 7;
  const rowLines = height > 0 ? Math.max(1, Math.min(3, Math.floor((rowHeight - 16 - 16) / 28))) : 1;
  const rowText = rowLines >= 2 ? "text-xl leading-7" : "text-lg leading-snug";
  return (
    <div ref={ref} className="h-full min-h-0">
    <section className={`flex h-full flex-col rounded-[1.75rem] px-5 py-3 ${GLASS}`}>
      <ul className="grid min-h-0 flex-1 grid-rows-7 gap-1.5">
        {days.map(day => (
          <li key={day.date} className={`grid min-h-0 grid-cols-[6.5rem_minmax(0,1fr)] items-center gap-3 rounded-2xl px-3 ${dayTone(day)}`}>
            <span className="text-lg font-semibold leading-tight">
              {dayName(day.date)}
              {day.isToday && <span className="block text-xs font-semibold uppercase tracking-wide text-primary">Today</span>}
            </span>
            {day.rows.length === 0
              ? <span className="text-lg text-muted-foreground">Nothing planned</span>
              : (
                <span className="grid min-w-0 gap-3" style={{ gridTemplateColumns: `repeat(${Math.max(3, Math.min(day.rows.length, 4))}, minmax(0, 1fr))` }}>
                  {day.rows.slice(0, 4).map(row => (
                    <span key={row.key} className="block min-w-0">
                      <RowLabel row={row} />
                      <MealText row={row} onCook={onCook} className={`${CLAMP[rowLines]} ${rowText}`} />
                    </span>
                  ))}
                </span>
              )}
          </li>
        ))}
      </ul>
    </section>
    </div>
  );
}
