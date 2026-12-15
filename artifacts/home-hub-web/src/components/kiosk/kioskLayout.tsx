// Building blocks every wall screen tab shares: the frosted glass and tones, cards, the
// screen's shape, measured heights, and lists that fit or page (nothing on the wall screen
// scrolls: see CLAUDE.md). Moved out of pages/Kiosk.tsx unchanged.

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Users, ChevronLeft, ChevronRight, type LucideIcon } from "lucide-react";
import { getLocalDateOnly } from "@/lib/dateOnly";
import { KIOSK_TEXT } from "@/components/kiosk/kioskSizes";
import type { KioskEvent } from "@/components/kiosk/KioskCalendar";
import { KioskAvatar } from "@/components/kiosk/KioskAvatar";

/** Open-Meteo gives sunrise/sunset as local wall-clock text like "2026-10-07T18:24". */
function clockTime(localIso: string | null): string | null {
  const match = localIso ? /T(\d{2}):(\d{2})/.exec(localIso) : null;
  if (!match) return null;
  const hour = Number(match[1]);
  return `${hour % 12 || 12}:${match[2]} ${hour < 12 ? "AM" : "PM"}`;
}

export function addDays(dateOnly: string, days: number): string {
  const date = new Date(`${dateOnly}T12:00:00`);
  date.setDate(date.getDate() + days);
  return getLocalDateOnly(date);
}

export function dayHeading(dateOnly: string, today: string): string {
  if (dateOnly === today) return "Today";
  if (dateOnly === addDays(today, 1)) return "Tomorrow";
  return new Date(`${dateOnly}T12:00:00`).toLocaleDateString(undefined, { weekday: "long", month: "short", day: "numeric" });
}

export function shortDay(dateOnly: string, today: string): string {
  if (dateOnly === today || dateOnly === addDays(today, 1)) return dayHeading(dateOnly, today);
  return new Date(`${dateOnly}T12:00:00`).toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" });
}

export function eventsOnDay(events: KioskEvent[], day: string): KioskEvent[] {
  return events.filter(event => {
    if (event.allDay) {
      const lastDay = event.end && event.end > event.start ? addDays(event.end, -1) : event.start;
      return event.start <= day && day <= lastDay;
    }
    return getLocalDateOnly(new Date(event.start)) === day;
  }).sort((a, b) => Number(b.allDay) - Number(a.allDay) || a.start.localeCompare(b.start));
}

export function useNow(intervalMs: number): Date {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(new Date()), intervalMs);
    return () => window.clearInterval(timer);
  }, [intervalMs]);
  return now;
}

/** Frosted glass over the full-screen background: white by day, dark at night. */
// Tinted with the household theme's card and page colours.
// Tinted with the household theme: its page colour (a pastel on the bright themes) and a border from its glow.
// Over the household's photo the alpha and backdrop filter come from CSS variables set on the root
// (lib/kioskGlass.ts: more see-through, with the photo squeezed into a range the text is proven to read on).
// Without them it is the ordinary glass: 78% (60% dark) over a 40 px blur.
export const GLASS = "border border-[hsl(var(--glow-a)/0.7)] bg-[hsl(var(--background)/var(--kiosk-glass,0.78))] shadow-[0_8px_32px_-12px_rgb(0_0_0/0.35)] [backdrop-filter:var(--kiosk-glass-filter,blur(40px))] dark:border-white/10 dark:bg-[hsl(var(--background)/var(--kiosk-glass-dark,0.6))] dark:[backdrop-filter:var(--kiosk-glass-filter-dark,blur(40px))]";
export const ON_PHOTO = "text-white [text-shadow:0_2px_16px_rgb(0_0_0/0.45)]";

// Icon chips: the theme's own colours for the main ones, so the screen wears the theme.
export const TONES = {
  primary: "bg-primary/12 text-primary",
  secondary: "bg-secondary text-secondary-foreground",
  accent: "bg-accent text-accent-foreground",
  sky: "bg-sky-500/12 text-sky-600 dark:text-sky-400",
  green: "bg-emerald-500/12 text-emerald-600 dark:text-emerald-400",
  amber: "bg-amber-500/15 text-amber-700 dark:text-amber-400",
  violet: "bg-violet-500/12 text-violet-600 dark:text-violet-400",
};
type Tone = keyof typeof TONES;

/** Card padding plus its title row. */
const CARD_CHROME = 78;

