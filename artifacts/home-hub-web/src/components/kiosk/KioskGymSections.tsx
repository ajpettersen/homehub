// The parents' workout on the gym screen, one part at a time (owner,
// 2026-12-29): Warm-up, Weights, Finishers, Stretching, as one card beside the
// kids' (KioskGymCards.tsx lays them out, all in one type size). The part's
// sets and reps are said once at the top ("3 x 10 each side") when they're all
// the same, then the exercises by their short names, and one check for the
// part. Checking it goes on to the next part; the last one's check completes
// the workout. The labels along the top go back (to uncheck a mistake) or
// ahead. An exercise's notes are a tap on its name away.

import { memo, useEffect, useRef, useState } from "react";
import { Check, Info, X } from "lucide-react";
import { GYM_WEIGHTS_SHOWN, workoutTimeText, type GymWorkout } from "@/lib/gymScreen";
import type { SectionedGymExercise, SectionedGymWorkout } from "@/lib/gymChecks";
import { SECTION_NAMES, currentSection, lastSection, sectionAmounts, shortExerciseName, type GymSection } from "@/lib/gymSections";
import { FitBlock } from "./KioskFitText";
import { GymList } from "./KioskGymCards";
import { WeightChip } from "./KioskGymWeights";
import { GLASS } from "./kioskLayout";

/** Checks a part (null: the whole of a workout with no exercises listed), or takes the check back. Shown at once. */
export type OnCheck = (workoutId: string, section: GymSection | null, done: boolean) => void;

/** After a check the next part's sits in the same place: a double tap is held off it this long. */
const CHECK_SETTLE_MS = 700;
const DONE_LOOK = "bg-emerald-600 text-white active:bg-emerald-700";

/** The part to be on when nobody picked one: the next to do, else the last (whose check is the workout's). */
export function sectionNow(workout: SectionedGymWorkout): GymSection | null {
  const sections = workout.sections.map(state => state.section);
  if (workout.done) return lastSection(sections);
  return currentSection(sections, workout.sections.filter(state => state.checkedAt).map(state => state.section)) ?? lastSection(sections);
}

/** The part on screen (`picked`, else the one to be on) and its exercises. */
export function sectionShown(workout: SectionedGymWorkout, picked: GymSection | null): { section: GymSection | null; exercises: SectionedGymExercise[] } {
  const section = picked && workout.sections.some(state => state.section === picked) ? picked : sectionNow(workout);
  return { section, exercises: section ? workout.exercises.filter(exercise => exercise.section === section) : workout.exercises };
}

