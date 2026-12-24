// The gym screen's Workouts tab: one frosted card per workout dated today for
// the screen's people, in the server's order (Harper's time of day, then as
// added). Each card is whose it is, its title, and the exercises in order:
// name, sets × reps, weight, time and the exercise's notes. Nothing is timed
// or counted here (AJ, 2026-12-23: "just the exercises themselves"); the only
// action is checking a planned workout off, and undoing that.
//
// Like the kitchen's Kids → Chores: nothing scrolls and nothing is cut off.
// Every card measures an invisible copy of its rows, all cards wear the
// smallest type any of them needed (ROW_TYPE, 20 px to 16 px), and only then
// does a card page its exercises; more cards than fit page too.

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Check, ChevronLeft, ChevronRight, Dumbbell, Loader2, Undo2 } from "lucide-react";
import { CARD_GAP, cardGrid, exerciseParts, peopleText, workoutTimeText, type GymPerson, type GymWorkout } from "@/lib/gymScreen";
import { FitBlock, FitText } from "./KioskFitText";
import { KioskAvatar } from "./KioskAvatar";
import { GLASS } from "./kioskLayout";
import { KIOSK_TEXT } from "./kioskSizes";
import { pagesByHeight, ROW_TYPE } from "./kioskTextFit";
import { MEASURER, useBoxSize, useMeasured, useSharedStep, useStepNeed } from "./useTextFit";

const GAP = CARD_GAP;
/** "Sure?" waits this long for the second tap. */
const CONFIRM_MS = 4_000;
/**
 * Below this list width a card's header goes on two rows (title; then the line under it with the buttons):
 * beside the buttons and the photos the title would have under 200 px (two cards on an 8" tablet).
 */
const NARROW_CARD_PX = 440;
/**
 * A wide card (one workout across the screen) lists its exercises in columns at least this wide, up to three,
 * rather than one column down its left side with the rest behind the pager.
 */
const EXERCISE_COLUMN_MIN_PX = 340;
const EXERCISE_COLUMN_GAP_PX = 24;
const EXERCISE_COLUMNS_MAX = 3;

export function KioskGymWorkouts({ workouts, people, compact, onToggle }: {
  workouts: GymWorkout[];
  /** Whose workouts this screen shows (Settings → Wall screen → Screens). */
  people: GymPerson[];
  compact: boolean;
  /** Checks a planned workout off (true) or undoes it (false); resolves to what went wrong, else null. */
  onToggle: (workout: GymWorkout, done: boolean) => Promise<string | null>;
}) {
  const [boxRef, box] = useBoxSize<HTMLDivElement>();
  const [page, setPage] = useState(0);
  const { cols, rows } = cardGrid(workouts.length, box.width, box.height);
  const perPage = cols * rows;
  const pageCount = Math.max(1, Math.ceil(workouts.length / perPage));
  const current = Math.min(page, pageCount - 1);
  const shown = workouts.slice(current * perPage, current * perPage + perPage);
  // Every card wears the same type: the smallest any of them needed to show its exercises.
  const [level, onNeed] = useSharedStep(compact ? 1 : 0, shown.map(workout => workout.id));
  const pagerRoom = pageCount > 1 ? 64 : 0;
  const cellHeight = box.height > 0 ? Math.floor((box.height - pagerRoom - (rows - 1) * GAP) / rows) : 0;

  if (people.length === 0) {
    return <Notice title="Whose workouts?" text="Pick whose workouts this screen shows in HomeHub: Settings → Wall screen → Screens." />;
  }
  if (workouts.length === 0) {
    return <Notice title="Rest day" text={`Nothing is planned today for ${peopleText(people)}.`} />;
  }
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div ref={boxRef} className="flex min-h-0 flex-1 flex-col">
        {box.width > 0 && (
          <>
            <div className="grid min-h-0" style={{ gridTemplateColumns: `repeat(${cols},minmax(0,1fr))`, gridAutoRows: cellHeight, gap: GAP }}>
              {shown.map(workout => (
                <WorkoutCard key={workout.id} workout={workout} level={level} onNeed={onNeed} onToggle={onToggle} />
              ))}
            </div>
            {pageCount > 1 && (
              <nav className="mt-auto flex h-12 shrink-0 items-center justify-center gap-3" aria-label="More workouts">
                <button type="button" disabled={current === 0} onClick={() => setPage(current - 1)} aria-label="Earlier workouts"
                  className={`flex h-12 w-14 items-center justify-center rounded-2xl disabled:opacity-35 ${GLASS}`}><ChevronLeft className="h-6 w-6" /></button>
                <span className={`rounded-full px-4 py-1.5 tabular-nums ${KIOSK_TEXT.meta} ${GLASS}`}>{current + 1} of {pageCount}</span>
                <button type="button" disabled={current >= pageCount - 1} onClick={() => setPage(current + 1)} aria-label="More workouts"
                  className="flex h-12 w-14 items-center justify-center rounded-2xl bg-primary text-primary-foreground shadow-md shadow-primary/30 disabled:opacity-35"><ChevronRight className="h-6 w-6" /></button>
              </nav>
            )}
          </>
        )}
      </div>
    </div>
  );
}

