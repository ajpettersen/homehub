// The wall screen's Maintenance tab (owner, 2026-12-23): each home's tasks
// overdue or due in the next two weeks, the main home first, then the cabin
// (vehicles stay in the app). Every task has Done: a grown-up's Done marks it
// done (Undo for a few seconds); a kids' job's Done waits for a parent's OK,
// like a paid chore. Server: api-server routes/kioskMaintenance.ts. Only
// titles, due dates and a kids' job's stars and kid reach the screen.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AlarmClock, Check, ChevronLeft, ChevronRight, Hourglass, Loader2, Undo2, Users, Wrench } from "lucide-react";
import { getResolvedTimeZone } from "@/lib/dateOnly";
import { KIOSK_TEXT } from "./kioskSizes";
import { ROW_TYPE, pagesByHeight } from "./kioskTextFit";
import { MEASURER, linesFor, textWidth, useBoxSize, useFontsReady, useMeasured, useSharedStep, useStepNeed } from "./useTextFit";
import { columnGrid } from "./kidChoreColumns";
import { GLASS, Card, Empty, type ScreenShape, useSize } from "./kioskLayout";
import { FitText } from "./KioskFitText";
import { KioskAvatar } from "./KioskAvatar";
import { StarBadge } from "./StarBadge";
import { UNDO_SHOW_MS } from "./KioskChoreRow";
import { WhoDidItSheet } from "./KioskWhoDidIt";
import type { KioskKid } from "./KidRequests";
import type { KioskSummary } from "./kioskTypes";
import {
  asksWhoDidIt, maintenanceDueLabel, overdueCount, withRecentTasks,
  type WallMaintenanceData, type WallMaintenanceHome, type WallMaintenanceTask,
} from "./kioskMaintenance";

const REFRESH_MS = 60_000;
const CONFIRM_MS = 4_000;

/**
 * A column's narrowest (one per home); narrower screens stack the homes. Its heading, a task's least height, padding.
 * Landscape lets columns go narrower (`wideMinWidth`), so three homes sit side by side rather than in a 2×2 grid
 * with an empty corner; portrait keeps homes stacked with full-width rows. A short laptop window's rows are
 * shorter (`compactTile`), like Kids → Chores.
 */
const COLUMN_SIZES = { minWidth: 520, wideMinWidth: 380, gap: 12, head: 56, tile: 76, compactTile: 68, pad: 8 } as const;
/** Between the two halves of a lone home's list on a wide screen. */
const SPLIT_GAP = 32;
/** A row narrower than this (30rem, the `@max-[30rem]` in TaskRow) puts a kids' job's stars above Done. */
const NARROW_ROW = 480;

type Load = { kind: "loading" } | { kind: "error" } | { kind: "ready"; data: WallMaintenanceData };
interface RecentDone { homeId: string; task: WallMaintenanceTask; index: number; until: number }

/** What a row can do: Done (with who, for an any-kid job), Undo, and which were just done here. */
interface RowActions {
  done: (task: WallMaintenanceTask, memberId?: string) => Promise<string | null>;
  undo: (task: WallMaintenanceTask) => Promise<string | null>;
  recent: ReadonlySet<string>;
  kids: KioskKid[];
}

