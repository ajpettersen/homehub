import { FitBlock, FitText } from "./KioskFitText";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { celebrateStars } from "@/lib/kioskCelebrate";
import { cheer } from "@/lib/kioskCheers";
import { createPortal } from "react-dom";
import { Check, ChevronLeft, ChevronRight, Flame, PartyPopper, Play, Undo2, X } from "lucide-react";
import { getResolvedTimeZone } from "@/lib/dateOnly";
import { canStartAt, isMorningRoutine, nextSpanAfter, openSpanAt, routineClock, routineWindow, type RoutineDay, type RoutineSpan } from "@/lib/routineWindow";
import { StarBadge } from "./StarBadge";
import { KIOSK_TAP, KIOSK_TEXT } from "./kioskSizes";
import { routineIcon } from "./routineIcons";
import { PersonAvatar } from "@/components/PersonAvatar";

// Kids' routines on the wall screen (set up in Settings → Kids' routines).
// Kids → Routines shows one card per kid's routine that's open now (not
// tonight's bedtime at 8 am), plus "Next: Bedtime 7:30"; tapping a card opens
// a full-screen view with one step at a time (big picture, big words, Done).
// When a routine's window opens the screen pops it up, and Home keeps a small
// "Morning · 2 left" pill while it's open (lib/kioskPopups.ts).
// When it's open is lib/routineWindow.ts's rule: on a day off a morning
// routine opens with the first kid's Hatch wake-up, or a kid's Start (a card
// with a Start button in its place here), never at its set time.
// Nothing scrolls: cards have a fixed height and page with Back/Next.

/** `onlyWhen`: a step shown only on snowy or cold days (the server leaves it out on other days). */
export interface KioskRoutineStep { id: string; text: string; icon: string; done: boolean; onlyWhen?: "snow_or_cold" }
export interface KioskRoutine {
  id: string;
  name: string;
  kidName: string;
  kidColor: string | null;
  startsAt: string;
  endsAt: string;
  points: number;
  streak: number;
  finished: boolean;
  /** When a kid tapped Start today ("HH:MM"; a morning routine on a day off), else null. Missing from older servers. */
  startedAt?: string | null;
  steps: KioskRoutineStep[];
}
export interface KioskRoutines {
  routines: KioskRoutine[];
  /** Today, for when each routine is open (lib/routineWindow.ts): a school day or not, and the kids' first Hatch wake-up. */
  day: RoutineDay;
  /** Ticks a step done or not; resolves to what the server said (null = failed). */
  mark: (routineId: string, stepId: string, done: boolean) => Promise<{ justFinished: boolean; pointsEarned: number } | null>;
  /** Start on a day off: opens the routine now for every kid in it. Resolves to whether it opened. */
  start: (routineId: string) => Promise<boolean>;
  reload: () => void;
}

const POLL_MS = 60_000;