/** A glass card whose body fills the space it's given (for lists that fit, never scroll). */
export function Card({ title, Icon, children, className = "", tone = "primary", aside, rows }: {
  title: string; Icon: LucideIcon; children: React.ReactNode; className?: string; tone?: Tone; aside?: React.ReactNode;
  /** For a card that grows into free space: never taller than these rows need, so the photo shows around it. */
  /** `full`: the screen has room for every row, so ask for it (a card sized by its own content would otherwise stay as small as it first measured). */
  rows?: { count: number; height: number; cap?: boolean; full?: boolean };
}) {
  const maxHeight = rows?.cap ? CARD_CHROME + Math.max(1, rows.count) * rows.height : undefined;
  // Never squeezed below its first row (plus "+N more"), so a card can't end up all title.
  const minHeight = !rows ? undefined
    : rows.full && rows.count > 0 ? CARD_CHROME + rows.count * rows.height
    : CARD_CHROME + (rows.count === 0 ? 52 : rows.height + (rows.count > 1 ? MORE_ROW : 0));
  return (
    <section className={`flex min-h-0 shrink-0 flex-col rounded-[1.75rem] px-5 pb-3 pt-4 ${GLASS} ${className}`} style={{ maxHeight, minHeight }}>
      <h2 className={`mb-2 flex shrink-0 items-center gap-3 text-muted-foreground ${KIOSK_TEXT.label}`}>
        <span className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-xl ${TONES[tone]}`}><Icon className="h-[1.1rem] w-[1.1rem]" /></span>
        <span className="flex-1">{title}</span>
        {aside}
      </h2>
      {children}
    </section>
  );
}

export function Empty({ children }: { children: React.ReactNode }) {
  return <p className={`py-2 text-muted-foreground ${KIOSK_TEXT.body}`}>{children}</p>;
}

/**
 * The screen's shape. The wall tablet is tall, but the same page opens on
 * laptops and wide monitors, so layouts check these instead of assuming.
 */
export interface ScreenShape {
  short: boolean;
  wide: boolean;
  /** A short laptop window: slimmer clock, tab bar, pagers and sheets so the content keeps its room. */
  compact: boolean;
  /** Tall enough (the portrait tablet) for full-size reminder cards stacked above the tab. */
  tall: boolean;
}
export function useScreenShape(): ScreenShape {
  const read = () => ({
    short: window.innerHeight < 900,
    wide: window.innerWidth > window.innerHeight * 1.15,
    compact: window.innerHeight < 680,
    tall: window.innerHeight >= 1100,
  });
  const [shape, setShape] = useState<ScreenShape>(read);
  useEffect(() => {
    const update = () => setShape(current => {
      const next = read();
      return next.short === current.short && next.wide === current.wide && next.compact === current.compact && next.tall === current.tall ? current : next;
    });
    window.addEventListener("resize", update);
    return () => window.removeEventListener("resize", update);
  }, []);
  return shape;
}

/** The height of an element, kept current as the screen around it changes (banners, timers…). */
export function useHeight<T extends HTMLElement>(): [React.RefObject<T | null>, number] {
  const ref = useRef<T | null>(null);
  const [height, setHeight] = useState(0);
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    const update = () => setHeight(element.clientHeight);
    update();
    const observer = new ResizeObserver(update);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  return [ref, height];
}

const MORE_ROW = 48;

/**
 * As many rows as fit, never a scrollbar. When some don't fit, the last row
 * becomes `more(hidden)` (e.g. a button to the tab that shows them all).
 */
function FitList<T>({ items, rowHeight, keyOf, render, more }: {
  items: T[]; rowHeight: number; keyOf: (item: T) => string; render: (item: T) => React.ReactNode; more: (hidden: number) => React.ReactNode;
}) {
  const [ref, height] = useHeight<HTMLDivElement>();
  const overflow = height > 0 && items.length * rowHeight > height;
  const shown = overflow ? items.slice(0, Math.max(1, Math.floor((height - MORE_ROW) / rowHeight))) : items;
  return (
    <div ref={ref} className="min-h-0 flex-1 overflow-hidden">
      <ul>
        {shown.map(item => <li key={keyOf(item)} style={{ height: rowHeight }} className="flex items-center">{render(item)}</li>)}
        {overflow && <li style={{ height: MORE_ROW }} className="flex items-center">{more(items.length - shown.length)}</li>}
      </ul>
    </div>
  );
}

function MoreButton({ hidden, label, onClick }: { hidden: number; label: string; onClick: () => void }) {
  return (
    <button type="button" onClick={onClick} className="flex h-12 w-full items-center gap-2 rounded-2xl px-3 text-base font-semibold text-primary active:bg-primary/10">
      + {hidden} more <span className="font-normal text-muted-foreground">· {label}</span> <ChevronRight className="ml-auto h-6 w-6" />
    </button>
  );
}

export interface PagedRow { key: string; height: number; node: React.ReactNode; heading?: boolean }
const PAGER_HEIGHT = 72;
const COMPACT_PAGER_HEIGHT = 60;

/**
 * Rows split into pages that each fit, with big Back/Next buttons instead of
 * scrolling. A heading (a day, a person) is repeated at the top of a page
 * that continues its group, and never left alone at the bottom of one.
 * `pager`: "below" (the default), "compact" (a slimmer bar below, for short
 * windows) or "side" (a column on the right, for short and wide windows,
 * where height is scarce and width isn't).
 */
export function PagedList({ rows, resetKey, pager = "below" }: { rows: PagedRow[]; resetKey?: string; pager?: "below" | "compact" | "side" }) {
  const [ref, height] = useHeight<HTMLDivElement>();
  const [page, setPage] = useState(0);
  useEffect(() => setPage(0), [resetKey]);
  const side = pager === "side";
  const pagerHeight = side ? 0 : pager === "compact" ? COMPACT_PAGER_HEIGHT : PAGER_HEIGHT;

  const pages = useMemo(() => {
    if (height <= 0) return [rows];
    const total = rows.reduce((sum, row) => sum + row.height, 0);
    const budget = total > height ? height - pagerHeight : height;
    const result: PagedRow[][] = [];
    let current: PagedRow[] = [];
    let used = 0;
    let heading: PagedRow | null = null;
    const nextPage = () => { if (current.length) result.push(current); current = []; used = 0; };
    rows.forEach((row, index) => {
      if (row.heading) {
        heading = row;
        const following = rows[index + 1];
        const needs = row.height + (following && !following.heading ? following.height : 0);
        if (used + needs > budget) nextPage();
      } else if (used + row.height > budget) {
        nextPage();
        if (heading) { current.push({ ...heading, key: `${heading.key}-again` }); used += heading.height; }
      }
      current.push(row);
      used += row.height;
    });
    nextPage();
    return result.length ? result : [[]];
  }, [rows, height, pagerHeight]);

  const shown = Math.min(page, pages.length - 1);
  const button = `flex items-center justify-center gap-2 rounded-2xl text-base font-semibold disabled:opacity-35 ${side ? "h-12 w-full" : pager === "compact" ? "h-12 flex-1" : "h-12 flex-1"}`;
  return (
    <div ref={ref} className={`flex min-h-0 flex-1 overflow-hidden ${side ? "flex-row gap-5" : "flex-col"}`}>
      <div className="min-h-0 min-w-0 flex-1 overflow-hidden">
        {pages[shown].map(row => <div key={row.key} style={{ height: row.height }} className="flex items-center">{row.node}</div>)}
      </div>
      {pages.length > 1 && (
        <div style={side ? undefined : { height: pagerHeight }} className={`flex shrink-0 items-center gap-3 ${side ? "w-40 flex-col justify-center" : "pt-2"}`}>
          <button type="button" disabled={shown === 0} onClick={() => setPage(shown - 1)} className={`${button} bg-muted/70 active:bg-muted`}>
            <ChevronLeft className="h-6 w-6" /> Back
          </button>
          <span className="w-24 text-center text-base font-medium tabular-nums text-muted-foreground">{shown + 1} of {pages.length}</span>
          <button
            type="button"
            disabled={shown >= pages.length - 1}
            onClick={() => setPage(shown + 1)}
            className={`${button} bg-primary text-primary-foreground active:bg-primary/90`}
          >
            Next <ChevronRight className="h-6 w-6" />
          </button>
        </div>
      )}
    </div>
  );
}

/**
 * How a tab's PagedList should place its Back/Next buttons on this screen:
 * beside the list on any short, wide screen (a landscape tablet has width to
 * spare and no height), so a pager bar never costs a row there.
 */
export function pagerFor(shape: ScreenShape): "below" | "compact" | "side" {
  if (shape.short && shape.wide) return "side";
  return shape.compact ? "compact" : "below";
}

/** A person's dot: their photo, else their letters (distinct across the household, components/kiosk/personDots.ts), or for no one in particular, "Anyone". */
export function Avatar({ name, initials, color, size = "h-10 w-10 text-sm" }: { name: string | null; initials: string | null; color: string | null; size?: string }) {
  if (name) return <KioskAvatar name={name} initials={initials} color={color} className={`shrink-0 font-semibold ${size}`} decorative={false} />;
  return (
    <span className={`flex shrink-0 items-center justify-center rounded-full bg-muted font-semibold text-muted-foreground ${size}`} aria-label="Anyone">
      <Users className="h-[55%] w-[55%]" aria-hidden="true" />
    </span>
  );
}

/** Width and height of an element, kept current. */
export function useSize<T extends HTMLElement>(): [React.RefObject<T | null>, { width: number; height: number }] {
  const ref = useRef<T | null>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    const update = () => setSize(current => current.width === element.clientWidth && current.height === element.clientHeight
      ? current : { width: element.clientWidth, height: element.clientHeight });
    update();
    const observer = new ResizeObserver(update);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  return [ref, size];
}

/** Who has chores, in one order on Home and Kids: kids oldest first (the server's order), then anyone else by name, then "Anyone". */
export function byKidOrder(kids: Array<{ name: string }>): (a: string, b: string) => number {
  const age = (name: string) => { const index = kids.findIndex(kid => kid.name === name); return index < 0 ? kids.length : index; };
  return (a, b) => (a === "Anyone" ? 1 : b === "Anyone" ? -1 : age(a) - age(b) || a.localeCompare(b));
}

export function DayHeading({ children }: { children: React.ReactNode }) {
  return <p className={`w-full pt-2 text-muted-foreground ${KIOSK_TEXT.label}`}>{children}</p>;
}