export function MaintenanceTab({ summary, shape, onRefresh }: { summary: KioskSummary; shape: ScreenShape; onRefresh: () => void }) {
  const [load, setLoad] = useState<Load>({ kind: "loading" });
  const [recent, setRecent] = useState<RecentDone[]>([]);
  const kids = useMemo(() => summary.kids ?? [], [summary.kids]);

  const fetchList = useCallback(async () => {
    try {
      const response = await fetch(`/api/kiosk/maintenance?timezone=${encodeURIComponent(getResolvedTimeZone())}`, { cache: "no-store" });
      if (!response.ok) throw new Error(String(response.status));
      const data = await response.json() as WallMaintenanceData;
      setLoad({ kind: "ready", data });
    } catch {
      setLoad(current => (current.kind === "ready" ? current : { kind: "error" }));
    }
  }, []);

  // Read on opening, then every minute, but not while Undo is up (the done task would jump away).
  const holding = recent.length > 0;
  useEffect(() => {
    if (holding) return;
    void fetchList();
    const timer = window.setInterval(() => void fetchList(), REFRESH_MS);
    return () => window.clearInterval(timer);
  }, [fetchList, holding]);
  // Undo's time is up: the task leaves (or moves to its next date) with the next read.
  useEffect(() => {
    if (!recent.length) return;
    const next = Math.min(...recent.map(item => item.until));
    const timer = window.setTimeout(() => setRecent(list => list.filter(item => item.until > Date.now())), Math.max(0, next - Date.now()) + 50);
    return () => window.clearTimeout(timer);
  }, [recent]);

  const done = useCallback(async (task: WallMaintenanceTask, memberId?: string): Promise<string | null> => {
    const homeId = load.kind === "ready" ? load.data.homes.find(home => home.tasks.some(t => t.id === task.id))?.id ?? null : null;
    const index = load.kind === "ready" && homeId ? load.data.homes.find(home => home.id === homeId)!.tasks.findIndex(t => t.id === task.id) : 0;
    try {
      const response = await fetch(`/api/kiosk/maintenance/${encodeURIComponent(task.id)}/done`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ timezone: getResolvedTimeZone(), ...(memberId ? { memberId } : {}) }),
      });
      const body = await response.json().catch(() => null) as { error?: string; kidJob?: boolean; undoMs?: number } | null;
      if (!response.ok) {
        void fetchList();
        return body?.error ?? "Couldn't save that. Try again.";
      }
      if (body?.kidJob) {
        // A kid's job now waits for a parent; Kids → Chores shows it too.
        await fetchList();
        onRefresh();
        return null;
      }
      const undoMs = body?.undoMs ?? 0;
      if (undoMs > 0 && homeId) {
        const until = Date.now() + Math.min(UNDO_SHOW_MS, undoMs - 3_000);
        setRecent(list => [...list.filter(item => item.task.id !== task.id), { homeId, task, index, until }]);
      } else {
        await fetchList();
      }
      return null;
    } catch {
      return "No connection. Try again in a moment.";
    }
  }, [load, fetchList, onRefresh]);

  const undo = useCallback(async (task: WallMaintenanceTask): Promise<string | null> => {
    try {
      const response = await fetch(`/api/kiosk/maintenance/${encodeURIComponent(task.id)}/undo`, { method: "POST" });
      const body = await response.json().catch(() => null) as { error?: string } | null;
      setRecent(list => list.filter(item => item.task.id !== task.id));
      return response.ok ? null : body?.error ?? "Couldn't undo that.";
    } catch {
      return "No connection. Try again in a moment.";
    }
  }, []);

  const actions = useMemo<RowActions>(() => ({ done, undo, recent: new Set(recent.map(item => item.task.id)), kids }), [done, undo, recent, kids]);
  const shown = useMemo(() => (load.kind === "ready" ? withRecentTasks(load.data, recent) : null), [load, recent]);

  if (load.kind === "loading") {
    return <Card title="Maintenance" Icon={Wrench}><Empty>Loading…</Empty></Card>;
  }
  if (load.kind === "error" || !shown) {
    return (
      <Card title="Maintenance" Icon={Wrench}>
        <button type="button" onClick={() => { setLoad({ kind: "loading" }); void fetchList(); }} className={`min-h-12 py-2 text-left text-muted-foreground ${KIOSK_TEXT.body}`}>
          This didn't load. Tap to try again.
        </button>
      </Card>
    );
  }
  if (shown.homes.length === 0) {
    return <Card title="Maintenance" Icon={Wrench} tone="green"><Empty>Nothing due in the next two weeks.</Empty></Card>;
  }
  return (
    <section className={`flex h-full flex-col rounded-[1.75rem] px-6 pb-4 pt-3 ${GLASS}`}>
      <HomeColumns homes={shown.homes} today={shown.today} compact={shape.compact} actions={actions} />
    </section>
  );
}

