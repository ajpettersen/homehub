import { Sandwich } from "lucide-react";
import type { KioskSchool } from "./KioskLunch";

/**
 * "School lunch" on the wall screen's Meals tab: today's main dishes from each
 * kid's school (Nutrislice, Settings → Calendar & weather) until 1 PM, then
 * tomorrow's. Nothing on days without school lunch (weekends, days off,
 * nothing on the menu). One fixed-height line, truncated, so the week below
 * still fits without scrolling.
 */

/** After this, today's lunch is over and tomorrow's is the one worth knowing. */
const SWITCH_TO_TOMORROW_MINUTES = 13 * 60;
/** The strip's height in px (the week grid gets the rest). */
export const MEALS_LUNCH_HEIGHT = 60;

export interface MealsTabLunch { when: "today" | "tomorrow"; menus: Array<{ label: string; entrees: string[] }> }

/** What the strip shows now, or null for nothing. `schoolDay` is the same rule Home uses. */
export function mealsTabLunch(school: KioskSchool | null | undefined, today: string, tomorrow: string, now: Date, schoolDay: (date: string) => boolean): MealsTabLunch | null {
  if (!school || school.lunches.length === 0) return null;
  const when = now.getHours() * 60 + now.getMinutes() < SWITCH_TO_TOMORROW_MINUTES ? "today" as const : "tomorrow" as const;
  const date = when === "today" ? today : tomorrow;
  if (!schoolDay(date)) return null;
  const menus = school.lunches.flatMap(lunch => {
    const day = lunch.status !== "ok" ? null : lunch.today?.date === date ? lunch.today : lunch.tomorrow?.date === date ? lunch.tomorrow : null;
    return day && day.entrees.length > 0 ? [{ label: lunch.label, entrees: day.entrees }] : [];
  });
  return menus.length > 0 ? { when, menus } : null;
}

const either = (names: string[]) => names.length <= 1 ? names[0] ?? "" : `${names.slice(0, -1).join(", ")} or ${names[names.length - 1]}`;

export function MealsLunchStrip({ lunch, glass }: { lunch: MealsTabLunch; glass: string }) {
  const one = lunch.menus.length === 1 ? lunch.menus[0] : null;
  const heading = one ? `${one.label}'s lunch ${lunch.when}` : `School lunch ${lunch.when}`;
  return (
    <section
      className={`flex shrink-0 items-center gap-4 overflow-hidden rounded-[1.75rem] px-5 ${glass}`}
      style={{ height: MEALS_LUNCH_HEIGHT }}
      aria-label={heading}
      data-testid="kiosk-meals-school-lunch"
    >
      <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-orange-500/15 text-orange-700 dark:text-orange-300">
        <Sandwich className="h-5 w-5" />
      </span>
      <span className="max-w-[14rem] shrink-0 truncate text-xs font-semibold uppercase tracking-[0.12em] text-muted-foreground">{heading}</span>
      {one ? (
        <span className="min-w-0 flex-1 truncate text-lg leading-tight">{either(one.entrees)}</span>
      ) : (
        <span className="flex min-w-0 flex-1 gap-5">
          {lunch.menus.map(menu => (
            <span key={menu.label} className="flex min-w-0 flex-1 items-baseline gap-2">
              <span className="max-w-[8rem] shrink-0 truncate text-base font-medium text-orange-700 dark:text-orange-300">{menu.label}</span>
              <span className="min-w-0 flex-1 truncate text-lg leading-tight">{either(menu.entrees)}</span>
            </span>
          ))}
        </span>
      )}
    </section>
  );
}
