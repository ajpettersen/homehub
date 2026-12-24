// The Meals tab: the week's meals, guided cooking on tap. Each day shows only the meals it has
// (lib/kioskMealsWeek.ts): planned ones, and on school days the school breakfast menu where no
// breakfast is planned. An empty day is one calm line; days already gone stay, dimmed.

import { useLayoutEffect, useRef, useState } from "react";
import { FitBlock, FitText } from "./KioskFitText";
import { ChefHat, School, UtensilsCrossed } from "lucide-react";
import { isSchoolDay } from "@/components/kiosk/kioskSchool";
import { mealsWeek, type MealDay, type MealRow } from "@/lib/kioskMealsWeek";
import type { KioskMeal, KioskSummary } from "./kioskTypes";
import { Card, Empty, GLASS } from "./kioskLayout";
import { nextStep } from "./kioskTextFit";
import { useBoxSize, useFontsReady, useSharedStep } from "./useTextFit";

const CLAMP = ["line-clamp-1", "line-clamp-1", "line-clamp-2", "line-clamp-3", "line-clamp-4", "line-clamp-5", "line-clamp-6"];
/**
 * The portrait week's type: 20 px, a pixel smaller each step down to 14 px (step 6), line height 1.3, until every
 * day's meals fit its row; the whole week wears the smallest step any day needed. Labels are 16 px.
 */
const ROW_TYPE = { max: 20, smallest: 6, line: 1.3, label: 16, air: 8 } as const;
const TYPE_LABEL = { breakfast: "Breakfast", lunch: "Lunch", dinner: "Dinner" } as const;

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
    <p className="flex min-w-0 items-center gap-1.5 text-xs font-semibold uppercase leading-4 tracking-[0.12em] text-muted-foreground">
      {row.source === "school" && <School aria-hidden className="h-3.5 w-3.5 shrink-0" />}
      <FitText min={0.85}>{row.source === "school" ? `School ${row.type}${row.label ? ` · ${row.label}` : ""}` : TYPE_LABEL[row.type]}</FitText>
    </p>
  );
}

function dayName(date: string): string {
  return new Date(`${date}T12:00:00`).toLocaleDateString(undefined, { weekday: "short" });
}

const dayTone = (day: MealDay<KioskMeal>) => day.isToday ? "bg-primary/12 ring-1 ring-primary/35" : day.past ? "opacity-55" : "odd:bg-muted/40";

/**
 * One day's meals across its row (the portrait week, at least three columns so the days line up): they wrap,
 * and the week's type steps down a pixel at a time until every day's meals fit their rows, never "…" first
 * (owner, 2026-12-17). Only a meal still too long at 14 px ends in "…", on as many lines as the row holds.
 * Measured on the meals' own box, not a scroll height: a recipe's button reaches 12 px past its words for a
 * bigger tap, which isn't room the words need.
 */