/** One column per home (the main home first): side by side when there's width, stacked when there isn't. */
function HomeColumns({ homes, today, compact, actions }: { homes: WallMaintenanceHome[]; today: string; compact: boolean; actions: RowActions }) {
  const [ref, size] = useSize<HTMLDivElement>();
  const landscape = size.width > size.height;
  const tile = compact ? COLUMN_SIZES.compactTile : COLUMN_SIZES.tile;
  const sizes = { ...COLUMN_SIZES, minWidth: landscape ? COLUMN_SIZES.wideMinWidth : COLUMN_SIZES.minWidth, tile };
  const { cols, rows } = columnGrid(homes.length, size.width, size.height, sizes);
  // Stacked (one column): each home's share of the height follows its tasks, so a short list
  // doesn't hold half the screen empty while a long one pages. Side by side: one height for all.
  // The guesses measure titles in the wall screen's font: guessed again once it has loaded, or when it changes.
  useFontsReady();
  const heights = stackedHeights(homes, cols, rows, size.width, size.height, tile, today);
  // A lone home on a wide screen reads as two halves of one list, not rows a screen wide with Done far from its words.
  const split = homes.length === 1 && landscape && size.width >= 2 * COLUMN_SIZES.wideMinWidth + SPLIT_GAP ? 2 : 1;
  // Every column wears the same type: the smallest any of them needed to show all its tasks.
  const [level, onNeed] = useSharedStep(compact ? 1 : 0, homes.map(home => home.id));
  return (
    <div ref={ref} className="min-h-0 flex-1 overflow-hidden">
      {size.width > 0 && (
        <div className="grid h-full" style={{ gridTemplateColumns: `repeat(${cols},minmax(0,1fr))`, gridTemplateRows: heights.map(height => `${height}px`).join(" "), gap: COLUMN_SIZES.gap }}>
          {homes.map((home, index) => (
            <HomeColumn key={home.id} home={home} today={today} room={heights[Math.floor(index / cols)] - COLUMN_SIZES.head - COLUMN_SIZES.pad}
              split={split} tile={tile} level={level} onNeed={onNeed} actions={actions} />
          ))}
        </div>
      )}
    </div>
  );
}

/** A task row's height, guessed before it's drawn (its title's and its due line's lines at the largest type), for sharing the height. */
function taskHeightGuess(task: WallMaintenanceTask, columnWidth: number, tile: number, today: string): number {
  // The column's padding, Done and the gap beside it, and a kids' job's stars (beside Done, or above it when narrow).
  const rowWidth = columnWidth - 32;
  const starsAbove = !!task.kidJob && rowWidth < NARROW_ROW;
  const titleWidth = rowWidth - 12 - 116 - (task.kidJob && !starsAbove ? 78 : 0);
  // The due line: when, then whose job (an avatar or icon and a name), on one line if they fit.
  const due = textWidth(maintenanceDueLabel(task.dueDate, today), 16, 500) + (task.overdue ? 22 : 0);
  const whose = task.kidJob ? 30 + textWidth("Someone's job", 16, 500) : 0;
  const dueLines = whose && due + 16 + whose > titleWidth ? 2 : 1;
  // Waiting for a parent's OK is taller than Done (about 57 px against 48).
  const side = (task.kidJob?.waiting ? 57 : 48) + (starsAbove ? 36 : 0) + 16;
  return Math.max(tile, side, 16 + 28 * linesFor(task.title, 20, titleWidth, 8) + 24 * dueLines);
}

/**
 * Each grid row's height. Side by side, or several columns, rows are equal. Stacked, the height goes round in
 * whole rows (as guessed): every home gets its heading and first task, then one more task each in turn (the
 * home showing fewest first) while the next one fits, so no home is left room for one and a half rows while
 * another pages. What's left over goes to the homes that still page, else to all, evenly.
 */