/** Drawn again only when something of its own changes: not for a kid's set. */
export const KioskGymSections = memo(function KioskGymSections({ workout, others, picked, onPick, onMoveOn, onCheck, line, per, big }: {
  workout: SectionedGymWorkout;
  /** Every one of the parents' workouts on this tab, when there's more than one. */
  others: GymWorkout[];
  picked: GymSection | null;
  /** Another workout, another part of one, or (null) whatever is next. */
  onPick: (workoutId: string | null, section: GymSection | null) => void;
  /** Stays on the part just checked long enough to see its check, then goes on to whatever is next. */
  onMoveOn: (workoutId: string, section: GymSection | null, last: boolean) => void;
  onCheck: OnCheck;
  /** What to say about saving, if anything. */
  line: string | null;
  /** Exercises shown at a time. */
  per: number;
  /** Alone on the screen: its header is bigger too. */
  big: boolean;
}) {
  const sections = workout.sections.map(state => state.section);
  const { section, exercises } = sectionShown(workout, picked);
  const checked = section ? !!workout.sections.find(state => state.section === section)?.checkedAt : workout.done;
  const amounts = sectionAmounts(exercises);
  const [noteId, setNoteId] = useState<string | null>(null);
  const note = exercises.find(exercise => exercise.id === noteId) ?? null;
  const checkedAt = useRef(0);
  // One part only (an older workout, a run): the workout's own name says more than "Weights".
  const one = sections.length <= 1;
  // "6:30 AM" and "45 min" never break across lines, and the title isn't said again under the workouts' own buttons.
  const when = [workoutTimeText(workout.scheduledTime), workout.durationMinutes ? `${workout.durationMinutes} min` : null].filter(Boolean).map(words => words!.replace(/\s/g, "\u00a0"));
  const title = [...(one || others.length > 1 ? [] : [workout.title]), ...when].join(" · ");
  const name = one || !section ? workout.title : SECTION_NAMES[section];

  const check = () => {
    if (!workout.planned || Date.now() - checkedAt.current < CHECK_SETTLE_MS) return;
    checkedAt.current = Date.now();
    onCheck(workout.id, section, !checked);
    // Checked: on to the next part. Taken back: stay on it.
    // The last part's check finishes the workout.
    if (checked) onPick(workout.id, section);
    else onMoveOn(workout.id, section, section === lastSection(sections));
  };

  return (
    <section aria-label={workout.title} data-testid="gym-workout" data-section={section ?? ""}
      className={`relative flex h-full min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-3xl px-2.5 pb-1.5 pt-2 ${GLASS}`}>
      {others.length > 1 && (
        <div className="mb-1.5 flex shrink-0 flex-wrap gap-1.5" role="group" aria-label="Today's workouts">
          {others.map(other => (
            <button key={other.id} type="button" aria-label={`${other.title}${other.done ? ", done" : ""}`} aria-pressed={other.id === workout.id} onClick={() => onPick(other.id, null)}
              className={`relative flex min-h-12 min-w-0 flex-[1_1_max(4rem,20%)] items-center justify-center rounded-2xl px-1 py-1 text-sm font-medium leading-tight ${other.id === workout.id ? "bg-primary/15 ring-2 ring-inset ring-primary" : "bg-muted/60 ring-1 ring-inset ring-foreground/20"}`}>
              {other.done && <DoneMark />}
              <span className="min-w-0 break-words">{other.title}</span>
            </button>
          ))}
        </div>
      )}
      {!one && (
        // Four across, or two by two in a narrow card.
        <div className="flex shrink-0 flex-wrap gap-1.5" role="tablist" aria-label="Parts of the workout">
          {workout.sections.map(state => {
            const on = state.section === section;
            return (
              <button key={state.section} type="button" role="tab" aria-selected={on} onClick={() => onPick(workout.id, state.section)}
                aria-label={`${SECTION_NAMES[state.section]}${state.checkedAt ? ", done" : ""}`}
                className={`relative flex h-11 min-w-0 flex-[1_1_clamp(20%,calc((370px_-_100%)*999),45%)] items-center justify-center rounded-xl font-semibold ${big ? "text-lg" : "text-[15px]"} ${on ? "bg-primary text-primary-foreground" : "bg-muted/60 text-foreground/80 ring-1 ring-inset ring-foreground/20 active:bg-muted"}`}>
                {SECTION_NAMES[state.section]}
                {state.checkedAt && <DoneMark />}
              </button>
            );
          })}
        </div>
      )}
      {/* The check keeps to the top, so a longer header in the next part doesn't move it under a finger. */}
      <header className="flex shrink-0 items-start gap-2 border-b border-border/60 py-1.5">
        <div className="min-w-0 flex-1 self-center">
          <h2 className={`font-semibold leading-tight ${big ? "text-[clamp(2rem,5.5vh,3rem)]" : "text-[22px]"}`}>
            {name}{amounts.header && <>{" "}<span className="inline-block font-bold tabular-nums text-primary">{amounts.header}</span></>}
          </h2>
          {line ? <p role="status" className="mt-0.5 rounded-lg bg-foreground px-2 py-0.5 text-sm font-semibold text-background" data-testid="gym-not-saved">{line}</p>
            : title && <p className="text-sm font-medium leading-snug text-foreground/75">{title}</p>}
        </div>
        <button type="button" onClick={check} disabled={!workout.planned} aria-pressed={checked}
          aria-label={checked ? `${name} done. Tap to uncheck` : `Check off ${name}`} data-testid="gym-section-check"
          className={`flex shrink-0 items-center justify-center rounded-2xl ${big ? "h-16 w-16" : "h-14 w-14"} ${checked ? DONE_LOOK : "border-[3px] border-emerald-600 bg-background/70 text-emerald-700/35 active:bg-emerald-500/20 dark:border-emerald-500 dark:text-emerald-400/40"}`}>
          <Check className={big ? "h-10 w-10" : "h-9 w-9"} strokeWidth={3.5} aria-hidden />
        </button>
      </header>
      {exercises.length === 0 && <p className="shrink-0 py-3 text-foreground/75">No exercises listed for this one.</p>}
      <GymList key={`${workout.id}:${section}`} per={per} title={workout.title}>
        {exercises.map((exercise, i) => <ExerciseRow key={exercise.id} workout={workout} exercise={exercise} amount={amounts.rows[i]} onNote={setNoteId} />)}
      </GymList>
      {note && <Details exercise={note} onClose={() => setNoteId(null)} />}
    </section>
  );
}, (before, after) => before.per === after.per && before.big === after.big && before.picked === after.picked && before.line === after.line
  && before.onPick === after.onPick && before.onMoveOn === after.onMoveOn && before.onCheck === after.onCheck
  && JSON.stringify([before.workout, before.others]) === JSON.stringify([after.workout, after.others]));

/** The small check on the corner of a part (or a workout) that's done: it takes no room from the words. */
const DoneMark = () => (
  <span className="absolute -right-0.5 -top-1 flex h-[1.15rem] w-[1.15rem] items-center justify-center rounded-full bg-emerald-600 text-white"><Check className="h-3 w-3" strokeWidth={4} aria-hidden /></span>
);

/** One exercise, in the kids' rows' look (KioskGymKidParts.tsx KidExerciseRow). */
function ExerciseRow({ workout, exercise, amount, onNote }: { workout: SectionedGymWorkout; exercise: SectionedGymExercise; amount: string; onNote: (id: string) => void }) {
  const more = !!exercise.notes || !!exercise.weightLbs || shortExerciseName(exercise.name) !== exercise.name;
  const words = (
    <span className="block min-w-0 flex-1 [overflow-wrap:var(--gym-break,break-word)] leading-snug [text-wrap-mode:var(--gym-wrap)]" data-fit-word>
      <span className="font-semibold">{shortExerciseName(exercise.name)}</span>
      {amount && <>{" "}<span className="inline-block text-[0.85em] font-medium tabular-nums text-foreground/75">{amount}</span></>}
    </span>
  );
  return (
    <li className="flex min-w-0 items-center gap-2 border-b border-border/50 last:border-b-0">
      {more ? (
        <button type="button" onClick={() => onNote(exercise.id)} aria-label={`${exercise.name}: notes`}
          className="flex h-full min-w-0 flex-1 items-center gap-1 py-[0.28em] text-left active:bg-muted/40">
          {words}<Info className="h-[clamp(14px,0.7em,24px)] w-[clamp(14px,0.7em,24px)] shrink-0 text-foreground/45" aria-hidden />
        </button>
      ) : <span className="flex min-w-0 flex-1 items-center py-[0.28em]">{words}</span>}
      {GYM_WEIGHTS_SHOWN && <span className="relative shrink-0 text-lg"><WeightChip workout={workout} exercise={exercise} still={false} /></span>}
    </li>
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