/** Today's routines, polled every minute (and right after a tick). Empty until paired. */
export function useKioskRoutines(enabled: boolean, day: RoutineDay): KioskRoutines {
  const [routines, setRoutines] = useState<KioskRoutine[]>([]);
  // What the screen thinks of today goes with every tick and Start: the server also counts a day off
  // when the screen's isSchoolDay says so (a family calendar's "no school" event it doesn't read).
  const schoolDay = day.schoolDay;
  const timeZone = useMemo(() => getResolvedTimeZone(), []);
  const [nonce, setNonce] = useState(0);
  const reload = useCallback(() => setNonce(n => n + 1), []);
  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    const load = async () => {
      try {
        const response = await fetch(`/api/kiosk/routines?timezone=${encodeURIComponent(timeZone)}`, { cache: "no-store" });
        if (response.status === 401) { if (!cancelled) setRoutines([]); return; }
        if (!response.ok) return;
        const body = await response.json() as { routines?: KioskRoutine[] };
        if (!cancelled && Array.isArray(body.routines)) setRoutines(body.routines);
      } catch {
        // Keep what's shown; the next poll tries again.
      }
    };
    void load();
    const timer = window.setInterval(() => void load(), POLL_MS);
    return () => { cancelled = true; window.clearInterval(timer); };
  }, [enabled, timeZone, nonce]);

  const latest = useRef(routines);
  latest.current = routines;
  const mark = useCallback(async (routineId: string, stepId: string, done: boolean) => {
    const kidName = latest.current.find(routine => routine.id === routineId)?.kidName ?? null;
    // Shown at once; the server's answer (or the next poll) settles it.
    setRoutines(list => list.map(routine => routine.id !== routineId ? routine : {
      ...routine, steps: routine.steps.map(step => step.id === stepId ? { ...step, done } : step),
    }));
    try {
      const response = await fetch(`/api/kiosk/routines/${encodeURIComponent(routineId)}/steps/${encodeURIComponent(stepId)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ done, timezone: timeZone, schoolDay }),
      });
      const body = await response.json().catch(() => null) as { justFinished?: boolean; pointsEarned?: number } | null;
      reload();
      if (!response.ok) return null;
      const result = { justFinished: body?.justFinished === true, pointsEarned: Number(body?.pointsEarned ?? 0) };
      // Finished here (the routine view, the School morning view): stars fly from the last tap to the kid's chip.
      if (result.justFinished) {
        celebrateStars({ kidName, stars: result.pointsEarned });
        cheer({ name: kidName, stars: result.pointsEarned });
      }
      return result;
    } catch {
      reload();
      return null;
    }
  }, [timeZone, schoolDay, reload]);

  const start = useCallback(async (routineId: string) => {
    const routine = latest.current.find(item => item.id === routineId);
    if (!routine) return false;
    try {
      const response = await fetch(`/api/kiosk/routines/${encodeURIComponent(routineId)}/start`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ timezone: timeZone, schoolDay }),
      });
      const body = await response.json().catch(() => null) as { startedAt?: string | null } | null;
      if (response.ok && typeof body?.startedAt === "string") {
        // Open at once for every kid in it, as the server recorded (it keeps the latest Start); the reload settles it.
        const startedAt = body.startedAt;
        setRoutines(list => list.map(item => item.name === routine.name && isMorningRoutine(item.startsAt) ? { ...item, startedAt } : item));
      }
      reload();
      return response.ok;
    } catch {
      reload();
      return false;
    }
  }, [timeZone, schoolDay, reload]);

  return useMemo(() => ({ routines, day, mark, start, reload }), [routines, day, mark, start, reload]);
}

/**
 * The summary's routines (progress only, polled every minute) with this screen's latest Start times laid
 * over them, so a routine a kid just started never pops up or misses Home's pill while the summary catches up.
 */
export function withStartedAt(summaryRoutines: unknown[] | undefined, routines: KioskRoutine[]): unknown[] {
  const started = new Map(routines.filter(routine => routine.startedAt).map(routine => [routine.id, routine.startedAt!]));
  return (summaryRoutines ?? []).map(item => {
    const routine = item as { id?: unknown; startedAt?: unknown } | null;
    if (!routine || typeof routine.id !== "string" || typeof routine.startedAt === "string") return item;
    const at = started.get(routine.id);
    return at ? { ...routine, startedAt: at } : item;
  });
}

function minuteOf(now: Date): number {
  return now.getHours() * 60 + now.getMinutes();
}

type RoutineTimes = Pick<KioskRoutine, "startsAt" | "endsAt" | "startedAt">;

/** When it's open now, on the screen's own clock (lib/routineWindow.ts), or null. */
export function routineOpenSpan(routine: RoutineTimes, now: Date, day: RoutineDay): RoutineSpan | null {
  return openSpanAt(routineWindow(routine, day), minuteOf(now));
}

/** Whether a routine is open on the screen's own clock. */
export function routineOpen(routine: RoutineTimes, now: Date, day: RoutineDay): boolean {
  return routineOpenSpan(routine, now, day) !== null;
}

export function timeLabel(time: string): string {
  const [hour, minute] = time.split(":").map(Number);
  return `${hour % 12 || 12}:${String(minute).padStart(2, "0")}${hour < 12 ? " am" : " pm"}`;
}

function doneCount(routine: KioskRoutine): number {
  return routine.finished ? routine.steps.length : routine.steps.filter(step => step.done).length;
}

/** By when they opened, then by kid. */
function ordered(routines: KioskRoutine[], now: Date, day: RoutineDay): KioskRoutine[] {
  const opened = (routine: KioskRoutine) => routineOpenSpan(routine, now, day)?.start ?? 24 * 60;
  return [...routines].sort((a, b) => opened(a) - opened(b) || a.startsAt.localeCompare(b.startsAt) || a.kidName.localeCompare(b.kidName));
}

/** Open routines not yet finished (the Kids switch's count). */
export function openRoutinesLeft(routines: KioskRoutine[], now: Date, day: RoutineDay): number {
  return routines.filter(routine => routineOpen(routine, now, day) && !routine.finished).length;
}

/** A morning routine a kid can Start now (a day off), one per routine name with every kid in it who hasn't finished. */
export interface StartableRoutine { id: string; name: string; kids: Array<{ name: string; color: string | null }> }

export function startableRoutines(routines: KioskRoutine[], now: Date, day: RoutineDay): StartableRoutine[] {
  const minute = minuteOf(now);
  const groups = new Map<string, KioskRoutine[]>();
  for (const routine of routines) {
    if (routine.finished || !canStartAt(routineWindow(routine, day), minute)) continue;
    groups.set(routine.name, [...(groups.get(routine.name) ?? []), routine]);
  }
  return [...groups.values()].map(group => ({ id: group[0].id, name: group[0].name, kids: group.map(routine => ({ name: routine.kidName, color: routine.kidColor })) }));
}

function KidDot({ name, color, size = 40 }: { name: string; color: string | null; size?: number }) {
  // The kid's photo in their colour ring when a parent added one (found by name), else their letter.
  return (
    <PersonAvatar name={name} color={color ?? "#64748b"} label={name.charAt(0).toUpperCase()} className="shrink-0 font-semibold" style={{ width: size, height: size, fontSize: size * 0.45 }} decorative />
  );
}

function ProgressBar({ done, total, light = false }: { done: number; total: number; light?: boolean }) {
  return (
    <div className={`h-2.5 w-full overflow-hidden rounded-full ${light ? "bg-white/25" : "bg-muted"}`}>
      <div className={`h-full rounded-full ${done >= total ? "bg-emerald-500" : "bg-primary"}`} style={{ width: `${total ? Math.round((done / total) * 100) : 0}%` }} />
    </div>
  );
}

// ── Kids → Routines: one card per kid's routine ────────────────────────────

const CARD_HEIGHT = { normal: 148, compact: 120 } as const;
/** The current routine, open with its steps: heading plus a row of step pictures. */
const EXPANDED_HEIGHT = { normal: 220, compact: 176 } as const;
const STEP_TILE = { normal: 120, compact: 100 } as const;
const STEP_GAP = 10;
const GAP = 12;
const PAGER = 56;

/** The next routine to open later today (the earliest; several kids' share one line). A day off's morning shows only once a Hatch wake-up will open it. */
export function nextRoutine(routines: KioskRoutine[], now: Date, day: RoutineDay): { name: string; startsAt: string } | null {
  const minute = minuteOf(now);
  const later = routines.flatMap(routine => {
    const span = nextSpanAfter(routineWindow(routine, day), minute);
    return span ? [{ name: routine.name, start: span.start }] : [];
  }).sort((a, b) => a.start - b.start);
  return later[0] ? { name: later[0].name, startsAt: routineClock(later[0].start) } : null;
}

/** "Next: Bedtime 7:30 pm", one fixed line. */
const NEXT_ROW = 48;

export function RoutinesSection({ data, now, glass, compact, wide }: { data: KioskRoutines; now: Date; glass: string; compact: boolean; wide: boolean }) {
  // Only what's open now; the rest of the day is one "Next" line. On a day off a morning routine nobody has
  // started is a card with Start in its place (one per routine, every kid in it).
  const list = useMemo(() => ordered(data.routines.filter(routine => routineOpen(routine, now, data.day)), now, data.day), [data.routines, now, data.day]);
  const startable = useMemo(() => startableRoutines(data.routines, now, data.day), [data.routines, now, data.day]);
  const next = nextRoutine(data.routines, now, data.day);
  const [openId, setOpenId] = useState<string | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  useLayoutEffect(() => {
    const element = box.current;
    if (!element) return;
    const measure = () => setSize({ width: element.clientWidth, height: element.clientHeight });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  const cardHeight = compact ? CARD_HEIGHT.compact : CARD_HEIGHT.normal;
  const expandedHeight = compact ? EXPANDED_HEIGHT.compact : EXPANDED_HEIGHT.normal;
  const cols = size.width >= 1100 ? 3 : size.width >= 640 || wide ? 2 : 1;
  const roomAll = size.height - (next ? NEXT_ROW + GAP : 0);
  // The routine going now that isn't finished is open across the top with every step as a picture to tap
  // (family survey, 2026-12-15: collapsed cards hid the steps). Only when a card row still fits below it.
  // A kid partway through is most likely the one at the screen, so a started routine comes before one not begun.
  const current = list.find(routine => !routine.finished && doneCount(routine) > 0) ?? list.find(routine => !routine.finished) ?? null;
  const rowsIn = (room: number, height: number) => Math.max(0, Math.floor((room + GAP) / (height + GAP)));
  const restCount = list.length - 1 + startable.length;
  const under = roomAll - expandedHeight - GAP;
  // A card row still fits below it, and when the cards need more rows than that, Back / Next fits too (at the
  // compact card's height, which the cards then wear): the short laptop window had Back / Next over the cards.
  const roomUnder = restCount <= 0 || (rowsIn(under, cardHeight) >= 1
    && (rowsIn(under, CARD_HEIGHT.compact) * cols >= restCount || rowsIn(under - PAGER - GAP, CARD_HEIGHT.compact) >= 1));
  const expanded = current && roomAll >= expandedHeight && roomUnder ? current : null;
  const rest: Array<KioskRoutine | StartableRoutine> = [...(expanded ? list.filter(routine => routine !== expanded) : list), ...startable];
  const space = roomAll - (expanded ? expandedHeight + GAP : 0);
  // Rows that really fit (none, if none does), so a full-height row that doesn't fit gives way to compact ones.
  const pageOf = (height: number) => {
    const all = rowsIn(space, height) * cols >= rest.length;
    return { all, perPage: all ? rest.length : rowsIn(space - PAGER - GAP, height) * cols };
  };
  // Under the open routine the cards may not get a second row at full height (the landscape tablet
  // with many routines open): the compact card then, rather than a band of empty photo above Back / Next.
  const full = pageOf(cardHeight);
  const tight = !compact && !full.all ? pageOf(CARD_HEIGHT.compact) : null;
  const useTight = !!tight && (tight.all || tight.perPage > full.perPage);
  const cardsCompact = compact || useTight;
  const rowHeight = useTight ? CARD_HEIGHT.compact : cardHeight;
  // A window too short for even one row and Back / Next still gets a row of cards, as before.
  const perPage = Math.max(cols, (useTight && tight ? tight : full).perPage);
  const pages = Math.max(1, Math.ceil(rest.length / Math.max(1, perPage)));
  const [page, setPage] = useState(0);
  const shownPage = Math.min(page, pages - 1);
  const shown = rest.slice(shownPage * perPage, shownPage * perPage + perPage);
  // The full-screen steps only while it's open (a window that closes underneath it closes the view).
  const opened = openId ? data.routines.find(routine => routine.id === openId && routineOpen(routine, now, data.day)) ?? null : null;

  return (
    <div ref={box} className="flex h-full min-h-0 flex-col gap-3 overflow-hidden">
      {next && (
        <p className={`flex min-w-0 max-w-full shrink-0 items-center gap-2 self-start rounded-full px-5 ${glass} ${KIOSK_TEXT.body}`} style={{ height: NEXT_ROW }}>
          <span className="text-muted-foreground">Next:</span>
          <FitText className="font-medium" min={0.8}>{next.name}</FitText>
          <span className={`shrink-0 ${KIOSK_TEXT.meta}`}>{timeLabel(next.startsAt)}</span>
        </p>
      )}
      {rest.length === 0 && !expanded ? (
        <p className={`shrink-0 rounded-3xl px-5 py-4 ${glass} ${KIOSK_TEXT.body} text-muted-foreground`}>
          {data.routines.length === 0 ? "No routines today. A parent can set them up in the HomeHub app."
            : next || data.routines.some(routine => !routine.finished) ? "No routine right now." : "All done with routines for today."}
        </p>
      ) : (
        <>
          {expanded && <ExpandedRoutine routine={expanded} mark={data.mark} glass={glass} compact={compact} height={expandedHeight} onOpen={() => setOpenId(expanded.id)} />}
          <div className="grid min-h-0 content-start gap-3" style={{ gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))`, gridAutoRows: rowHeight }}>
            {shown.map(routine => "steps" in routine
              ? <RoutineCard key={routine.id} routine={routine} now={now} day={data.day} glass={glass} compact={cardsCompact} onOpen={() => setOpenId(routine.id)} />
              : <StartCard key={`start:${routine.name}`} routine={routine} start={data.start} glass={glass} compact={cardsCompact} />)}
          </div>
          {/* Under the open routine the pager follows the cards: a short page leaves photo below it, not empty glass above it. */}
          {pages > 1 && (
            <div className={`${expanded ? "" : "mt-auto "}flex shrink-0 items-center justify-between gap-3`} style={{ height: PAGER }}>
              <button type="button" disabled={shownPage === 0} onClick={() => setPage(shownPage - 1)} style={{ minHeight: KIOSK_TAP }}
                className={`flex items-center gap-1 rounded-2xl px-4 ${glass} ${KIOSK_TEXT.button} disabled:opacity-40`}><ChevronLeft className="h-5 w-5" /> Back</button>
              {/* Straight on the photo: the wall screen's ON_PHOTO shadow keeps it readable on a bright picture. */}
              <span className={`${KIOSK_TEXT.meta} tabular-nums text-white [text-shadow:0_2px_16px_rgb(0_0_0/0.45)]`}>{shownPage + 1} of {pages}</span>
              <button type="button" disabled={shownPage >= pages - 1} onClick={() => setPage(shownPage + 1)} style={{ minHeight: KIOSK_TAP }}
                className={`flex items-center gap-1 rounded-2xl px-4 ${glass} ${KIOSK_TEXT.button} disabled:opacity-40`}>Next <ChevronRight className="h-5 w-5" /></button>
            </div>
          )}
        </>
      )}
      {opened && <RoutineSteps routine={opened} mark={data.mark} compact={compact} onClose={() => setOpenId(null)} />}
    </div>
  );
}

