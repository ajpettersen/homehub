import { useCallback, useEffect, useRef, useState } from "react";
import {
  Cake, Gift, GraduationCap, History, Hourglass, Laugh, Lightbulb, Recycle, ShoppingCart, Snowflake,
  Star, StickyNote, Sunset, Trash2, Trophy, X, type LucideIcon,
} from "lucide-react";
import { KIOSK_TAP, KIOSK_TEXT } from "./kioskSizes";

// ── The ticker: one short line at a time, fading to the next every ~6 s ──
//
// Lines come ready-made in GET /api/kiosk/summary's `ticker` (lib/kioskTicker.ts
// on the server), so Home knows before it draws whether the strip takes room
// (tickerShowing, TICKER_HEIGHT): live scores and start times for the teams picked in Settings,
// school days off, countdowns, garbage night, kids' stars, things just added
// to the grocery list or the board, a joke, a fact, sunset. Showing only.
// The strip is a fixed height, never wraps (text truncates), and renders
// nothing when there's nothing to show, when Settings switched it off, or
// while `hidden` (a weather alert banner is up; Home then doesn't count it). A tap opens the line's
// detail ("the punchline") in a small card that closes itself.
//
// Reduced motion: no fade, and a slower change (10 s).

export type TickerIcon =
  | "football" | "hockey" | "basketball" | "baseball"
  | "school" | "countdown" | "birthday" | "holiday"
  | "trash" | "recycle" | "star" | "trophy"
  | "grocery" | "note" | "fact" | "joke" | "history"
  | "sunset" | "snow";

export interface TickerItem {
  id: string;
  kind: string;
  icon: TickerIcon;
  text: string;
  detail: string | null;
}

const SPORT_EMOJI: Partial<Record<TickerIcon, string>> = { football: "🏈", hockey: "🏒", basketball: "🏀", baseball: "⚾" };
const ICONS: Partial<Record<TickerIcon, LucideIcon>> = {
  school: GraduationCap, countdown: Hourglass, birthday: Cake, holiday: Gift,
  trash: Trash2, recycle: Recycle, star: Star, trophy: Trophy,
  grocery: ShoppingCart, note: StickyNote, fact: Lightbulb, joke: Laugh, history: History,
  sunset: Sunset, snow: Snowflake,
};
const TONE: Partial<Record<TickerIcon, string>> = {
  star: "text-amber-600 dark:text-amber-400", trophy: "text-amber-600 dark:text-amber-400",
  birthday: "text-pink-600 dark:text-pink-400", holiday: "text-rose-600 dark:text-rose-400",
  recycle: "text-emerald-600 dark:text-emerald-400", trash: "text-emerald-700 dark:text-emerald-400",
  sunset: "text-orange-600 dark:text-orange-400", snow: "text-sky-600 dark:text-sky-400",
  school: "text-sky-700 dark:text-sky-400",
};

/** The strip's height on Home (a tap target, so never under 44 px). Home adds HOME_GAP under it. */
export const TICKER_HEIGHT = { normal: 48, compact: 44 } as const;
const STEP_MS = 6_000;
const STEP_REDUCED_MS = 10_000;
const FADE_MS = 450;
const DETAIL_CLOSE_MS = 15_000;
const GLASS = "border border-[hsl(var(--glow-a)/0.7)] bg-background/78 shadow-[0_8px_32px_-12px_rgb(0_0_0/0.35)] backdrop-blur-2xl dark:border-white/10 dark:bg-background/60";

function TickerGlyph({ icon, large = false }: { icon: TickerIcon; large?: boolean }) {
  const emoji = SPORT_EMOJI[icon];
  if (emoji) return <span aria-hidden className={large ? "text-3xl leading-none" : "text-xl leading-none"}>{emoji}</span>;
  const Icon = ICONS[icon] ?? Lightbulb;
  return <Icon aria-hidden className={`${large ? "h-8 w-8" : "h-5 w-5"} shrink-0 ${TONE[icon] ?? "text-primary"}`} />;
}

function useReducedMotion(): boolean {
  const [reduced, setReduced] = useState(() => typeof window !== "undefined" && !!window.matchMedia?.("(prefers-reduced-motion: reduce)").matches);
  useEffect(() => {
    const query = window.matchMedia?.("(prefers-reduced-motion: reduce)");
    if (!query) return;
    const change = () => setReduced(query.matches);
    query.addEventListener?.("change", change);
    return () => query.removeEventListener?.("change", change);
  }, []);
  return reduced;
}

declare global {
  interface Window {
    /** Dev only: fake ticker lines for layout checks. */
    __kioskFakeTicker?: TickerItem[];
  }
}