function stackedHeights(homes: WallMaintenanceHome[], cols: number, rows: number, width: number, height: number, tile: number, today: string): number[] {
  if (rows <= 0) return [];
  const room = height - (rows - 1) * COLUMN_SIZES.gap;
  const even = () => Array.from({ length: rows }, () => Math.floor(room / rows));
  if (cols !== 1 || rows === 1) return even();
  const chrome = COLUMN_SIZES.head + COLUMN_SIZES.pad;
  const guesses = homes.map(home => home.tasks.map(task => taskHeightGuess(task, width, tile, today)));
  const shown = guesses.map(list => Math.min(1, list.length));
  const shares = guesses.map(list => chrome + (list.length ? list[0] : tile));
  let left = room - shares.reduce((sum, share) => sum + share, 0);
  if (left < 0) return even();
  for (;;) {
    const next = homes.map((_, index) => index)
      .filter(index => shown[index] < guesses[index].length && guesses[index][shown[index]] <= left)
      .sort((a, b) => shown[a] - shown[b] || a - b)[0];
    if (next === undefined) break;
    shares[next] += guesses[next][shown[next]];
    left -= guesses[next][shown[next]];
    shown[next] += 1;
  }
  const paging = homes.map((_, index) => index).filter(index => shown[index] < guesses[index].length);
  const takers = paging.length ? paging : homes.map((_, index) => index);
  takers.forEach((index, order) => { shares[index] += Math.floor(left / takers.length) + (order < left % takers.length ? 1 : 0); });
  return shares;
}

/**
 * Which tasks each screen page shows, one [from, to) per half (`split`). Pages of whole rows fill the halves in
 * reading order; when everything fits on one screen, the halves are balanced rather than the right one left empty.
 */
function screenPages(heights: number[] | null, count: number, room: number, split: number): Array<Array<[number, number]>> {
  if (!heights) return [[[0, count]]];
  const pages = pagesByHeight(heights, room);
  if (split <= 1) return pages.map(range => [range]);
  if (pages.length <= split && count > 1) {
    let best = { at: pages[0][1], tallest: Infinity };
    for (let at = 1; at < count; at++) {
      const left = heights.slice(0, at).reduce((sum, h) => sum + h, 0);
      const right = heights.slice(at).reduce((sum, h) => sum + h, 0);
      if (left <= room && right <= room && Math.max(left, right) < best.tallest) best = { at, tallest: Math.max(left, right) };
    }
    return [[[0, best.at], [best.at, count]]];
  }
  const screens: Array<Array<[number, number]>> = [];
  for (let index = 0; index < pages.length; index += split) screens.push(pages.slice(index, index + split));
  return screens;
}

function HomeColumn({ home, today, room, split, tile, level, onNeed, actions }: {
  home: WallMaintenanceHome; today: string; room: number; split: number; tile: number; level: number; onNeed: (id: string, need: number) => void; actions: RowActions;
}) {
  const [page, setPage] = useState(0);
  const measurer = useRef<HTMLDivElement>(null);
  const [listRef, listSize] = useBoxSize<HTMLDivElement>();
  // A half's width when the list is split in two (the measurer's rows must wrap as the shown ones do).
  const halfWidth = split > 1 ? Math.floor((listSize.width - (split - 1) * SPLIT_GAP) / split) : null;
  // What's measured: the tasks, the column's width and room. Its own step starts again when any changes.
  const content = JSON.stringify([home.tasks.map(task => [task.id, task.title, task.dueDate, task.kidJob]), listSize.width, halfWidth, room, tile]);
  const measured = useMeasured(measurer, `${content}|${level}`);
  const need = useStepNeed(content, level, measured, room * split);
  useEffect(() => { onNeed(home.id, need); }, [home.id, need, onNeed]);
  const pages = screenPages(measured?.heights ?? null, home.tasks.length, room, split);
  const current = Math.min(page, pages.length - 1);
  // Not counting one just done here (it waits with Undo).
  const late = overdueCount({ ...home, tasks: home.tasks.filter(task => !actions.recent.has(task.id)) });
  return (
    <section className="flex min-h-0 min-w-0 flex-col overflow-hidden rounded-3xl border border-border/60 bg-background/45 px-4" aria-label={home.name}>
      <h2 className="flex shrink-0 items-center gap-3 border-b border-border/60" style={{ height: COLUMN_SIZES.head }}>
        <FitText className="min-w-0 flex-1 text-xl font-semibold" min={0.7}>{home.name}</FitText>
        {late > 0 && (
          <span className="flex shrink-0 items-center gap-1 rounded-full bg-destructive/10 px-2.5 py-0.5 text-base font-medium tabular-nums text-destructive dark:bg-destructive/25 dark:text-red-200">
            <AlarmClock className="h-4 w-4" aria-hidden="true" /> {late} overdue
          </span>
        )}
        {pages.length > 1 && (
          <span className="flex shrink-0 items-center gap-1">
            {current > 0 && <button type="button" onClick={() => setPage(current - 1)} aria-label={`${home.name}: earlier tasks`}
              className="flex h-12 w-11 items-center justify-center rounded-2xl bg-muted/70 active:bg-muted"><ChevronLeft className="h-6 w-6" /></button>}
            <button type="button" disabled={current >= pages.length - 1} onClick={() => setPage(current + 1)} aria-label={`${home.name}: more tasks (page ${current + 1} of ${pages.length})`}
              className="flex h-12 w-11 items-center justify-center rounded-2xl bg-primary text-primary-foreground active:bg-primary/90 disabled:opacity-35"><ChevronRight className="h-6 w-6" /></button>
          </span>
        )}
      </h2>
      <div ref={listRef} className="relative min-h-0 flex-1 pt-1">
        {/* Every task at this step, unseen, to measure. */}
        <div className={MEASURER} aria-hidden="true" style={halfWidth ? { width: halfWidth } : undefined}>
          <div ref={measurer} className="flex flex-col">
            {home.tasks.map(task => <TaskRow key={task.id} task={task} today={today} tile={tile} level={level} actions={actions} still />)}
          </div>
        </div>
        <div className="grid" style={{ gridTemplateColumns: `repeat(${split},minmax(0,1fr))`, columnGap: SPLIT_GAP }}>
          {pages[current].map(([from, to], half) => (
            <ul key={half} className="flex min-w-0 flex-col">
              {home.tasks.slice(from, to).map(task => <li key={task.id}><TaskRow task={task} today={today} tile={tile} level={level} actions={actions} /></li>)}
            </ul>
          ))}
        </div>
      </div>
    </section>
  );
}