/** The current routine, open: who and what, then every step as a picture to tap (tick or untick), "+N" past the width. */
function ExpandedRoutine({ routine, mark, glass, compact, height, onOpen }: {
  routine: KioskRoutine; mark: KioskRoutines["mark"]; glass: string; compact: boolean; height: number; onOpen: () => void;
}) {
  const [ref, setRef] = useState<HTMLUListElement | null>(null);
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    if (!ref) return;
    const measure = () => setWidth(ref.clientWidth);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(ref);
    return () => observer.disconnect();
  }, [ref]);
  const done = doneCount(routine);
  const tile = compact ? STEP_TILE.compact : STEP_TILE.normal;
  const fits = Math.max(1, Math.floor((width + STEP_GAP) / (tile + STEP_GAP)));
  const shown = routine.steps.length > fits ? routine.steps.slice(0, fits - 1) : routine.steps;
  const more = routine.steps.length - shown.length;
  // A short routine's tiles widen (up to half again the full-size tile) so the row doesn't leave half the card
  // empty, and their names get the room to finish in the lines they have.
  const slots = shown.length + (more > 0 ? 1 : 0);
  const tileWidth = more > 0 ? tile : Math.max(tile, Math.min(Math.round(STEP_TILE.normal * 1.5), Math.floor((width - STEP_GAP * (slots - 1)) / Math.max(1, slots))));
  return (
    <section className={`flex shrink-0 min-w-0 flex-col gap-2 overflow-hidden rounded-[1.75rem] px-5 py-3 ${glass}`} style={{ height }}
      aria-label={`${routine.kidName}, ${routine.name}: ${done} of ${routine.steps.length} done`}>
      <button type="button" onClick={onOpen} className="flex min-w-0 shrink-0 items-center gap-3 text-left active:opacity-70">
        <KidDot name={routine.kidName} color={routine.kidColor} size={compact ? 36 : 44} />
        <span className="min-w-0 flex-1">
          {/* Laid out like a routine card: name and badges on one line, the routine under them at full width. */}
          <span className="flex min-w-0 items-center gap-3">
            <span className="min-w-0 flex-1">
              <FitText className={`${compact ? KIOSK_TEXT.rowCompact : KIOSK_TEXT.row} font-semibold`} min={0.8}>{routine.kidName}</FitText>
            </span>
            <StarBadge stars={routine.points} size={compact ? "sm" : "md"} />
            {routine.streak > 0 && (
              <span className={`flex shrink-0 items-center gap-1 rounded-full bg-orange-100 px-2.5 py-1 text-orange-700 dark:bg-orange-500/20 dark:text-orange-200 ${KIOSK_TEXT.meta}`} aria-label={`${routine.streak} days in a row`}>
                <Flame className="h-4 w-4" aria-hidden="true" /> {routine.streak}
              </span>
            )}
          </span>
          {/* One run of words: the name gets smaller, then wraps between words, and the count stays whole after it. */}
          <FitText className={`${KIOSK_TEXT.meta} text-muted-foreground`} min={0.8}>
            {routine.name}<span className="whitespace-nowrap">&nbsp;· {done} of {routine.steps.length}</span>
          </FitText>
        </span>
      </button>
      <ul ref={setRef} className="flex min-h-0 flex-1 items-stretch" style={{ gap: STEP_GAP }}>
        {width > 0 && shown.map(step => {
          const Icon = routineIcon(step.icon);
          return (
            <li key={step.id} className="flex shrink-0" style={{ width: tileWidth }}>
              <button type="button" onClick={() => void mark(routine.id, step.id, !step.done)} aria-pressed={step.done}
                aria-label={`${step.text}${step.done ? ", done" : ""}`}
                className={`relative flex w-full flex-col items-center justify-center gap-1 rounded-2xl border-2 px-1 active:scale-95 ${step.done ? "border-emerald-500/60 bg-emerald-500/10" : "border-border/70 bg-background/50"}`}>
                <Icon className={`${compact ? "h-9 w-9" : "h-11 w-11"} ${step.done ? "text-emerald-600 dark:text-emerald-400" : "text-primary"}`} aria-hidden="true" />
                {/* The whole step, wrapping and getting smaller until it fits the tile (16px down to 12px), never "…". */}
                <FitBlock className={`min-h-0 w-full shrink text-center ${step.done ? "text-muted-foreground line-through" : ""}`} max={16} min={12} lineHeight={1.2}>{step.text}</FitBlock>
                {step.done && <span className="absolute right-1.5 top-1.5 flex h-6 w-6 items-center justify-center rounded-full bg-emerald-500 text-white"><Check className="h-4 w-4" aria-hidden="true" /></span>}
              </button>
            </li>
          );
        })}
        {width > 0 && more > 0 && (
          <li className="flex shrink-0" style={{ width: tileWidth }}>
            <button type="button" onClick={onOpen} aria-label={`${more} more steps`}
              className={`flex w-full items-center justify-center rounded-2xl bg-muted/70 text-primary active:bg-muted ${KIOSK_TEXT.button}`}>+{more}</button>
          </li>
        )}
      </ul>
    </section>
  );
}

