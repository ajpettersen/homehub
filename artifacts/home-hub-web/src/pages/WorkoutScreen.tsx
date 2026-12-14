import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Check, ChevronLeft, Dumbbell, Minus, Pause, Play, Plus, SkipForward, Undo2, Volume2 } from "lucide-react";
import { applyTheme } from "@/lib/themes";
import { kioskIsDark, type KioskDisplay } from "@/lib/kioskTheme";
import { kioskAudioLocked, playChime, unlockKioskAudio } from "@/lib/kioskAudio";
import { personStyle } from "@/lib/personColors";
import { signedInToApp } from "@/lib/wallScreen";
import { KIOSK_ROW, KIOSK_TEXT } from "@/components/kiosk/kioskSizes";
import {
  back, changeRest, clock, formatClock, jumpTo, next, pause, setsOf, start, startState, tick, validState,
  type TimerState,
} from "@/lib/workoutTimer";

// The gym screen: a paired screen whose role is "workout" (Settings → Wall
// screen → Screens). Only today's workouts for the people picked there, the
// current and next exercise in big type, and an interval / rest timer that
// runs on the screen. Nothing scrolls; rows have fixed heights.

interface Person { id: string; name: string; color: string }
interface Exercise { id: string; name: string; sets: number | null; reps: number | null; weightLbs: number | null; durationSeconds: number | null; notes: string | null }
interface Workout { id: string; title: string; planned: boolean; done: boolean; durationMinutes: number | null; participants: Person[]; exercises: Exercise[] }
interface Today { screenName: string; date: string; people: Person[]; workouts: Workout[]; display: KioskDisplay | null; theme: string | null }

type Load = { kind: "loading" } | { kind: "error"; message: string } | { kind: "ready"; today: Today };

const REFRESH_MS = 60_000;
const timezone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

/** Tells /kiosk (KioskEntry) to check this screen's role again now. */
function roleMayHaveChanged() {
  window.dispatchEvent(new Event("homehub:kiosk-role-check"));
}

function useToday(): [Load, () => void] {
  const [load, setLoad] = useState<Load>({ kind: "loading" });
  const refresh = useCallback(async () => {
    try {
      const response = await fetch(`/api/kiosk/workout/today?timezone=${encodeURIComponent(timezone())}`, { cache: "no-store", credentials: "include" });
      if (response.status === 401 || response.status === 403) {
        roleMayHaveChanged();
        return;
      }
      const body = await response.json().catch(() => null) as Today | { error?: string } | null;
      if (!response.ok || !body || !("workouts" in body)) throw new Error((body as { error?: string } | null)?.error ?? "Couldn't load today's workouts.");
      setLoad({ kind: "ready", today: body });
    } catch (err) {
      // Keep showing what we had; only an empty screen shows the problem.
      setLoad(current => current.kind === "ready" ? current : { kind: "error", message: (err as Error).message });
    }
  }, []);
  useEffect(() => {
    void refresh();
    const timer = window.setInterval(() => void refresh(), REFRESH_MS);
    const onVisible = () => { if (document.visibilityState === "visible") void refresh(); };
    document.addEventListener("visibilitychange", onVisible);
    return () => { window.clearInterval(timer); document.removeEventListener("visibilitychange", onVisible); };
  }, [refresh]);
  return [load, refresh];
}

function useNow(ms: number): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), ms);
    return () => window.clearInterval(timer);
  }, [ms]);
  return now;
}

/** The timer's state for one workout today, kept in localStorage so a reload carries on. */
function useTimerState(storageKey: string | null, exercises: Exercise[]): [TimerState, (update: (state: TimerState) => TimerState) => void] {
  const read = useCallback((): TimerState => {
    if (!storageKey) return startState();
    try {
      const saved = JSON.parse(window.localStorage.getItem(storageKey) ?? "null");
      return validState(saved, exercises) ? saved : startState();
    } catch {
      return startState();
    }
  }, [storageKey, exercises]);
  const [state, setState] = useState<TimerState>(read);
  useEffect(() => { setState(read()); }, [read]);
  const update = useCallback((change: (state: TimerState) => TimerState) => {
    setState(current => {
      const updated = change(current);
      if (updated !== current && storageKey) {
        try { window.localStorage.setItem(storageKey, JSON.stringify(updated)); } catch { /* full storage: it still runs */ }
      }
      return updated;
    });
  }, [storageKey]);
  return [state, update];
}

