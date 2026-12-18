import { FitText } from "./KioskFitText";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  BookOpen, Cake, Gift, GraduationCap, History, Hourglass, Laugh, Lightbulb, Recycle, ShoppingCart, Snowflake,
  Star, StickyNote, Sunset, Trash2, Trophy, X, type LucideIcon,
} from "lucide-react";
import { KIOSK_TAP, KIOSK_TEXT } from "./kioskSizes";
import { CRAWL_NIGHT_PX_PER_S, CRAWL_PX_PER_S, crawlDurationMs, crawlRepeats, crawlResumeAt } from "@/lib/kioskTickerCrawl";
import { onTabletWarmChange, tabletWarm } from "@/lib/tabletWarm";

// ── The ticker: a news crawl across the top of Home ──
//
// Since 2026-12-15 it carries one line, the Bible verse of the day (api-server
// lib/kioskVerse.ts), from the end of the night clock for the hours set in
// Settings (`verseShowing` in schoolMorningView.ts, default 6 to 9 AM), on Home
// and on the School morning view. A line that fits the strip stands still; only a longer one
// crawls. What follows describes the crawl, which still handles any line.
//
// Lines come ready-made in GET /api/kiosk/summary's `ticker` (lib/kioskTicker.ts
// on the server), so Home knows before it draws whether the strip takes room
// (tickerShowing, TICKER_HEIGHT): live scores and start times for the teams picked in Settings,
// school days off, countdowns, garbage night, kids' stars, things just added
// to the grocery list or the board, a joke, a fact, sunset. Showing only.
//
// Owner, 2026-12-14: "Can the ticker just be a scroll of all that news?" So
// every line slides right to left in one row, dots between them, looping with
// no seam (lib/kioskTickerCrawl.ts has the numbers). It is the one thing on
// the wall screen allowed to move on its own. The motion is a single
// transform animation (Web Animations API, run by the compositor): no
// JavaScript per frame and no layout. A tap on a line pauses the crawl and
// opens its detail ("the punchline"); closing it carries on from the same spot.
// Slower at night (the screen is dark). New lines carry on from the same
// pixel, without a jump.
//
// It falls back to the old one-line-at-a-time fade (6 s, or 10 s with no fade)
// when the device asks for reduced motion or the wall tablet's battery is warm
// (lib/tabletWarm.ts, the same reading that stops the falling snow).
// The strip is a fixed height and renders nothing when there's nothing to
// show, when Settings switched it off, or while `hidden` (a weather alert
// banner is up; Home then doesn't count it).