/**
 * A task: its whole title (it wraps, never "…"), when it's due, whose job it is for a kids' job, its stars, and
 * Done. `still`: the measurer's copy, with a stand-in the size of Done.
 */
function TaskRow({ task, today, tile, level, actions, still = false }: { task: WallMaintenanceTask; today: string; tile: number; level: number; actions: RowActions; still?: boolean }) {
  const justDone = actions.recent.has(task.id);
  const job = task.kidJob;
  const kid = job?.kidId ? actions.kids.find(candidate => candidate.id === job.kidId) ?? null : null;
  const doneBy = job?.doneById ? actions.kids.find(candidate => candidate.id === job.doneById) ?? null : null;
  return (
    // A narrow column (three homes side by side) puts the stars above Done, as Kids → Chores does, so the title keeps its width.
    <div className="@container flex w-full items-center gap-3 border-b border-border/60 py-2" style={{ minHeight: tile }}>
      <div className="min-w-0 flex-1">
        <p data-fit-text className={`break-words ${ROW_TYPE[level]} ${justDone ? "text-muted-foreground line-through" : ""}`}>{task.title}</p>
        {/* No "·" between when and whose: on a narrow column the second part wraps, and a dot would start its line. */}
        <p className={`flex flex-wrap items-center gap-x-4 text-base font-medium ${task.overdue && !justDone ? "text-destructive dark:text-red-300" : "text-muted-foreground"}`}>
          <span className="flex items-center gap-1.5">
            {task.overdue && !justDone && <AlarmClock className="h-4 w-4 shrink-0" aria-hidden="true" />}
            <span>{justDone ? "Done" : maintenanceDueLabel(task.dueDate, today)}</span>
          </span>
          {job && !justDone && (
            <span className="flex items-center gap-1.5 text-muted-foreground">
              {kid
                ? <><KioskAvatar memberId={kid.id} name={kid.name} initials={kid.initials} color={kid.color} className="h-6 w-6 text-[10px] font-semibold" /><span>{kid.name}'s job</span></>
                : <><Users className="h-4 w-4" aria-hidden="true" /><span>Any kid</span></>}
            </span>
          )}
        </p>
      </div>
      <div className="flex shrink-0 items-center gap-3 @max-[30rem]:flex-col @max-[30rem]:gap-1">
        {job && <StarBadge stars={job.stars} />}
        {/* The measurer's copy draws Waiting as it is (it's taller than Done, and nothing in it can be tapped). */}
        {job?.waiting
          ? <Waiting kidName={doneBy?.name ?? null} />
          : still
            ? <span className="block h-12 w-[7.25rem] shrink-0" />
            : <TaskDone task={task} actions={actions} />}
      </div>
    </div>
  );
}