/** Clears saved timers from earlier days. */
function forgetOldTimers(today: string) {
  try {
    for (let i = window.localStorage.length - 1; i >= 0; i -= 1) {
      const key = window.localStorage.key(i);
      if (key?.startsWith("homehub:gym-timer:") && !key.startsWith(`homehub:gym-timer:${today}:`)) window.localStorage.removeItem(key);
    }
  } catch { /* nothing to clear */ }
}

function exerciseDetail(exercise: Exercise | undefined): string {
  if (!exercise) return "";
  const parts: string[] = [];
  if (exercise.reps) parts.push(`${exercise.reps} reps`);
  if (exercise.weightLbs) parts.push(`${exercise.weightLbs} lb`);
  if (exercise.durationSeconds) parts.push(formatClock(exercise.durationSeconds));
  return parts.join(" · ");
}

function Hold({ children }: { children: ReactNode }) {
  // Holding the clock for a second leaves the gym screen, only on a browser
  // signed in to HomeHub (a parent's computer); the gym tablet stays put.
  const timer = useRef<number | null>(null);
  const cancel = () => { if (timer.current) window.clearTimeout(timer.current); timer.current = null; };
  return (
    <div
      onPointerDown={() => {
        cancel();
        timer.current = window.setTimeout(async () => {
          if (await signedInToApp()) window.location.assign(`${import.meta.env.BASE_URL.replace(/\/$/, "")}/`);
        }, 1000);
      }}
      onPointerUp={cancel}
      onPointerLeave={cancel}
      className="select-none"
    >
      {children}
    </div>
  );
}

