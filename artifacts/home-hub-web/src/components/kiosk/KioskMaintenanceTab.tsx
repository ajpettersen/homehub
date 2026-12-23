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
import { MEASURER, useBoxSize, useMeasured, useSharedStep, useStepNeed } from "./useTextFit";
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

/** A column's narrowest (one per home); narrower screens stack the homes. Its heading, a task's least height, padding. */
const COLUMN_SIZES = { minWidth: 520, gap: 12, head: 56, tile: 76, pad: 8 } as const;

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
  const { cols, rows } = columnGrid(homes.length, size.width, size.height, COLUMN_SIZES);
  // Stacked (one column): each home's share of the height follows how many tasks it has, so a short list
  // doesn't hold half the screen empty while a long one pages. Side by side: one height for all.
  const heights = stackedHeights(homes, cols, rows, size.height);
  // Every column wears the same type: the smallest any of them needed to show all its tasks.
  const [level, onNeed] = useSharedStep(compact ? 1 : 0, homes.map(home => home.id));
  return (
    <div ref={ref} className="min-h-0 flex-1 overflow-hidden">
      {size.width > 0 && (
        <div className="grid h-full" style={{ gridTemplateColumns: `repeat(${cols},minmax(0,1fr))`, gridTemplateRows: heights.map(height => `${height}px`).join(" "), gap: COLUMN_SIZES.gap }}>
          {homes.map((home, index) => (
            <HomeColumn key={home.id} home={home} today={today} room={heights[Math.floor(index / cols)] - COLUMN_SIZES.head - COLUMN_SIZES.pad}
              level={level} onNeed={onNeed} actions={actions} />
          ))}
        </div>
      )}
    </div>
  );
}

/**
 * Each grid row's height. Stacked homes share the height by their tasks (a heading plus a least-height row
 * each), never below a heading and two rows; side by side, or several columns, rows are equal.
 */
function stackedHeights(homes: WallMaintenanceHome[], cols: number, rows: number, height: number): number[] {
  if (rows <= 0) return [];
  const room = height - (rows - 1) * COLUMN_SIZES.gap;
  if (cols !== 1 || rows === 1) return Array.from({ length: rows }, () => Math.floor(room / rows));
  const least = COLUMN_SIZES.head + COLUMN_SIZES.pad + 2 * COLUMN_SIZES.tile;
  const wants = homes.map(home => COLUMN_SIZES.head + COLUMN_SIZES.pad + Math.max(1, home.tasks.length) * COLUMN_SIZES.tile);
  const total = wants.reduce((sum, want) => sum + want, 0);
  const shares = wants.map(want => Math.max(Math.min(least, Math.floor(room / rows)), Math.floor(room * want / total)));
  // Rounding and the floor can leave a few pixels over or short: the first (the main home) takes the difference.
  shares[0] += room - shares.reduce((sum, share) => sum + share, 0);
  return shares;
}

function HomeColumn({ home, today, room, level, onNeed, actions }: {
  home: WallMaintenanceHome; today: string; room: number; level: number; onNeed: (id: string, need: number) => void; actions: RowActions;
}) {
  const [page, setPage] = useState(0);
  const measurer = useRef<HTMLDivElement>(null);
  const [listRef, listSize] = useBoxSize<HTMLDivElement>();
  // What's measured: the tasks, the column's width and room. Its own step starts again when any changes.
  const content = JSON.stringify([home.tasks.map(task => [task.id, task.title, task.dueDate, task.kidJob]), listSize.width, room]);
  const measured = useMeasured(measurer, `${content}|${level}`);
  const need = useStepNeed(content, level, measured, room);
  useEffect(() => { onNeed(home.id, need); }, [home.id, need, onNeed]);
  const pages = measured ? pagesByHeight(measured.heights, room) : [[0, home.tasks.length] as [number, number]];
  const current = Math.min(page, pages.length - 1);
  const [from, to] = pages[current];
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
        <div className={MEASURER} aria-hidden="true">
          <div ref={measurer} className="flex flex-col">
            {home.tasks.map(task => <TaskRow key={task.id} task={task} today={today} level={level} actions={actions} still />)}
          </div>
        </div>
        <ul className="flex flex-col">
          {home.tasks.slice(from, to).map(task => <li key={task.id}><TaskRow task={task} today={today} level={level} actions={actions} /></li>)}
        </ul>
      </div>
    </section>
  );
}

/**
 * A task: its whole title (it wraps, never "…"), when it's due, whose job it is for a kids' job, its stars, and
 * Done. `still`: the measurer's copy, with a stand-in the size of Done.
 */
function TaskRow({ task, today, level, actions, still = false }: { task: WallMaintenanceTask; today: string; level: number; actions: RowActions; still?: boolean }) {
  const justDone = actions.recent.has(task.id);
  const job = task.kidJob;
  const kid = job?.kidId ? actions.kids.find(candidate => candidate.id === job.kidId) ?? null : null;
  const doneBy = job?.doneById ? actions.kids.find(candidate => candidate.id === job.doneById) ?? null : null;
  return (
    <div className="flex w-full items-center gap-3 border-b border-border/60 py-2" style={{ minHeight: COLUMN_SIZES.tile }}>
      <div className="min-w-0 flex-1">
        <p data-fit-text className={`break-words ${ROW_TYPE[level]} ${justDone ? "text-muted-foreground line-through" : ""}`}>{task.title}</p>
        <p className={`flex flex-wrap items-center gap-x-2 text-base font-medium ${task.overdue && !justDone ? "text-destructive dark:text-red-300" : "text-muted-foreground"}`}>
          {task.overdue && !justDone && <AlarmClock className="h-4 w-4 shrink-0" aria-hidden="true" />}
          <span>{justDone ? "Done" : maintenanceDueLabel(task.dueDate, today)}</span>
          {job && !justDone && (
            <span className="flex items-center gap-1.5 text-muted-foreground">
              <span aria-hidden="true">·</span>
              {kid
                ? <><KioskAvatar memberId={kid.id} name={kid.name} initials={kid.initials} color={kid.color} className="h-6 w-6 text-[10px] font-semibold" /><span>{kid.name}'s job</span></>
                : <><Users className="h-4 w-4" aria-hidden="true" /><span>Any kid</span></>}
            </span>
          )}
        </p>
      </div>
      {job && <StarBadge stars={job.stars} />}
      {still
        ? <span className="block h-12 w-[7.25rem] shrink-0" />
        : job?.waiting
          ? <Waiting kidName={doneBy?.name ?? null} />
          : <TaskDone task={task} actions={actions} />}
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