/** The summary's ticker lines (dev builds: window.__kioskFakeTicker wins, for layout checks). */
export function tickerItems(summary: { ticker?: { items?: unknown } | null }): TickerItem[] {
  if (import.meta.env.DEV && typeof window !== "undefined" && Array.isArray(window.__kioskFakeTicker)) return window.__kioskFakeTicker;
  const items = summary.ticker?.items;
  return Array.isArray(items) ? (items as TickerItem[]).filter(item => item && typeof item.text === "string" && item.text) : [];
}

/** Whether Home should make room for the strip (before it draws: nothing on Home moves later). */
export function tickerShowing(summary: { ticker?: { items?: unknown } | null }): boolean {
  return tickerItems(summary).length > 0;
}

export function KioskTicker({ items, size = "normal", hidden = false, className = "" }: {
  items: TickerItem[];
  size?: keyof typeof TICKER_HEIGHT;
  /** True while something more important owns the strip's place (a weather alert banner): the ticker steps aside. */
  hidden?: boolean;
  className?: string;
}) {
  const reduced = useReducedMotion();
  const [index, setIndex] = useState(0);
  const [visible, setVisible] = useState(true);
  const [open, setOpen] = useState<TickerItem | null>(null);
  const fadeTimer = useRef<number | undefined>(undefined);

  // Keep showing the same line when the list refreshes, if it's still there.
  const currentId = items.length ? items[index % items.length]?.id : undefined;
  const lastId = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (!items.length) return;
    const at = lastId.current ? items.findIndex(item => item.id === lastId.current) : -1;
    if (at >= 0 && at !== index) setIndex(at);
    else if (index >= items.length) setIndex(0);
  }, [items]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { lastId.current = currentId; }, [currentId]);

  const paused = hidden || !!open || items.length < 2;
  useEffect(() => {
    if (paused) return;
    const step = window.setInterval(() => {
      if (reduced) {
        setIndex(current => (current + 1) % items.length);
        return;
      }
      setVisible(false);
      window.clearTimeout(fadeTimer.current);
      fadeTimer.current = window.setTimeout(() => {
        setIndex(current => (current + 1) % items.length);
        setVisible(true);
      }, FADE_MS);
    }, reduced ? STEP_REDUCED_MS : STEP_MS);
    return () => { window.clearInterval(step); window.clearTimeout(fadeTimer.current); setVisible(true); };
  }, [paused, reduced, items.length]);

  const close = useCallback(() => setOpen(null), []);
  useEffect(() => {
    if (!open) return;
    const timer = window.setTimeout(close, DETAIL_CLOSE_MS);
    return () => window.clearTimeout(timer);
  }, [open, close]);
  useEffect(() => { if (hidden) setOpen(null); }, [hidden]);

  if (hidden || !items.length) return null;
  const item = items[index % items.length];
  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(item)}
        aria-label={`${item.text}. Tap for more.`}
        className={`flex w-full min-w-0 shrink-0 items-center gap-3 overflow-hidden rounded-2xl px-4 text-left ${GLASS} ${className}`}
        style={{ height: TICKER_HEIGHT[size] }}
        data-kiosk-ticker
      >
        <span
          aria-live="off"
          className={`flex min-w-0 flex-1 items-center gap-3 ${reduced ? "" : "transition-opacity ease-in-out"}`}
          style={{ opacity: visible ? 1 : 0, transitionDuration: reduced ? undefined : `${FADE_MS}ms` }}
        >
          <span className="flex h-7 w-7 shrink-0 items-center justify-center"><TickerGlyph icon={item.icon} /></span>
          <span className={`min-w-0 flex-1 truncate ${KIOSK_TEXT.rowCompact}`}>{item.text}</span>
        </span>
      </button>
      {open && <TickerDetail item={open} onClose={close} />}
    </>
  );
}

function TickerDetail({ item, onClose }: { item: TickerItem; onClose: () => void }) {
  return (
    <div className="fixed inset-0 z-40 flex items-center justify-center bg-black/35 p-6 backdrop-blur-sm" role="dialog" aria-modal="true" aria-label={item.text} onClick={onClose}>
      <div className="relative flex w-full max-w-xl flex-col gap-3 rounded-3xl border border-border bg-card px-7 pb-7 pt-6 text-card-foreground shadow-2xl" onClick={event => event.stopPropagation()}>
        <button type="button" onClick={onClose} aria-label="Close"
          className="absolute right-3 top-3 flex items-center justify-center rounded-full text-muted-foreground hover:bg-muted"
          style={{ width: KIOSK_TAP, height: KIOSK_TAP }}>
          <X className="h-6 w-6" />
        </button>
        <div className="flex items-start gap-4 pr-12">
          <span className="mt-0.5 flex h-10 w-10 shrink-0 items-center justify-center"><TickerGlyph icon={item.icon} large /></span>
          <p className="text-2xl font-semibold leading-snug">{item.text}</p>
        </div>
        {item.detail && (
          <p className={`${KIOSK_TEXT.body} whitespace-pre-line pl-14 text-muted-foreground`}>{item.detail}</p>
        )}
      </div>
    </div>
  );
}