/** As many fixed-height rows as fit, then "+N more". Nothing scrolls. */
function FitRows<T>({ items, rowHeight, render, keyOf }: { items: T[]; rowHeight: number; render: (item: T, index: number) => ReactNode; keyOf: (item: T) => string }) {
  const box = useRef<HTMLDivElement>(null);
  const [fits, setFits] = useState(items.length);
  useLayoutEffect(() => {
    const element = box.current;
    if (!element) return;
    const measure = () => {
      const rows = Math.max(1, Math.floor(element.clientHeight / rowHeight));
      setFits(rows >= items.length ? items.length : rows - 1);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [items.length, rowHeight]);
  const shown = items.slice(0, Math.max(0, fits));
  const more = items.length - shown.length;
  return (
    <div ref={box} className="min-h-0 flex-1 overflow-hidden">
      {shown.map((item, index) => <div key={keyOf(item)} style={{ height: rowHeight }}>{render(item, index)}</div>)}
      {more > 0 && <div style={{ height: rowHeight }} className={`flex items-center px-4 text-muted-foreground ${KIOSK_TEXT.meta}`}>+{more} more</div>}
    </div>
  );
}

function WhoDots({ people }: { people: Person[] }) {
  return (
    <span className="flex shrink-0 items-center gap-1">
      {people.map(person => <span key={person.id} className="h-3 w-3 rounded-full ring-2 ring-card" style={{ background: personStyle(person.color).backgroundColor }} />)}
    </span>
  );
}

function BigButton({ onClick, label, children, primary = false, disabled = false }: { onClick: () => void; label: string; children: ReactNode; primary?: boolean; disabled?: boolean }) {
  return (
    <button
      type="button"
      aria-label={label}
      onClick={onClick}
      disabled={disabled}
      className={`flex min-h-[4.5rem] min-w-[4.5rem] flex-1 items-center justify-center gap-2 rounded-2xl px-4 text-[clamp(1.1rem,2.4vmin,1.6rem)] font-semibold disabled:opacity-40 ${primary ? "bg-primary text-primary-foreground" : "bg-muted text-foreground"}`}
    >
      {children}
    </button>
  );
}

function TimerPanel({ workout, today, onDoneChange }: { workout: Workout; today: string; onDoneChange: (done: boolean) => Promise<string | null> }) {
  const exercises = workout.exercises;
  const [state, update] = useTimerState(`homehub:gym-timer:${today}:${workout.id}`, exercises);
  const now = useNow(250);
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  // A countdown that ran out moves on by itself, with a chime.
  useEffect(() => {
    const moved = tick(state, exercises, now);
    if (moved !== state) {
      void playChime(moved.phase === "rest" ? "reminder" : "timer");
      update(() => moved);
    }
  }, [now, state, exercises, update]);

  const current = exercises[state.exercise];
  // After this set: another set of the same exercise, or the next exercise.
  const upcoming = state.set < setsOf(current) - 1 ? current : exercises[state.exercise + 1];
  const nextExercise = exercises[state.exercise + 1];
  const { seconds, countingDown } = clock(state, exercises, now);
  const running = state.runningSince !== null;
  const setLabel = current ? `Set ${state.set + 1} of ${setsOf(current)}` : "";

  const toggleDone = async (done: boolean) => {
    setSaving(true);
    setProblem(await onDoneChange(done));
    setSaving(false);
  };

  if (!exercises.length) {
    return (
      <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-6 text-center">
        <p className="text-[clamp(2rem,6vmin,4rem)] font-semibold leading-tight">{workout.title}</p>
        <p className={`${KIOSK_TEXT.body} text-muted-foreground`}>No exercises listed. Use the timer, then check it off.</p>
        <StopwatchOnly workout={workout} saving={saving} onDone={toggleDone} problem={problem} />
      </div>
    );
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-[2vmin]">
      <div className="min-w-0">
        <p className={`${KIOSK_TEXT.label} text-muted-foreground`}>
          {state.phase === "finished" ? "All sets done" : state.phase === "rest" ? "Rest" : `Now · ${setLabel}`}
        </p>
        <p className="truncate text-[clamp(2.2rem,7vmin,5.5rem)] font-semibold leading-[1.1]" data-testid="gym-current">
          {state.phase === "finished" ? workout.title : state.phase === "rest" ? `Next: ${upcoming?.name ?? ""}` : current?.name}
        </p>
        <p className="truncate text-[clamp(1.3rem,3.6vmin,2.4rem)] text-muted-foreground">
          {state.phase === "finished" ? "Nice work." : exerciseDetail(state.phase === "rest" ? upcoming : current) || " "}
        </p>
        {state.phase === "work" && current?.notes && <p className={`truncate ${KIOSK_TEXT.body} text-muted-foreground`}>{current.notes}</p>}
        {state.phase === "work" && (
          <p className="mt-[1vmin] truncate text-[clamp(1.2rem,3vmin,2rem)]" data-testid="gym-next">
            <span className="text-muted-foreground">Up next: </span>{nextExercise ? nextExercise.name : "last exercise"}
          </p>
        )}
      </div>

      <div className={`flex min-h-0 flex-1 items-center justify-center rounded-3xl ${state.phase === "rest" ? "bg-primary/15" : "bg-muted/60"}`}>
        {state.phase === "finished" ? (
          workout.done ? (
            <div className="flex flex-col items-center gap-4">
              <Check className="h-[14vmin] w-[14vmin] text-primary" />
              <p className="text-[clamp(1.5rem,4vmin,2.6rem)] font-semibold">Checked off</p>
              {workout.planned && <button type="button" disabled={saving} onClick={() => void toggleDone(false)} className={`flex min-h-12 items-center gap-2 rounded-xl px-4 text-muted-foreground hover:bg-muted ${KIOSK_TEXT.button}`}><Undo2 className="h-5 w-5" /> Undo</button>}
            </div>
          ) : workout.planned ? (
            <button type="button" disabled={saving} onClick={() => void toggleDone(true)} data-testid="gym-finish" className="flex min-h-[6rem] items-center gap-4 rounded-3xl bg-primary px-10 text-[clamp(1.6rem,4.5vmin,3rem)] font-semibold text-primary-foreground disabled:opacity-50">
              <Check className="h-[6vmin] w-[6vmin]" /> Check off workout
            </button>
          ) : <p className="text-[clamp(1.5rem,4vmin,2.6rem)] font-semibold">Logged</p>
        ) : (
          <p className={`tabular-nums font-semibold leading-none ${countingDown && seconds <= 5 && running ? "text-primary" : ""} text-[clamp(5rem,24vmin,16rem)]`} data-testid="gym-clock" aria-live="off">
            {formatClock(seconds)}
          </p>
        )}
      </div>
      {problem && <p role="alert" className={`${KIOSK_TEXT.body} text-destructive`}>{problem}</p>}

      <div className="flex gap-[1.5vmin]">
        <BigButton label="Back" onClick={() => update(s => back(s, exercises, Date.now()))}><ChevronLeft className="h-7 w-7" /></BigButton>
        {state.phase !== "finished" && (running
          ? <BigButton label="Pause" primary onClick={() => update(s => pause(s, Date.now()))}><Pause className="h-7 w-7" /> Pause</BigButton>
          : <BigButton label="Start" primary onClick={() => update(s => start(s, Date.now()))}><Play className="h-7 w-7" /> Start</BigButton>)}
        <BigButton label={state.phase === "rest" ? "Skip rest" : "Next"} disabled={state.phase === "finished"} onClick={() => update(s => next(s, exercises, Date.now()))}>
          <SkipForward className="h-7 w-7" /> {state.phase === "rest" ? "Skip rest" : "Next"}
        </BigButton>
      </div>
      <div className={`flex items-center justify-center gap-3 text-muted-foreground ${KIOSK_TEXT.meta}`}>
        <span>Rest</span>
        <button type="button" aria-label="Shorter rest" onClick={() => update(s => changeRest(s, -15))} className="flex h-12 w-12 items-center justify-center rounded-xl bg-muted text-foreground"><Minus className="h-5 w-5" /></button>
        <span className="w-16 text-center text-foreground">{formatClock(state.restSeconds)}</span>
        <button type="button" aria-label="Longer rest" onClick={() => update(s => changeRest(s, 15))} className="flex h-12 w-12 items-center justify-center rounded-xl bg-muted text-foreground"><Plus className="h-5 w-5" /></button>
      </div>
    </div>
  );
}

/** A workout with no exercises listed: a plain stopwatch and the check-off. */
function StopwatchOnly({ workout, saving, onDone, problem }: { workout: Workout; saving: boolean; onDone: (done: boolean) => void; problem: string | null }) {
  const [startedAt, setStartedAt] = useState<number | null>(null);
  const [banked, setBanked] = useState(0);
  const now = useNow(250);
  const seconds = Math.floor((banked + (startedAt ? now - startedAt : 0)) / 1000);
  return (
    <div className="flex flex-col items-center gap-6">
      <p className="tabular-nums text-[clamp(5rem,22vmin,14rem)] font-semibold leading-none">{formatClock(seconds)}</p>
      <div className="flex gap-4">
        {startedAt
          ? <BigButton label="Pause" primary onClick={() => { setBanked(banked + Date.now() - startedAt); setStartedAt(null); }}><Pause className="h-7 w-7" /> Pause</BigButton>
          : <BigButton label="Start" primary onClick={() => setStartedAt(Date.now())}><Play className="h-7 w-7" /> Start</BigButton>}
        {workout.planned && (workout.done
          ? <BigButton label="Undo" disabled={saving} onClick={() => onDone(false)}><Undo2 className="h-7 w-7" /> Undo</BigButton>
          : <BigButton label="Check off" disabled={saving} onClick={() => onDone(true)}><Check className="h-7 w-7" /> Check off</BigButton>)}
      </div>
      {problem && <p role="alert" className={`${KIOSK_TEXT.body} text-destructive`}>{problem}</p>}
    </div>
  );
}

function ExerciseList({ workout, today, row }: { workout: Workout; today: string; row: number }) {
  // Read the same saved state the timer writes, to mark where we are.
  const now = useNow(1000);
  const saved = useMemo(() => {
    try { return JSON.parse(window.localStorage.getItem(`homehub:gym-timer:${today}:${workout.id}`) ?? "null") as TimerState | null; } catch { return null; }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [today, workout.id, now]);
  const state = validState(saved, workout.exercises) ? saved : startState();
  const jump = (index: number) => {
    try { window.localStorage.setItem(`homehub:gym-timer:${today}:${workout.id}`, JSON.stringify(jumpTo(state, index))); } catch { /* ignore */ }
    window.dispatchEvent(new Event("homehub:gym-jump"));
  };
  return (
    <FitRows
      items={workout.exercises}
      rowHeight={row}
      keyOf={exercise => exercise.id}
      render={(exercise, index) => {
        const sets = setsOf(exercise);
        const doneSets = Array.from({ length: sets }, (_, set) => state.done.includes(`${index}:${set}`)).filter(Boolean).length;
        const isCurrent = index === state.exercise && state.phase !== "finished";
        const allDone = doneSets === sets;
        return (
          <button
            type="button"
            onClick={() => jump(index)}
            className={`flex h-full w-full items-center gap-3 rounded-xl px-4 text-left ${isCurrent ? "bg-primary/15" : ""}`}
          >
            <span className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-full border-2 ${allDone ? "border-primary bg-primary text-primary-foreground" : "border-border"}`}>
              {allDone ? <Check className="h-4 w-4" /> : <span className="text-sm tabular-nums">{index + 1}</span>}
            </span>
            <span className={`min-w-0 flex-1 truncate ${KIOSK_TEXT.row} ${allDone ? "text-muted-foreground line-through" : ""} ${isCurrent ? "font-semibold" : ""}`}>{exercise.name}</span>
            <span className={`shrink-0 text-muted-foreground ${KIOSK_TEXT.meta}`}>
              {exercise.sets ? `${doneSets}/${sets}` : ""}{exercise.reps ? ` × ${exercise.reps}` : ""}{exercise.weightLbs ? ` · ${exercise.weightLbs} lb` : ""}{!exercise.reps && exercise.durationSeconds ? ` ${formatClock(exercise.durationSeconds)}` : ""}
            </span>
          </button>
        );
      }}
    />
  );
}

export default function WorkoutScreen() {
  const [load, refresh] = useToday();
  const now = useNow(15_000);
  const [picked, setPicked] = useState<string | null>(null);
  const [soundLocked, setSoundLocked] = useState(() => kioskAudioLocked());
  const [jumpKey, setJumpKey] = useState(0);
  const [landscape, setLandscape] = useState(() => window.innerWidth >= window.innerHeight);

  useEffect(() => {
    const onResize = () => setLandscape(window.innerWidth >= window.innerHeight);
    const onJump = () => setJumpKey(key => key + 1);
    window.addEventListener("resize", onResize);
    window.addEventListener("homehub:gym-jump", onJump);
    return () => { window.removeEventListener("resize", onResize); window.removeEventListener("homehub:gym-jump", onJump); };
  }, []);

  const today = load.kind === "ready" ? load.today : null;
  const dark = kioskIsDark(today?.display, new Date(now), null);
  useEffect(() => {
    document.documentElement.classList.toggle("dark", dark);
  }, [dark]);
  useEffect(() => { if (today?.theme) applyTheme(today.theme); }, [today?.theme]);
  useEffect(() => { if (today?.date) forgetOldTimers(today.date); }, [today?.date]);

  const workouts = today?.workouts ?? [];
  const workout = workouts.find(item => item.id === picked) ?? workouts.find(item => !item.done) ?? workouts[0];

  const setDone = useCallback(async (id: string, done: boolean): Promise<string | null> => {
    try {
      const response = await fetch(`/api/kiosk/workout/${encodeURIComponent(id)}/${done ? "complete" : "reopen"}`, {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ timezone: timezone() }),
      });
      if (response.status === 401 || response.status === 403) { roleMayHaveChanged(); return null; }
      const body = await response.json().catch(() => null) as { error?: string } | null;
      if (!response.ok) return body?.error ?? "Couldn't save that.";
      await refresh();
      if (done) void playChime("reminder");
      return null;
    } catch {
      return "Couldn't reach HomeHub. Try again.";
    }
  }, [refresh]);

  const clockText = new Date(now).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  const dateText = new Date(now).toLocaleDateString([], { weekday: "long", month: "long", day: "numeric" });
  const row = KIOSK_ROW.normal + 8;

  return (
    <div
      className="fixed inset-0 flex flex-col gap-[2vmin] overflow-hidden bg-background p-[2.5vmin] text-foreground"
      onPointerDown={() => { if (soundLocked) { unlockKioskAudio(); setSoundLocked(false); } }}
      data-testid="workout-screen"
    >
      <header className="flex shrink-0 items-center gap-4">
        <Hold>
          <p className="text-[clamp(1.6rem,4vmin,2.6rem)] font-semibold leading-none tabular-nums">{clockText}</p>
        </Hold>
        <p className={`min-w-0 flex-1 truncate text-muted-foreground ${KIOSK_TEXT.body}`}>{dateText}</p>
        {soundLocked && <span className={`flex items-center gap-2 text-muted-foreground ${KIOSK_TEXT.meta}`}><Volume2 className="h-5 w-5" /> Tap for sound</span>}
        <Dumbbell className="h-7 w-7 text-primary" aria-label={today?.screenName ?? "Workout screen"} />
      </header>

      {workouts.length > 1 && (
        <div className="flex shrink-0 gap-2 overflow-hidden" role="tablist">
          {workouts.slice(0, 4).map(item => (
            <button
              key={item.id}
              type="button"
              role="tab"
              aria-selected={item.id === workout?.id}
              onClick={() => setPicked(item.id)}
              className={`flex min-h-12 min-w-0 max-w-[40%] items-center gap-2 rounded-xl px-4 ${KIOSK_TEXT.button} ${item.id === workout?.id ? "bg-primary text-primary-foreground" : "bg-muted"}`}
            >
              <WhoDots people={item.participants} />
              <span className="truncate">{item.title}</span>
              {item.done && <Check className="h-5 w-5 shrink-0" />}
            </button>
          ))}
        </div>
      )}

      {load.kind === "loading" ? (
        <div className="flex flex-1 items-center justify-center"><p className={`${KIOSK_TEXT.body} text-muted-foreground`}>Getting today's workout…</p></div>
      ) : load.kind === "error" ? (
        <div className="flex flex-1 items-center justify-center"><p role="alert" className={`${KIOSK_TEXT.body} text-destructive`}>{load.message}</p></div>
      ) : !today?.people.length ? (
        <Empty title="Whose workouts?" text="Pick whose workouts this screen shows in HomeHub: Settings → Wall screen → Screens." />
      ) : !workout ? (
        <Empty title="Rest day" text={`No workout planned today for ${today.people.map(person => person.name).join(" or ")}.`} />
      ) : (
        <main className={`flex min-h-0 flex-1 gap-[2.5vmin] ${landscape ? "flex-row" : "flex-col"}`}>
          <section className={`flex min-h-0 flex-col ${landscape ? "w-[58%]" : "flex-[3]"}`} key={`${workout.id}:${jumpKey}`}>
            <TimerPanel workout={workout} today={today.date} onDoneChange={done => setDone(workout.id, done)} />
          </section>
          {workout.exercises.length > 0 && (
            <section className={`flex min-h-0 min-w-0 flex-col rounded-3xl bg-card p-[1.5vmin] shadow-sm ${landscape ? "flex-1" : "flex-[2]"}`}>
              <div className="mb-2 flex items-center gap-3 px-2">
                <WhoDots people={workout.participants} />
                <p className={`min-w-0 flex-1 truncate ${KIOSK_TEXT.label} text-muted-foreground`}>
                  {workout.participants.length > 1 ? "Together · " : `${workout.participants[0]?.name ?? ""} · `}{workout.title}
                </p>
              </div>
              <ExerciseList workout={workout} today={today.date} row={row} key={jumpKey} />
            </section>
          )}
        </main>
      )}
    </div>
  );
}

function Empty({ title, text }: { title: string; text: string }) {
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-4 text-center">
      <Dumbbell className="h-[12vmin] w-[12vmin] text-primary" />
      <p className="text-[clamp(2rem,6vmin,4rem)] font-semibold">{title}</p>
      <p className={`max-w-xl ${KIOSK_TEXT.body} text-muted-foreground`}>{text}</p>
    </div>
  );
}
