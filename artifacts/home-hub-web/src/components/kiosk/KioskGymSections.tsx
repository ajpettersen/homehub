// The parents' workout on the gym screen, one part at a time (owner,
// 2026-12-29): Warm-up, Weights, Finishers, Stretching. The part's sets and
// reps are said once at the top ("3 x 10 each side") when they're all the
// same, then the exercises by their short names in the largest type that fits,
// and one check for the part. Checking it goes on to the next part; the last
// one's check completes the workout. The labels along the top go back (to
// uncheck a mistake) or ahead. An exercise's notes are a tap on its name away.
// Nothing scrolls; a part of more than 16 exercises pages.

import { useEffect, useRef, useState } from "react";
import { Check, ChevronLeft, ChevronRight, Info, X } from "lucide-react";
import { GYM_WEIGHTS_SHOWN, workoutTimeText, type GymWorkout } from "@/lib/gymScreen";
import type { SectionedGymExercise, SectionedGymWorkout } from "@/lib/gymChecks";
import { SECTION_NAMES, currentSection, lastSection, sectionAmounts, shortExerciseName, type GymSection } from "@/lib/gymSections";
import { FitBlock, FitText } from "./KioskFitText";
import { WeightChip } from "./KioskGymWeights";
import { GLASS } from "./kioskLayout";
import { useFitType } from "./useFitType";

/** Checks a part (null: the whole of a workout with no exercises listed), or takes the check back. Shown at once. */
export type OnCheck = (workoutId: string, section: GymSection | null, done: boolean) => void;

/** After a check the next part's sits in the same place: a double tap is held off it this long. */
const CHECK_SETTLE_MS = 700;
const PAGE = 16;
const DONE_LOOK = "bg-emerald-600 text-white active:bg-emerald-700";

/** The part to be on when nobody picked one: the next to do, else the last (whose check is the workout's). */
export function sectionNow(workout: SectionedGymWorkout): GymSection | null {
  const sections = workout.sections.map(state => state.section);
  if (workout.done) return lastSection(sections);
  return currentSection(sections, workout.sections.filter(state => state.checkedAt).map(state => state.section)) ?? lastSection(sections);
}