function DayMeals({ day, level, onNeed, onCook }: {
  day: MealDay<KioskMeal>; level: number; onNeed: (date: string, need: number) => void; onCook: (meal: KioskMeal) => void;
}) {
  const [box, size] = useBoxSize<HTMLDivElement>();
  const meals = useRef<HTMLSpanElement>(null);
  const fonts = useFontsReady();
  const rows = day.rows.slice(0, 4);
  const room = size.height - ROW_TYPE.air;
  const px = ROW_TYPE.max - level;
  const content = `${rows.map(row => row.key + (row.source === "school" ? row.text : row.meal.meal)).join("|")}|${size.width}x${size.height}|${fonts}`;
  // What this day asked for (kept while its words and row stay the same), and, at the smallest step, whether it
  // still doesn't fit (then each meal is clamped to the lines the row holds).
  const [asked, setAsked] = useState({ content, need: 0, over: false });
  const need = asked.content === content ? asked.need : 0;
  const over = asked.content === content && asked.over && level >= ROW_TYPE.smallest;
  useLayoutEffect(() => {
    const element = meals.current;
    if (!element || room <= 0 || over) return;
    const fits = element.offsetHeight <= room + 0.5;
    const next = nextStep(need, level, fits, ROW_TYPE.smallest);
    const stillOver = !fits && level >= ROW_TYPE.smallest;
    if (next !== need || stillOver || asked.content !== content) setAsked({ content, need: next, over: stillOver });
  });
  useLayoutEffect(() => onNeed(day.date, need), [day.date, need, onNeed]);
  const clamp = over ? Math.max(1, Math.floor((room - ROW_TYPE.label) / (px * ROW_TYPE.line))) : 0;
  return (
    <div ref={box} className="flex min-h-0 min-w-0 flex-col justify-center self-stretch overflow-hidden">
      <span ref={meals} className="grid min-w-0 gap-3" style={{ gridTemplateColumns: `repeat(${Math.max(3, rows.length)}, minmax(0, 1fr))`, fontSize: px, lineHeight: ROW_TYPE.line }}>
        {rows.map(row => (
          <span key={row.key} className="block min-w-0 break-words">
            <RowLabel row={row} />
            <MealText row={row} onCook={onCook} className={clamp ? CLAMP[Math.min(clamp, CLAMP.length - 1)] : "block"} />
          </span>
        ))}
      </span>
    </div>
  );
}

export function MealsTab({ summary, wide, onCook }: { summary: KioskSummary; wide: boolean; now?: Date; onCook: (meal: KioskMeal) => void }) {
  const days = mealsWeek({
    weekStart: summary.weekStart, today: summary.today, meals: summary.meals,
    isSchoolDay: date => isSchoolDay(date, summary.calendar.events, summary.school),
    menuWeek: summary.school?.menuWeek,
  });
  // The portrait week's shared type step (DayMeals), over the days that have meals.
  const [level, reportNeed] = useSharedStep(0, days.filter(day => day.rows.length > 0).map(day => day.date));
  // A week with nothing at all: one calm card, not seven columns of "Nothing planned".
  if (days.every(day => day.rows.length === 0)) {
    return <div className="h-full min-h-0"><Card title="Meals" Icon={UtensilsCrossed}><Empty>No meals planned this week.</Empty></Card></div>;
  }
  // A wide screen has room across, not down: one column per day.
  if (wide) {
    return (
      <div className="h-full min-h-0">
      <section className={`grid h-full grid-cols-7 gap-2 rounded-[1.75rem] p-3 ${GLASS}`}>
        {days.map(day => (
          <div key={day.date} className={`flex min-h-0 min-w-0 flex-col gap-2 overflow-hidden rounded-2xl p-3 ${dayTone(day)}`}>
            <p className="text-xl font-semibold leading-tight">
              {dayName(day.date)}
              {day.isToday && <span className="ml-2 text-xs font-semibold uppercase tracking-wide text-primary">Today</span>}
            </p>
            {day.rows.length === 0
              ? <p className="text-lg text-muted-foreground">Nothing planned</p>
              : (
                // The day's whole meals: they wrap, and the day's type gets smaller (20px down to 14px) until every
                // one fits its column, never "…" (owner, 2026-12-17).
                <FitBlock className="min-h-0 flex-1" max={20} min={14} lineHeight={1.35}
                  contentKey={day.rows.map(row => row.key + (row.source === "school" ? row.text : row.meal.meal)).join("|")}>
                  <div className="flex flex-col gap-2">
                    {day.rows.map(row => (
                      <div key={row.key} className="min-w-0">
                        <RowLabel row={row} />
                        <MealText row={row} onCook={onCook} className="block" />
                      </div>
                    ))}
                  </div>
                </FitBlock>
              )}
          </div>
        ))}
      </section>
      </div>
    );
  }
  // Tall: a row per day, its meals side by side (DayMeals).
  return (
    <div className="h-full min-h-0">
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
              : <DayMeals day={day} level={level} onNeed={reportNeed} onCook={onCook} />}
          </li>
        ))}
      </ul>
    </section>
    </div>
  );
}