/** A kid did this job: it waits for a parent's OK in the app. The same size as Done, so nothing re-wraps. */
function Waiting({ kidName }: { kidName: string | null }) {
  return (
    <span className="flex min-h-12 w-[7.25rem] shrink-0 flex-col items-center justify-center rounded-2xl bg-amber-100 px-2 py-1 text-center text-sm font-medium leading-tight text-amber-900 dark:bg-amber-500/20 dark:text-amber-200">
      <Hourglass className="h-4 w-4" aria-hidden="true" />
      {kidName ? `${kidName} did it` : "Waiting"}
      <span className="text-xs font-normal">for a parent's OK</span>
    </span>
  );
}

/** Done (tap, then tap again to confirm; an any-kid job asks who did it instead), then Undo for a few seconds. */
function TaskDone({ task, actions }: { task: WallMaintenanceTask; actions: RowActions }) {
  const [step, setStep] = useState<"idle" | "confirm" | "saving">("idle");
  const [error, setError] = useState<string | null>(null);
  const [asking, setAsking] = useState(false);
  const button = useRef<HTMLButtonElement | null>(null);
  const justDone = actions.recent.has(task.id);
  const askWho = asksWhoDidIt(task);
  useEffect(() => {
    if (step !== "confirm") return;
    const timer = window.setTimeout(() => setStep("idle"), CONFIRM_MS);
    return () => window.clearTimeout(timer);
  }, [step]);
  useEffect(() => {
    if (!error) return;
    const timer = window.setTimeout(() => setError(null), 6_000);
    return () => window.clearTimeout(timer);
  }, [error]);

  const onTap = async () => {
    if (step === "saving") return;
    if (justDone) {
      setStep("saving");
      const problem = await actions.undo(task);
      setStep("idle");
      if (problem) setError(problem);
      return;
    }
    if (askWho) {
      setError(null);
      if (actions.kids.length) setAsking(true);
      else setError("Ask a parent to mark it in the app.");
      return;
    }
    if (step === "idle") { setError(null); setStep("confirm"); return; }
    setStep("saving");
    const problem = await actions.done(task);
    setStep("idle");
    if (problem) setError(problem);
  };
  const errorLine = error && <p role="alert" className="max-w-[7.25rem] text-sm font-semibold leading-tight text-destructive">{error}</p>;
  const label = justDone ? "Undo" : step === "idle" ? "Done" : step === "confirm" ? "Sure?" : "Saving";
  return (
    <div className="flex shrink-0 flex-col items-center gap-1">
      {asking && (
        <WhoDidItSheet anchor={button.current} title={task.title} stars={task.kidJob?.stars ?? 0} kids={actions.kids}
          onPick={kid => actions.done(task, kid.id)} onClose={() => setAsking(false)} />
      )}
      <button
        ref={button}
        type="button"
        onClick={() => void onTap()}
        disabled={step === "saving"}
        aria-label={justDone ? `Undo: ${task.title} isn't done` : step === "confirm" ? `Confirm ${task.title} is done` : `Mark ${task.title} done`}
        className={`flex min-h-12 w-[7.25rem] items-center justify-center gap-2 rounded-full text-base font-semibold transition-colors ${justDone
          ? "border-2 border-amber-500/60 bg-amber-50 text-amber-900 active:bg-amber-100 dark:bg-amber-500/15 dark:text-amber-200"
          : step === "idle"
            ? "border-2 border-emerald-500/40 text-emerald-700 active:bg-emerald-500/10 dark:text-emerald-400"
            : "bg-emerald-600 text-white shadow-md shadow-emerald-600/30"}`}
      >
        {step === "saving" ? <Loader2 className="h-6 w-6 animate-spin" /> : justDone ? <Undo2 className="h-6 w-6" /> : <Check className="h-6 w-6" />}
        {label}
      </button>
      {errorLine}
    </div>
  );
}