export type TickerIcon =
  | "football" | "hockey" | "basketball" | "baseball"
  | "school" | "countdown" | "birthday" | "holiday"
  | "trash" | "recycle" | "star" | "trophy"
  | "grocery" | "note" | "fact" | "joke" | "history"
  | "sunset" | "snow" | "verse";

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
  sunset: Sunset, snow: Snowflake, verse: BookOpen,
};
const TONE: Partial<Record<TickerIcon, string>> = {
  star: "text-amber-600 dark:text-amber-400", trophy: "text-amber-600 dark:text-amber-400",
  birthday: "text-pink-600 dark:text-pink-400", holiday: "text-rose-600 dark:text-rose-400",
  recycle: "text-emerald-600 dark:text-emerald-400", trash: "text-emerald-700 dark:text-emerald-400",
  sunset: "text-orange-600 dark:text-orange-400", snow: "text-sky-600 dark:text-sky-400",
  school: "text-sky-700 dark:text-sky-400", verse: "text-violet-700 dark:text-violet-300",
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

function useTabletWarm(): boolean {
  const [warm, setWarm] = useState(tabletWarm);
  useEffect(() => onTabletWarmChange(setWarm), []);
  return warm;
}

/** The detail card's open line, closing itself after a while and when the strip steps aside. */
function useDetail(hidden: boolean) {
  const [open, setOpen] = useState<TickerItem | null>(null);
  const close = useCallback(() => setOpen(null), []);
  useEffect(() => {
    if (!open) return;
    const timer = window.setTimeout(close, DETAIL_CLOSE_MS);
    return () => window.clearTimeout(timer);
  }, [open, close]);
  useEffect(() => { if (hidden) setOpen(null); }, [hidden]);
  return { open, setOpen, close };
}

export function KioskTicker({ items, size = "normal", hidden = false, className = "" }: {
  items: TickerItem[];
  size?: keyof typeof TICKER_HEIGHT;
  /** True while something more important owns the strip's place (a weather alert banner): the ticker steps aside. */
  hidden?: boolean;
  className?: string;
}) {
  const reduced = useReducedMotion();
  const warm = useTabletWarm();
  if (hidden || !items.length) return null;
  return reduced || warm
    ? <FadeTicker items={items} size={size} reduced={reduced} className={className} />
    : <CrawlTicker items={items} size={size} className={className} />;
}

function CrawlTicker({ items, size, className }: { items: TickerItem[]; size: keyof typeof TICKER_HEIGHT; className: string }) {
  const { open, setOpen, close } = useDetail(false);
  const strip = useRef<HTMLDivElement>(null);
  const track = useRef<HTMLDivElement>(null);
  const half = useRef<HTMLDivElement>(null);
  const animation = useRef<Animation | null>(null);
  const [repeats, setRepeats] = useState(1);
  const repeatsNow = useRef(1);
  repeatsNow.current = repeats;
  // One line that fits the strip stands still (2026-12-15: the verse of the day); only a longer one crawls.
  // In: the line with its dot fits. Out: the line without its dot no longer fits (so it can't flicker between them).
  const [still, setStill] = useState(false);
  const stillNow = useRef(false);
  stillNow.current = still;
  const isOpen = useRef(false);
  isOpen.current = !!open;
  // What's in the strip, so the loop restarts only when the words (or the width) change.
  const key = items.map(item => `${item.id}\u0000${item.text}`).join("\u0001");

  // Measured widths, kept current: a resized strip, or a late web font making the words wider or narrower,
  // re-measures, so the loop always moves by exactly one half (else it jumps at the loop point).
  const [halfWidth, setHalfWidth] = useState(0);
  useLayoutEffect(() => {
    const measure = () => {
      const width = strip.current?.getBoundingClientRect().width ?? 0;
      const measured = half.current?.getBoundingClientRect().width ?? 0;
      if (!width || !measured) return;
      const copy = measured / repeatsNow.current;
      // In with room to spare (the dot's width); out only once it no longer fits at all.
      if (items.length === 1 && copy <= width - (stillNow.current ? 0 : 16)) {
        setStill(true);
        setRepeats(1);
        setHalfWidth(0);
        return;
      }
      setStill(false);
      setHalfWidth(measured);
      // A half must cover the strip, or a short list leaves a gap before it comes round again.
      setRepeats(current => crawlRepeats(measured / current, width));
    };
    measure();
    const observer = typeof ResizeObserver !== "undefined" ? new ResizeObserver(measure) : null;
    if (strip.current) observer?.observe(strip.current);
    if (half.current) observer?.observe(half.current);
    void document.fonts?.ready.then(measure);
    return () => observer?.disconnect();
  }, [key, repeats, items.length]);

  // Slower while the wall screen is dark: follows the root's "dark" class as it changes at sunset.
  const [night, setNight] = useState(false);
  useEffect(() => {
    const root = strip.current?.closest("[data-kiosk-root]") ?? document.documentElement;
    const read = () => setNight(!!strip.current?.closest(".dark"));
    read();
    const observer = new MutationObserver(read);
    observer.observe(root, { attributes: true, attributeFilter: ["class"] });
    return () => observer.disconnect();
  }, []);

  // One transform animation over exactly one half: the compositor runs it, so nothing happens per frame here.
  useLayoutEffect(() => {
    const node = track.current;
    if (!node || !halfWidth || typeof node.animate !== "function") {
      // Standing still: no loop.
      animation.current?.cancel();
      animation.current = null;
      return;
    }
    const duration = crawlDurationMs(halfWidth, night ? CRAWL_NIGHT_PX_PER_S : CRAWL_PX_PER_S);
    if (!duration) return;
    // Carry on from where the old loop was, in pixels.
    const previous = animation.current;
    let offset = 0;
    if (previous) {
      const matrix = new DOMMatrixReadOnly(getComputedStyle(node).transform === "none" ? undefined : getComputedStyle(node).transform);
      offset = -matrix.m41;
      previous.cancel();
    }
    const next = node.animate(
      [{ transform: "translate3d(0, 0, 0)" }, { transform: `translate3d(${-halfWidth}px, 0, 0)` }],
      { duration, iterations: Infinity, easing: "linear" },
    );
    next.currentTime = crawlResumeAt(offset, halfWidth, duration);
    if (isOpen.current) next.pause();
    animation.current = next;
  }, [halfWidth, night]);
  useEffect(() => () => { animation.current?.cancel(); animation.current = null; }, []);

  // A tap pauses it where it is; closing the card carries on.
  useEffect(() => {
    const running = animation.current;
    if (!running) return;
    if (open) running.pause();
    else if (running.playState === "paused") running.play();
  }, [open]);

  const copy = (hiddenCopy: boolean, round: number) => items.map(item => (
    <span key={`${round}:${item.id}`} className="flex shrink-0 items-center">
      <button
        type="button"
        tabIndex={hiddenCopy ? -1 : undefined}
        aria-hidden={hiddenCopy || undefined}
        aria-label={hiddenCopy ? undefined : `${item.text}. Tap for more.`}
        onClick={() => setOpen(item)}
        className="flex h-full shrink-0 items-center gap-2.5 pl-1 text-left"
      >
        <span className="flex h-7 w-7 shrink-0 items-center justify-center"><TickerGlyph icon={item.icon} /></span>
        <span className={`whitespace-nowrap ${KIOSK_TEXT.rowCompact}`}>{item.text}</span>
        {/* The dot is part of the line's button, so the whole strip is tappable. */}
        {!still && <span aria-hidden className="ml-2.5 mr-4 h-1.5 w-1.5 shrink-0 rounded-full bg-current opacity-40" />}
      </button>
    </span>
  ));
  const halfContent = (hiddenCopy: boolean) => Array.from({ length: repeats }, (_, round) => copy(hiddenCopy || round > 0, round));

  return (
    <>
      <div
        ref={strip}
        role="region"
        aria-label="News"
        className={`relative w-full min-w-0 shrink-0 overflow-hidden rounded-2xl ${GLASS} ${className}`}
        style={{ height: TICKER_HEIGHT[size] }}
        data-kiosk-ticker={still ? "still" : "crawl"}
      >
        <div ref={track} className="flex h-full w-max items-center" style={{ willChange: "transform" }}>
          <div ref={half} className={`flex h-full shrink-0 items-center ${still ? "px-3" : ""}`}>{halfContent(false)}</div>
          {!still && <div aria-hidden className="flex h-full shrink-0 items-center">{halfContent(true)}</div>}
        </div>
      </div>
      {open && <TickerDetail item={open} onClose={close} />}
    </>
  );
}

function FadeTicker({ items, size, reduced, className }: { items: TickerItem[]; size: keyof typeof TICKER_HEIGHT; reduced: boolean; className: string }) {
  const [index, setIndex] = useState(0);
  const [visible, setVisible] = useState(true);
  const { open, setOpen, close } = useDetail(false);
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

  const paused = !!open || items.length < 2;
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

  const item = items[index % items.length];
  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(item)}
        aria-label={`${item.text}. Tap for more.`}
        className={`flex w-full min-w-0 shrink-0 items-center gap-3 overflow-hidden rounded-2xl px-4 text-left ${GLASS} ${className}`}
        style={{ height: TICKER_HEIGHT[size] }}
        data-kiosk-ticker="fade"
      >
        <span
          aria-live="off"
          className={`flex min-w-0 flex-1 items-center gap-3 ${reduced ? "" : "transition-opacity ease-in-out"}`}
          style={{ opacity: visible ? 1 : 0, transitionDuration: reduced ? undefined : `${FADE_MS}ms` }}
        >
          <span className="flex h-7 w-7 shrink-0 items-center justify-center"><TickerGlyph icon={item.icon} /></span>
          <FitText className={`min-w-0 flex-1 ${KIOSK_TEXT.rowCompact}`} min={0.75}>{item.text}</FitText>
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