export function KioskGymSections({ workout, others, picked, onPick, onPickWorkout, onCheck, line }: {
  workout: SectionedGymWorkout;
  /** Every one of the parents' workouts on this tab, when there's more than one. */
  others: GymWorkout[];
  picked: GymSection | null;
  onPick: (section: GymSection | null) => void;
  onPickWorkout: (workoutId: string) => void;
  onCheck: OnCheck;
  /** What to say about saving, if anything. */
  line: string | null;
}) {
  const sections = workout.sections.map(state => state.section);
  const section = picked && sections.includes(picked) ? picked : sectionNow(workout);
  const checked = section ? !!workout.sections.find(state => state.section === section)?.checkedAt : workout.done;
  const exercises = section ? workout.exercises.filter(exercise => exercise.section === section) : workout.exercises;
  const amounts = sectionAmounts(exercises);
  const [noteId, setNoteId] = useState<string | null>(null);
  const note = exercises.find(exercise => exercise.id === noteId) ?? null;
  const checkedAt = useRef(0);
  // One part only (an older workout, a run): the workout's own name says more than "Weights".
  const one = sections.length <= 1;
  const title = [workout.title, workoutTimeText(workout.scheduledTime), workout.durationMinutes ? `${workout.durationMinutes} min` : null].filter(Boolean).join(" · ");
  const name = one || !section ? workout.title : SECTION_NAMES[section];

  const check = () => {
    if (!workout.planned || Date.now() - checkedAt.current < CHECK_SETTLE_MS) return;
    checkedAt.current = Date.now();
    onCheck(workout.id, section, !checked);
    // Checked: on to the next part. Taken back: stay on it.
    onPick(checked ? section : null);
  };

  return (
    <section aria-label={workout.title} data-testid="gym-workout" data-section={section ?? ""}
      className={`relative flex h-full min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-3xl px-3 pb-2 pt-2 ${GLASS}`}>
      {others.length > 1 && (
        <div className="mb-1.5 flex shrink-0 gap-1.5" role="group" aria-label="Today's workouts">
          {others.map(other => (
            <button key={other.id} type="button" aria-pressed={other.id === workout.id} onClick={() => onPickWorkout(other.id)}
              className={`flex h-12 min-w-0 flex-1 items-center justify-center gap-1.5 rounded-2xl px-2 text-base font-medium ${other.id === workout.id ? "bg-primary/15 ring-2 ring-inset ring-primary" : "bg-muted/60"}`}>
              {other.done && <Check className="h-4 w-4 shrink-0 text-emerald-700 dark:text-emerald-400" strokeWidth={3} aria-label="Done" />}
              <FitText min={0.7}>{other.title}</FitText>
            </button>
          ))}
        </div>
      )}
      {!one && (
        <div className="flex shrink-0 gap-1.5" role="tablist" aria-label="Parts of the workout">
          {workout.sections.map(state => {
            const on = state.section === section;
            return (
              <button key={state.section} type="button" role="tab" aria-selected={on} onClick={() => onPick(state.section)}
                aria-label={`${SECTION_NAMES[state.section]}${state.checkedAt ? ", done" : ""}`}
                className={`flex h-12 min-w-0 flex-1 items-center justify-center gap-1.5 rounded-2xl px-1.5 text-lg font-semibold ${on ? "bg-primary text-primary-foreground" : "bg-muted/60 text-foreground/80 active:bg-muted"}`}>
                {state.checkedAt && (
                  <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-emerald-600 text-white"><Check className="h-3.5 w-3.5" strokeWidth={3.5} aria-hidden /></span>
                )}
                <FitText min={0.65}>{SECTION_NAMES[state.section]}</FitText>
              </button>
            );
          })}
        </div>
      )}
      <header className="flex shrink-0 items-center gap-3 border-b border-border/60 py-2">
        <div className="min-w-0 flex-1">
          {line ? <p role="status" className="my-0.5 rounded-lg bg-foreground px-2 py-0.5 text-base font-semibold text-background" data-testid="gym-not-saved"><FitText min={0.7}>{line}</FitText></p>
            : !one && <p className="text-sm font-medium text-foreground/75"><FitText min={0.8}>{title}</FitText></p>}
          <h2 className="text-[clamp(2rem,5.5vh,3rem)] font-semibold leading-tight">
            <FitText min={0.6}>{name}{amounts.header && <span className="font-bold tabular-nums text-primary">{"\u2002"}{amounts.header}</span>}</FitText>
          </h2>
          {one && !line && title !== workout.title && <p className="text-sm font-medium text-foreground/75">{title.slice(workout.title.length + 3)}</p>}
        </div>
        <button type="button" onClick={check} disabled={!workout.planned} aria-pressed={checked}
          aria-label={checked ? `${name} done. Tap to uncheck` : `Check off ${name}`} data-testid="gym-section-check"
          className={`flex h-16 w-16 shrink-0 items-center justify-center rounded-2xl ${checked ? DONE_LOOK : "border-[3px] border-emerald-600 bg-background/70 text-emerald-700/35 active:bg-emerald-500/20 dark:border-emerald-500 dark:text-emerald-400/40"}`}>
          <Check className="h-10 w-10" strokeWidth={3.5} aria-hidden />
        </button>
      </header>
      <ExerciseList key={`${workout.id}:${section}`} workout={workout} exercises={exercises} rows={amounts.rows} onNote={setNoteId} />
      {note && <Details exercise={note} onClose={() => setNoteId(null)} />}
    </section>
  );
}