function Notice({ title, text }: { title: string; text: string }) {
  return (
    <div className="flex h-full min-h-0 items-center justify-center">
      <section className={`flex max-w-xl flex-col items-center gap-3 rounded-[2rem] px-10 py-8 text-center ${GLASS}`}>
        <span className="flex h-16 w-16 items-center justify-center rounded-2xl bg-primary/12 text-primary"><Dumbbell className="h-8 w-8" aria-hidden /></span>
        <h2 className="text-3xl font-semibold leading-tight">{title}</h2>
        <p className={`text-muted-foreground ${KIOSK_TEXT.body}`}>{text}</p>
      </section>
    </div>
  );
}

function WorkoutCard({ workout, level, onNeed, onToggle }: {
  workout: GymWorkout; level: number;
  onNeed: (id: string, need: number) => void;
  onToggle: (workout: GymWorkout, done: boolean) => Promise<string | null>;
}) {
  const [page, setPage] = useState(0);
  const measurer = useRef<HTMLOListElement>(null);
  const [listRef, list] = useBoxSize<HTMLDivElement>();
  const room = Math.max(0, list.height - 4);
  const columns = Math.max(1, Math.min(EXERCISE_COLUMNS_MAX, Math.floor((list.width + EXERCISE_COLUMN_GAP_PX) / (EXERCISE_COLUMN_MIN_PX + EXERCISE_COLUMN_GAP_PX))));
  const columnWidth = Math.floor((list.width - (columns - 1) * EXERCISE_COLUMN_GAP_PX) / columns);
  // What's measured: the exercises, the card's width and room. Its own step starts again when any changes.
  const content = JSON.stringify([workout.exercises.map(exercise => [exercise.id, exercise.name, exercise.notes, exerciseParts(exercise).join()]), list.width, room]);
  const measured = useMeasured(measurer, `${content}|${level}`);
  // Columns hold about that many times the room (whole rows each), near enough for whether smaller type would help.
  const need = useStepNeed(content, level, measured, room * columns);
  useEffect(() => { onNeed(workout.id, need); }, [workout.id, need, onNeed]);
  // Rows fill a column, then the next; a page is as many columns as the card has.
  let columnPages = measured ? pagesByHeight(measured.heights, room) : [[0, workout.exercises.length] as [number, number]];
  if (measured && columns > 1 && measured.heights.length > 0 && columnPages.length <= columns) {
    // It all fits on one page: share the rows out over the columns (the least room per column that still holds them).
    let low = Math.min(room, Math.max(...measured.heights)), high = room;
    while (low < high) {
      const mid = Math.floor((low + high) / 2);
      if (pagesByHeight(measured.heights, mid).length <= columns) high = mid; else low = mid + 1;
    }
    columnPages = pagesByHeight(measured.heights, low);
  }
  const pages: Array<Array<[number, number]>> = [];
  for (let at = 0; at < columnPages.length; at += columns) pages.push(columnPages.slice(at, at + columns));
  const current = Math.min(page, pages.length - 1);
  // A changed workout (Harper replaced it) starts again on its first page.
  useLayoutEffect(() => { setPage(0); }, [workout.id, workout.exercises.length]);

  // A narrow card (two side by side on an 8" tablet) gives the title the whole width and puts the line under
  // it beside the buttons, rather than squeezing the title between them into a column of two-word lines.
  const narrow = list.width > 0 && list.width < NARROW_CARD_PX;
  const time = workoutTimeText(workout.scheduledTime);
  const meta = [time, workout.durationMinutes ? `${workout.durationMinutes} min` : null, workout.participants.length > 1 ? peopleText(workout.participants, "&") : workout.participants[0]?.name ?? null]
    .filter(Boolean).join(" · ");
  const pager = pages.length > 1 && (
    <span className="flex shrink-0 items-center gap-1">
      {current > 0 && <button type="button" onClick={() => setPage(current - 1)} aria-label={`${workout.title}: earlier exercises`}
        className="flex h-12 w-11 items-center justify-center rounded-2xl bg-muted/70 active:bg-muted"><ChevronLeft className="h-6 w-6" /></button>}
      <button type="button" disabled={current >= pages.length - 1} onClick={() => setPage(current + 1)} aria-label={`${workout.title}: more exercises (page ${current + 1} of ${pages.length})`}
        className="flex h-12 w-11 items-center justify-center rounded-2xl bg-primary text-primary-foreground active:bg-primary/90 disabled:opacity-35"><ChevronRight className="h-6 w-6" /></button>
    </span>
  );
  const row = (index: number, still: boolean) => {
    const exercise = workout.exercises[index];
    const parts = exerciseParts(exercise);
    // Taller than the whole list (very long notes): it has a page to itself, and its notes get smaller until they fit.
    const squeeze = !still && !!exercise.notes && !!measured && (measured.heights[index] ?? 0) > room;
    return (
      <li key={exercise.id} className="flex items-start gap-3 border-b border-border/50 py-2 last:border-b-0" style={squeeze ? { height: room } : undefined} aria-hidden={still || undefined}>
        <span className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-primary/12 text-base font-semibold tabular-nums text-primary">{index + 1}</span>
        <div className={`min-w-0 flex-1 ${squeeze ? "flex h-full flex-col" : ""}`}>
          {/* The whole name, wrapping between words: never "…". */}
          <p data-fit-text className={`break-words font-semibold ${ROW_TYPE[level]}`}>{exercise.name}</p>
          {parts.length > 0 && <p className="break-words text-base font-medium tabular-nums leading-snug text-foreground/80">{parts.join(" · ")}</p>}
          {exercise.notes && (squeeze
            ? <FitBlock className="min-h-0 flex-1 text-muted-foreground" max={16} min={12} lineHeight={1.375}>{exercise.notes}</FitBlock>
            : <p className="break-words text-base leading-snug text-muted-foreground">{exercise.notes}</p>)}
        </div>
      </li>
    );
  };
  return (
    <section className={`flex min-h-0 min-w-0 flex-col overflow-hidden rounded-[1.75rem] px-4 ${GLASS} ${workout.done ? "ring-2 ring-emerald-500/50" : ""}`}
      aria-label={workout.title} data-testid="gym-workout">
      {narrow ? (
        <header className="flex shrink-0 flex-col gap-2 border-b border-border/60 py-3">
          <div className="flex items-center gap-3">
            <Who people={workout.participants} />
            <h2 className="min-w-0 flex-1 font-semibold leading-tight">
              <FitText className="text-2xl" min={0.75}>{workout.title}</FitText>
            </h2>
          </div>
          <div className="flex items-center gap-3">
            <p className={`min-w-0 flex-1 break-words leading-snug text-muted-foreground ${KIOSK_TEXT.meta}`}>{meta}</p>
            {pager}
            <WorkoutDone workout={workout} onToggle={onToggle} />
          </div>
        </header>
      ) : (
        <header className="flex shrink-0 items-center gap-3 border-b border-border/60 py-3">
          <Who people={workout.participants} />
          <div className="min-w-0 flex-1">
            <h2 className="font-semibold leading-tight">
              <FitText className="text-2xl" min={0.75}>{workout.title}</FitText>
            </h2>
            {meta && <p className={`break-words leading-snug text-muted-foreground ${KIOSK_TEXT.meta}`}>{meta}</p>}
          </div>
          {pager}
          <WorkoutDone workout={workout} onToggle={onToggle} />
        </header>
      )}
      {workout.exercises.length === 0 ? (
        <p className={`flex min-h-0 flex-1 items-center justify-center text-center text-muted-foreground ${KIOSK_TEXT.body}`}>No exercises listed for this one.</p>
      ) : (
        <div ref={listRef} className="relative min-h-0 flex-1 pt-1">
          {/* Every exercise at this step, unseen, to measure. */}
          <div className={MEASURER} aria-hidden="true" style={columns > 1 ? { right: "auto", width: columnWidth } : undefined}>
            <ol ref={measurer} className="flex flex-col">
              {workout.exercises.map((_, index) => row(index, true))}
            </ol>
          </div>
          <div className="grid items-start" style={{ gridTemplateColumns: `repeat(${columns},minmax(0,1fr))`, columnGap: EXERCISE_COLUMN_GAP_PX }}>
            {pages[current].map(([from, to]) => (
              <ol key={from} className="flex min-w-0 flex-col">{workout.exercises.slice(from, to).map((_, offset) => row(from + offset, false))}</ol>
            ))}
          </div>
        </div>
      )}
    </section>
  );
}

