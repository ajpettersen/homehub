import { useEffect, useRef, useState } from "react";
import { ChevronRight, Sandwich } from "lucide-react";
import type { KioskSchool } from "./KioskLunch";
import { SchoolMenuSheet, type FullMenu } from "./KioskMenuSheet";

/**
 * "School lunch" on the wall screen's Meals tab: today's main dishes from each
 * kid's school (Nutrislice, Settings → Calendar & weather) until 1 PM, then
 * tomorrow's. Nothing on days without school lunch (weekends, days off,
 * nothing on the menu). Fixed-height lines, truncated, so the week below
 * still fits without scrolling: one line across, or (several kids' menus on a
 * narrow screen, where side by side would leave each dish a few letters) one
 * line per kid.
 */

/** After this, today's lunch is over and tomorrow's is the one worth knowing. */
const SWITCH_TO_TOMORROW_MINUTES = 13 * 60;
/** The strip's height in px when it's one line (the week grid gets the rest). */
export const MEALS_LUNCH_HEIGHT = 60;
/** Stacked: one line per kid's menu, plus the strip's padding. */
const STACKED_ROW = 32;
const STACKED_PADDING = 20;
/** Side by side needs about this much per menu (name plus a dish people can read). */
const MIN_MENU_WIDTH = 340;
/** Icon, heading and gaps before the menus start, when side by side. */
const LEAD_WIDTH = 300;
/**
 * Below this screen height the week has no room to give (dinners would lose a
 * line), so menus stay side by side and truncate instead.
 */
const MIN_STACK_SCREEN_HEIGHT = 720;

/** The strip's height for `menus` kids' menus, stacked or not. */
export function mealsLunchHeight(menus: number, stacked: boolean): number {
  return stacked && menus > 1 ? STACKED_PADDING + STACKED_ROW * menus : MEALS_LUNCH_HEIGHT;
}

/** The element's width, and the screen's height (read whenever the width changes, which a resize does). */
function useWidth<T extends HTMLElement>(): [React.RefObject<T | null>, number, number] {
  const ref = useRef<T | null>(null);
  const [width, setWidth] = useState(0);
  const [screenHeight, setScreenHeight] = useState(() => window.innerHeight);
  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    const onResize = () => setScreenHeight(window.innerHeight);
    window.addEventListener("resize", onResize);
    const observer = new ResizeObserver(([entry]) => { setWidth(Math.round(entry.contentRect.width)); onResize(); });
    observer.observe(element);
    return () => { observer.disconnect(); window.removeEventListener("resize", onResize); };
  }, []);
  return [ref, width, screenHeight];
}

export interface MealsTabLunch { when: "today" | "tomorrow"; menus: FullMenu[] }

/** Each menu's whole lunch on `date` (main dishes and sides), for the full-menu sheet; menus with no main dish are left out. */
export function schoolMenusOn(school: KioskSchool | null | undefined, date: string): FullMenu[] {
  return (school?.lunches ?? []).flatMap(lunch => {
    const day = lunch.status !== "ok" ? null : lunch.today?.date === date ? lunch.today : lunch.tomorrow?.date === date ? lunch.tomorrow : null;
    return day && day.entrees.length > 0 ? [{ label: lunch.label, entrees: day.entrees, sides: day.sides ?? [] }] : [];
  });
}

/** What the strip shows now, or null for nothing. `schoolDay` is the same rule Home uses. */
export function mealsTabLunch(school: KioskSchool | null | undefined, today: string, tomorrow: string, now: Date, schoolDay: (date: string) => boolean): MealsTabLunch | null {
  if (!school || school.lunches.length === 0) return null;
  const when = now.getHours() * 60 + now.getMinutes() < SWITCH_TO_TOMORROW_MINUTES ? "today" as const : "tomorrow" as const;
  const date = when === "today" ? today : tomorrow;
  if (!schoolDay(date)) return null;
  const menus = schoolMenusOn(school, date);
  return menus.length > 0 ? { when, menus } : null;
}

const either = (names: string[]) => names.length <= 1 ? names[0] ?? "" : `${names.slice(0, -1).join(", ")} or ${names[names.length - 1]}`;

export function MealsLunchStrip({ lunch, glass }: { lunch: MealsTabLunch; glass: string }) {
  const [ref, width, screenHeight] = useWidth<HTMLElement>();
  const one = lunch.menus.length === 1 ? lunch.menus[0] : null;
  const heading = one ? `${one.label}'s lunch ${lunch.when}` : `School lunch ${lunch.when}`;
  // Tap: the whole menu (sides too), since a line this short often cuts it off.
  const [open, setOpen] = useState(false);
  const stacked = !one && width > 0 && screenHeight >= MIN_STACK_SCREEN_HEIGHT && (width - LEAD_WIDTH) / lunch.menus.length < MIN_MENU_WIDTH;
  return (
    <>
    <button
      type="button"
      onClick={() => setOpen(true)}
      ref={ref as React.RefObject<HTMLButtonElement>}
      className={`flex w-full shrink-0 items-center gap-4 overflow-hidden rounded-[1.75rem] px-5 text-left active:opacity-80 ${glass}`}
      style={{ height: mealsLunchHeight(lunch.menus.length, stacked) }}
      aria-label={`${heading}: show the whole menu`}
      data-testid="kiosk-meals-school-lunch"
    >
      <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-orange-500/15 text-orange-700 dark:text-orange-300">
        <Sandwich className="h-5 w-5" />
      </span>
      {/* Only a long name gives way: "today" / "tomorrow" is the point of the heading, so it never truncates. */}
      <span className={`flex shrink-0 text-xs font-semibold uppercase tracking-[0.12em] text-muted-foreground ${stacked ? "w-[7.5rem] leading-snug" : "max-w-[18rem] whitespace-nowrap"}`}>
        {one ? <><span className="min-w-0 truncate">{one.label}</span><span className="shrink-0">'s lunch {lunch.when}</span></> : heading}
      </span>
      {one ? (
        <span className="min-w-0 flex-1 truncate text-lg leading-tight">{either(one.entrees)}</span>
      ) : stacked ? (
        <span className="grid min-w-0 flex-1 grid-cols-[auto_minmax(0,1fr)] items-baseline gap-x-3">
          {lunch.menus.map(menu => <MenuLine key={menu.label} menu={menu} />)}
        </span>
      ) : (
        <span className="flex min-w-0 flex-1 gap-5">
          {lunch.menus.map(menu => (
            <span key={menu.label} className="flex min-w-0 flex-1 items-baseline gap-2"><MenuLine menu={menu} /></span>
          ))}
        </span>
      )}
      <ChevronRight className="h-5 w-5 shrink-0 text-muted-foreground" aria-hidden />
    </button>
    {open && <SchoolMenuSheet title={one ? `${one.label}'s lunch ${lunch.when}` : `School lunch ${lunch.when}`} menus={lunch.menus} onClose={() => setOpen(false)} />}
    </>
  );
}

function MenuLine({ menu }: { menu: { label: string; entrees: string[] } }) {
  return (
    <>
      <span className="max-w-[8rem] shrink-0 truncate text-base font-medium leading-8 text-orange-700 dark:text-orange-300">{menu.label}</span>
      <span className="min-w-0 flex-1 truncate text-lg leading-8">{either(menu.entrees)}</span>
    </>
  );
}