function ExerciseList({ workout, exercises, rows, onNote }: { workout: SectionedGymWorkout; exercises: SectionedGymExercise[]; rows: string[]; onNote: (id: string) => void }) {
  const [page, setPage] = useState(0);
  const pages = Math.max(1, Math.ceil(exercises.length / PAGE));
  const at = Math.min(page, pages - 1);
  const shown = exercises.slice(at * PAGE, (at + 1) * PAGE);
  // A long list goes in two columns, down the first and then the second, when that makes the words larger.
  const inColumns = (columns: number) => (box: HTMLOListElement) => {
    box.style.gridTemplateColumns = `repeat(${columns},minmax(0,1fr))`;
    box.style.gridTemplateRows = `repeat(${Math.ceil(shown.length / columns)},minmax(min-content,1fr))`;
  };
  const [ref] = useFitType<HTMLOListElement>(JSON.stringify(shown.map((exercise, i) => [exercise.name, rows[at * PAGE + i], exercise.notes ? 1 : 0])), 64, 13,
    shown.length > 5 ? [inColumns(1), inColumns(2)] : [inColumns(1)]);
  if (exercises.length === 0) return <p className="flex flex-1 items-center justify-center text-xl text-foreground/75">No exercises listed for this one.</p>;
  return (
    <>
      <ol ref={ref} className="grid min-h-0 flex-1 grid-flow-col overflow-hidden gap-x-5 leading-[1.15]" data-testid="gym-exercises">
        {shown.map((exercise, i) => {
          const more = !!exercise.notes || !!exercise.weightLbs || shortExerciseName(exercise.name) !== exercise.name;
          const amount = rows[at * PAGE + i];
          const words = (
            <span className="block min-w-0 flex-1" data-fit-word>
              <span className="font-semibold">{shortExerciseName(exercise.name)}</span>
              {amount && <>{" "}<span className="inline-block text-[0.78em] font-medium tabular-nums text-foreground/75">{amount}</span></>}
            </span>
          );
          return (
            <li key={exercise.id} className="flex min-w-0 items-center gap-2 border-b border-border/50 last:border-b-0">
              {more ? (
                <button type="button" onClick={() => onNote(exercise.id)} aria-label={`${exercise.name}: notes`}
                  className="flex h-full min-w-0 flex-1 items-center gap-2 py-[0.08em] text-left active:bg-muted/40">
                  {words}<Info className="h-[clamp(16px,0.6em,24px)] w-[clamp(16px,0.6em,24px)] shrink-0 text-foreground/45" aria-hidden />
                </button>
              ) : <span className="flex min-w-0 flex-1 items-center py-[0.08em]">{words}</span>}
              {GYM_WEIGHTS_SHOWN && <span className="relative shrink-0 text-lg"><WeightChip workout={workout} exercise={exercise} still={false} /></span>}
            </li>
          );
        })}
      </ol>
      {pages > 1 && (
        <div className="flex shrink-0 items-center justify-end gap-2 pt-1">
          <span className="text-base font-medium tabular-nums">{at + 1}/{pages}</span>
          <button type="button" disabled={at === 0} onClick={() => setPage(at - 1)} aria-label="Earlier exercises" className="flex h-12 w-12 items-center justify-center rounded-2xl bg-muted/70 disabled:opacity-35"><ChevronLeft className="h-6 w-6" /></button>
          <button type="button" disabled={at >= pages - 1} onClick={() => setPage(at + 1)} aria-label="More exercises" className="flex h-12 w-12 items-center justify-center rounded-2xl bg-primary text-primary-foreground disabled:opacity-35"><ChevronRight className="h-6 w-6" /></button>
        </div>
      )}
    </>
  );
}

/** One exercise's whole name, sets and reps, planned weight and notes, over the list until a tap. */
function Details({ exercise, onClose }: { exercise: SectionedGymExercise; onClose: () => void }) {
  const close = useRef<HTMLButtonElement>(null);
  useEffect(() => { close.current?.focus({ preventScroll: true }); }, []);
  const facts = [sectionAmounts([exercise]).header, exercise.weightLbs ? `${exercise.weightLbs} lb` : ""].filter(Boolean).join(" · ");
  return (
    <div className="absolute inset-0 z-20 flex flex-col gap-2 bg-card p-4 text-card-foreground" onClick={onClose} data-testid="gym-exercise-notes">
      <div className="flex shrink-0 items-start gap-3">
        <div className="min-w-0 flex-1">
          <h3 className="break-words text-2xl font-semibold leading-tight">{exercise.name}</h3>
          {facts && <p className="mt-1 text-xl font-medium tabular-nums text-primary">{facts}</p>}
        </div>
        <button ref={close} type="button" onClick={onClose} aria-label="Back to the exercises" className="flex h-14 w-14 shrink-0 items-center justify-center rounded-2xl bg-muted text-foreground active:bg-muted/70"><X className="h-7 w-7" /></button>
      </div>
      {exercise.notes && <FitBlock className="min-h-0 flex-1 whitespace-pre-line" max={28} min={12} lineHeight={1.35}>{exercise.notes}</FitBlock>}
    </div>
  );
}