function RoutineCard({ routine, now, day, glass, compact, onOpen }: { routine: KioskRoutine; now: Date; day: RoutineDay; glass: string; compact: boolean; onOpen: () => void }) {
  // Its window today: the set one, or from the Hatch wake-up or a kid's Start.
  const span = routineOpenSpan(routine, now, day);
  const open = span !== null;
  const done = doneCount(routine);
  const next = routine.steps.find(step => !step.done);
  const NextIcon = next ? routineIcon(next.icon) : Check;
  return (
    <button type="button" onClick={onOpen}
      className={`flex min-w-0 flex-col justify-between gap-2 overflow-hidden rounded-[1.75rem] px-5 py-3 text-left active:scale-[0.99] ${glass} ${open || routine.finished ? "" : "opacity-75"}`}
      aria-label={`${routine.kidName}, ${routine.name}: ${routine.finished ? "finished" : `${done} of ${routine.steps.length} done`}`}>
      <div className="flex min-w-0 items-center gap-3">
        <KidDot name={routine.kidName} color={routine.kidColor} size={compact ? 36 : 44} />
        <div className="min-w-0 flex-1">
          {/* The kid's name shares its line with the badges; the routine and its window run the full width under
              them (beside the badges they had a sliver on the portrait tablet's two columns). */}
          <div className="flex min-w-0 items-center gap-3">
            <div className="min-w-0 flex-1">
              <FitText className={`${compact ? KIOSK_TEXT.rowCompact : KIOSK_TEXT.row} font-semibold`} min={0.8}>{routine.kidName}</FitText>
            </div>
            <StarBadge stars={routine.points} size={compact ? "sm" : "md"} />
            {routine.streak > 0 && (
              <span className={`flex shrink-0 items-center gap-1 rounded-full bg-orange-100 px-2.5 py-1 text-orange-700 dark:bg-orange-500/20 dark:text-orange-200 ${KIOSK_TEXT.meta}`} aria-label={`${routine.streak} days in a row`}>
                <Flame className="h-4 w-4" aria-hidden="true" /> {routine.streak}
              </span>
            )}
          </div>
          {/* A long routine name gets smaller, then wraps between words; the window after it always shows, whole.
              (One run of words: a separate column for the name couldn't wrap and ran under the time.) */}
          <FitText className={`${KIOSK_TEXT.meta} text-muted-foreground`} min={0.8}>
            {routine.name}<span className="whitespace-nowrap">&nbsp;· {timeLabel(span ? routineClock(span.start) : routine.startsAt)}–{timeLabel(span ? routineClock(span.end) : routine.endsAt)}</span>
          </FitText>
        </div>
      </div>
      <div className="flex min-w-0 items-center gap-3">
        <span className={`shrink-0 ${KIOSK_TEXT.meta}`}>{routine.finished ? "All done" : `${done} of ${routine.steps.length}`}</span>
        <ProgressBar done={done} total={routine.steps.length} />
        {!compact && !routine.finished && next && <NextIcon className="h-6 w-6 shrink-0 text-muted-foreground" aria-hidden="true" />}
        {routine.finished && <Check className="h-6 w-6 shrink-0 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />}
      </div>
    </button>
  );
}

/** Faces on a Start card before "+N" (a School morning shows at most four kids). */
const START_FACES = 4;

/**
 * A morning routine on a day off that isn't open (nobody started it, or its window has closed): who's in
 * it, its name, and a calm Start. Any kid may tap it; it opens for all of them (the server records it).
 */
function StartCard({ routine, start, glass, compact }: { routine: StartableRoutine; start: KioskRoutines["start"]; glass: string; compact: boolean }) {
  const [busy, setBusy] = useState(false);
  // Every kid's face up to four (the most a morning has), so a kid who can't read finds their own; "+N" past that.
  const shownKids = routine.kids.slice(0, START_FACES);
  const size = compact ? 32 : 40;
  const tap = async () => {
    if (busy) return;
    setBusy(true);
    await start(routine.id);
    setBusy(false);
  };
  return (
    // Laid out like a routine card: who and what across the top, then how it stands and the one thing to do.
    // Two rows, so four faces and Start never squeeze a long name into a sliver (the portrait tablet's 2 columns).
    <div className={`flex min-w-0 flex-col justify-between gap-2 overflow-hidden rounded-[1.75rem] px-5 py-3 ${glass}`}
      aria-label={`${routine.name}: no school today. ${routine.kids.map(kid => kid.name).join(", ")}.`}>
      <div className="flex min-w-0 items-center gap-3">
        <span className="flex shrink-0 items-center" aria-hidden="true">
          {shownKids.map((kid, index) => (
            <span key={kid.name} className="rounded-full ring-2 ring-background/70" style={{ marginLeft: index ? -size * 0.3 : 0 }}>
              <KidDot name={kid.name} color={kid.color} size={size} />
            </span>
          ))}
          {routine.kids.length > shownKids.length && <span className={`ml-1 ${KIOSK_TEXT.meta} text-muted-foreground`}>+{routine.kids.length - shownKids.length}</span>}
        </span>
        <div className="min-w-0 flex-1">
          <FitText className={`${compact ? KIOSK_TEXT.rowCompact : KIOSK_TEXT.row} font-semibold`} min={0.8}>{routine.name}</FitText>
        </div>
      </div>
      <div className="flex min-w-0 items-center gap-3">
        <div className="min-w-0 flex-1">
          <FitText className={`${KIOSK_TEXT.meta} text-muted-foreground`} min={0.8}>No school today</FitText>
        </div>
        <button type="button" onClick={() => void tap()} disabled={busy} style={{ minHeight: KIOSK_TAP }}
          className={`flex shrink-0 items-center gap-2 rounded-2xl border-2 border-primary/40 bg-background/60 px-5 text-primary active:scale-95 disabled:opacity-60 ${KIOSK_TEXT.button}`}>
          <Play className="h-5 w-5" aria-hidden="true" /> Start
        </button>
      </div>
    </div>
  );
}

// ── One step at a time ──────────────────────────────────────────────────────

const CELEBRATE_MS = 3500;

/** Full screen, over everything: the current step big, Done, Back, and a row of what's left. */
export function RoutineSteps({ routine, mark, compact, onClose }: {
  routine: KioskRoutine; mark: KioskRoutines["mark"]; compact: boolean; onClose: () => void;
}) {
  const [celebrate, setCelebrate] = useState<{ points: number } | null>(null);
  const [busy, setBusy] = useState(false);
  const current = routine.steps.find(step => !step.done) ?? null;
  const index = current ? routine.steps.indexOf(current) : routine.steps.length;
  const previous = index > 0 ? routine.steps[index - 1] : null;
  const left = routine.steps.slice(index + 1);

  useEffect(() => {
    if (!celebrate) return;
    const timer = window.setTimeout(onClose, CELEBRATE_MS);
    return () => window.clearTimeout(timer);
  }, [celebrate, onClose]);

  const done = async () => {
    if (!current || busy) return;
    setBusy(true);
    const result = await mark(routine.id, current.id, true);
    setBusy(false);
    if (result?.justFinished) setCelebrate({ points: result.pointsEarned });
  };
  const back = async () => {
    if (!previous || busy || routine.finished) return;
    setBusy(true);
    await mark(routine.id, previous.id, false);
    setBusy(false);
  };

  const Icon = current ? routineIcon(current.icon) : PartyPopper;
  const finishedView = celebrate || routine.finished || !current;
  const iconSize = compact ? "h-28 w-28" : "h-44 w-44";

  return createPortal(
    <div data-kiosk-routine-view className="fixed inset-0 z-[60] flex flex-col overflow-hidden bg-background/95 p-5 text-foreground backdrop-blur-xl" role="dialog" aria-modal="true" aria-label={`${routine.kidName}'s ${routine.name}`}>
      <div className="flex shrink-0 items-center gap-3">
        <KidDot name={routine.kidName} color={routine.kidColor} size={48} />
        <div className="min-w-0 flex-1">
          <FitText className="text-2xl font-semibold" min={0.7}>{routine.kidName} · {routine.name}</FitText>
          <p className={`${KIOSK_TEXT.meta} text-muted-foreground`}>{finishedView ? "All done" : `Step ${index + 1} of ${routine.steps.length}`}</p>
        </div>
        <StarBadge stars={routine.points} />
        {routine.streak > 0 && (
          <span className="flex shrink-0 items-center gap-1 rounded-full bg-orange-100 px-3 py-1.5 text-lg font-semibold text-orange-700 dark:bg-orange-500/20 dark:text-orange-200">
            <Flame className="h-5 w-5" aria-hidden="true" /> {routine.streak} {routine.streak === 1 ? "day" : "days"}
          </span>
        )}
        <button type="button" onClick={onClose} style={{ minHeight: KIOSK_TAP, minWidth: KIOSK_TAP }} aria-label="Close"
          className={`flex shrink-0 items-center justify-center gap-1 rounded-2xl border-2 border-border bg-muted px-4 ${KIOSK_TEXT.button}`}>
          <X className="h-6 w-6" /> Close
        </button>
      </div>
      <div className="mt-3 shrink-0"><ProgressBar done={doneCount(routine)} total={routine.steps.length} /></div>

      {finishedView ? (
        <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-4 text-center">
          <PartyPopper className={`${iconSize} animate-bounce text-amber-500`} aria-hidden="true" />
          <p className="break-words px-6 text-5xl font-bold leading-tight">{celebrate ? `You did it, ${routine.kidName}!` : "All done for today!"}</p>
          {celebrate && celebrate.points > 0 && <p className="text-3xl font-semibold text-emerald-600 dark:text-emerald-400">+{celebrate.points} ★</p>}
          {routine.streak > 1 && <p className="flex items-center gap-2 text-2xl text-muted-foreground"><Flame className="h-7 w-7 text-orange-500" aria-hidden="true" /> {routine.streak} days in a row</p>}
        </div>
      ) : (
        <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-5 text-center">
          <Icon className={`${iconSize} shrink-0 text-primary`} aria-hidden="true" />
          {/* The whole step: a long one ("Brush your teeth for two whole minutes, top and bottom") wraps and gets
              smaller until it fits, never "…". */}
          <FitBlock className="max-h-[34vh] w-full max-w-4xl font-bold" max={compact ? 36 : 60} min={28} lineHeight={1.15}>{current!.text}</FitBlock>
          <button type="button" onClick={() => void done()} disabled={busy}
            className={`flex items-center gap-3 rounded-full bg-emerald-600 px-12 font-bold text-white shadow-lg active:scale-95 disabled:opacity-60 ${compact ? "h-16 text-2xl" : "h-20 text-3xl"}`}>
            <Check className="h-9 w-9" aria-hidden="true" /> Done
          </button>
        </div>
      )}

      {!finishedView && (
        <div className="flex shrink-0 items-center gap-3" style={{ height: 64 }}>
          <button type="button" onClick={() => void back()} disabled={!previous || busy} style={{ minHeight: KIOSK_TAP }}
            className={`flex shrink-0 items-center gap-2 rounded-2xl border-2 border-border bg-muted px-4 ${KIOSK_TEXT.button} disabled:opacity-40`} aria-label={previous ? `Back: ${previous.text} isn't done` : "Back"}>
            <Undo2 className="h-5 w-5" /> Back
          </button>
          <div className="flex min-w-0 flex-1 items-center justify-end gap-2 overflow-hidden" aria-label={`${left.length} more after this`}>
            {left.length > 0 && <span className={`shrink-0 ${KIOSK_TEXT.meta} text-muted-foreground`}>Then</span>}
            {left.map(step => {
              const StepIcon = routineIcon(step.icon);
              return (
                <span key={step.id} className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl bg-muted" title={step.text}>
                  <StepIcon className="h-6 w-6 text-muted-foreground" aria-hidden="true" />
                </span>
              );
            })}
          </div>
        </div>
      )}
    </div>,
    document.body,
  );
}