/** Whose workout: one photo, or two overlapping. */
function Who({ people }: { people: GymPerson[] }) {
  if (people.length === 0) return null;
  const shown = people.slice(0, 2);
  return (
    <span className="flex shrink-0 items-center" aria-label={peopleText(people, "and")} role="img">
      {shown.map((person, index) => (
        <KioskAvatar key={person.id} memberId={person.id} name={person.name} initials={null} color={person.color}
          className={`h-11 w-11 text-base font-semibold ring-2 ring-background ${index > 0 ? "-ml-3" : ""}`} />
      ))}
    </span>
  );
}

/**
 * Done for a planned workout: tap, then "Sure?" (like the kitchen's chores), then it's checked off; a done one
 * offers Undo. One width in every state, so the title never re-wraps under a finger. A logged workout (already
 * done in the app) just says so.
 */
function WorkoutDone({ workout, onToggle }: { workout: GymWorkout; onToggle: (workout: GymWorkout, done: boolean) => Promise<string | null> }) {
  const [step, setStep] = useState<"idle" | "confirm" | "saving">("idle");
  const [error, setError] = useState<string | null>(null);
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

  const width = "w-[7.25rem]";
  if (!workout.planned) {
    return <span className={`flex h-14 shrink-0 items-center justify-center gap-2 rounded-full bg-emerald-600/15 text-base font-semibold text-emerald-800 dark:text-emerald-300 ${width}`}><Check className="h-5 w-5" /> Logged</span>;
  }
  const save = async (done: boolean) => {
    setStep("saving");
    const problem = await onToggle(workout, done);
    setStep("idle");
    if (problem) setError(problem);
  };
  const onTap = () => {
    if (step === "saving") return;
    if (workout.done) { void save(false); return; }
    if (step === "idle") { setError(null); setStep("confirm"); return; }
    void save(true);
  };
  const label = workout.done ? "Undo" : step === "confirm" ? "Sure?" : step === "saving" ? "Saving" : "Done";
  const look = workout.done
    ? "border-2 border-amber-500/60 bg-amber-50 text-amber-900 active:bg-amber-100 dark:bg-amber-500/15 dark:text-amber-200"
    : step === "idle"
      ? "border-2 border-emerald-500/40 text-emerald-700 active:bg-emerald-500/10 dark:text-emerald-400"
      : "bg-emerald-600 text-white shadow-md shadow-emerald-600/30";
  return (
    <div className="relative flex shrink-0 flex-col items-center">
      <button type="button" onClick={onTap} disabled={step === "saving"}
        aria-label={workout.done ? `Undo: ${workout.title} isn't done` : step === "confirm" ? `Confirm ${workout.title} is done` : `Mark ${workout.title} done`}
        className={`flex h-14 items-center justify-center gap-2 rounded-full text-base font-semibold transition-colors ${width} ${look}`}>
        {step === "saving" ? <Loader2 className="h-6 w-6 animate-spin" /> : workout.done ? <Undo2 className="h-6 w-6" /> : <Check className="h-6 w-6" />}
        {label}
      </button>
      {/* Under the button, over the list's first line for a moment: the header keeps its height. */}
      {error && <p role="alert" className="absolute top-full z-10 mt-1 w-40 rounded-xl bg-destructive px-2 py-1 text-center text-sm font-semibold leading-tight text-destructive-foreground shadow-lg">{error}</p>}
    </div>
  );
}
