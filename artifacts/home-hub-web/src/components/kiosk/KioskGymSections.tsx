// The parents' workout on the gym screen, one part at a time (owner,
// 2026-12-29): Warm-up, Weights, Finishers, Stretching, as one card beside the
// kids' (KioskGymCards.tsx lays them out, all in one type size). The part's
// sets and reps are said once at the top ("3 x 10 each side") when they're all
// the same, then the exercises by their short names, and one check for the
// part. Checking it goes on to the next part; the last one's check completes
// the workout. The arrows beside the check go back (to uncheck a mistake) or
// ahead. An exercise's notes are a tap on its name away.

import { memo, useEffect, useRef, useState, type MouseEvent } from "react";
import { Check, ChevronLeft, ChevronRight, Info, X } from "lucide-react";
import { GYM_WEIGHTS_SHOWN, type GymWorkout } from "@/lib/gymScreen";
import type { SectionedGymExercise, SectionedGymWorkout } from "@/lib/gymChecks";
import { EACH_SIDE_TEXT, SECTION_NAMES, currentSection, lastSection, sectionAmounts, shortExerciseName, type GymSection } from "@/lib/gymSections";
import { FitBlock, FitText } from "./KioskFitText";
import { BackToAll, GYM_ROW, OpenBig } from "./KioskGymBig";
import { GymList } from "./KioskGymCards";
import { WeightChip } from "./KioskGymWeights";
import { GLASS } from "./kioskLayout";

/** Checks a part (null: the whole of a workout with no exercises listed), or takes the check back. Shown at once. */
export type OnCheck = (workoutId: string, section: GymSection | null, done: boolean) => void;

/** After a check the next part's sits in the same place, an arrow beside it: a double tap is held off them this long, and off the check after an arrow. */
const CHECK_SETTLE_MS = 700;
/** Between two arrow taps: a double tap moves one part, two taps meant move two. */
const ARROW_SETTLE_MS = 500;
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
export const KioskGymSections = memo(function KioskGymSections({ workout, others, picked, onPick, onMoveOn, onCheck, onOpen, line, per, big, alone }: {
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
  /** Fills the screen with this card, or, there, goes back to everyone's. */
  onOpen?: (card: string) => void;
  /** Filling the screen because somebody asked. */
  big: boolean;
  /** Nobody else's workout is on the page: its header is bigger too. */
  alone: boolean;
}) {
  const sections = workout.sections.map(state => state.section);
  const { section, exercises } = sectionShown(workout, picked);
  const checked = section ? !!workout.sections.find(state => state.section === section)?.checkedAt : workout.done;
  const amounts = sectionAmounts(exercises);
  const [noteId, setNoteId] = useState<string | null>(null);
  const note = exercises.find(exercise => exercise.id === noteId) ?? null;
  // The part's name is said once, and the workout's nowhere (owner, 2026-12-29).
  const one = sections.length <= 1;
  const name = section && !one ? SECTION_NAMES[section] : "Workout";

  // The arrows and the check sit side by side and stay put while the parts change under them, so a double tap must
  // count once: by when the finger came down (a slow tablet may hand over both taps late).
  const pressed = useRef({ at: -Infinity, check: false });
  const settled = (event: MouseEvent, isCheck: boolean) => {
    const wait = isCheck || pressed.current.check ? CHECK_SETTLE_MS : ARROW_SETTLE_MS;
    if (event.timeStamp - pressed.current.at < wait) {
      // Tapping and tapping the check never goes further than one part.
      if (isCheck && pressed.current.check) pressed.current.at = event.timeStamp;
      return false;
    }
    pressed.current = { at: event.timeStamp, check: isCheck };
    return true;
  };
  const check = (event: MouseEvent) => {
    if (!workout.planned || !settled(event, true)) return;
    onCheck(workout.id, section, !checked);
    // Checked: on to the next part. Taken back: stay on it.
    // The last part's check finishes the workout.
    if (checked) onPick(workout.id, section);
    else onMoveOn(workout.id, section, section === lastSection(sections));
  };

  const large = big || alone;
  const amount = large ? amounts.header : shortSide(amounts.header);
  // Back, check, ahead, together (owner, 2026-12-29): the arrow only moves on, the check checks and moves on. Fixed sizes
  // from the card's left edge (its right edge on the big card), so they never move between parts.
  const at = section ? sections.indexOf(section) : 0;
  const arrow = (step: -1 | 1) => {
    const to = sections[at + step];
    const Icon = step < 0 ? ChevronLeft : ChevronRight;
    return (
      <button type="button" disabled={!to} onClick={event => { if (settled(event, false)) onPick(workout.id, to); }}
        aria-label={to ? `${step < 0 ? "Back" : "Ahead"} to ${SECTION_NAMES[to]}` : step < 0 ? "No part before this one" : "No part after this one"}
        data-testid={step < 0 ? "gym-part-back" : "gym-part-next"}
        className={`flex shrink-0 items-center justify-center rounded-xl text-foreground/75 ring-1 ring-inset ring-foreground/20 active:bg-muted disabled:opacity-30 ${large ? "h-16 w-16" : "h-11 w-11"}`}>
        <Icon className={large ? "h-9 w-9" : "h-6 w-6"} strokeWidth={2.5} aria-hidden />
      </button>
    );
  };
  const controls = (
    <div className={`flex shrink-0 items-center ${large ? "gap-3" : one ? "" : "w-full gap-[clamp(6px,5%,8px)]"}`} role="group" aria-label="Parts of the workout" data-testid="gym-part-controls">
      {!one && arrow(-1)}
      <button type="button" onClick={check} disabled={!workout.planned} aria-pressed={checked}
        aria-label={checked ? `${name} done. Tap to uncheck` : `Check off ${name}`} data-testid="gym-section-check"
        className={`flex items-center justify-center rounded-xl ${large ? "h-16 w-24 shrink-0" : `h-11 w-[4.25rem] ${one ? "shrink-0" : "min-w-11"}`} ${checked ? DONE_LOOK : "border-[3px] border-emerald-600 bg-background text-emerald-700/40 active:bg-emerald-500/30 dark:border-emerald-500 dark:text-emerald-400/45"}`}>
        <Check className={large ? "h-11 w-11" : "h-8 w-8"} strokeWidth={3.5} aria-hidden />
      </button>
      {!one && arrow(1)}
    </div>
  );
  // The part's name, once, with its sets and reps: one line, smaller when it's long, so nothing under it moves.
  const words = (
    <h2 className={`w-full font-semibold leading-none tracking-tight ${large ? "text-[clamp(1.75rem,5.5vh,3rem)]" : "text-2xl"}`}>
      <FitText min={0.5}>
        {(!one || !amount) && name}{!one && amount && " "}{amount && <span className="font-bold tabular-nums text-primary">{amount}</span>}
      </FitText>
      {!one && !big && (
        // Which parts are done, and which this is.
        <span className="mt-1 flex h-1.5 items-center gap-1.5" aria-hidden data-testid="gym-part-dots">
          {workout.sections.map(state => <span key={state.section} className={`h-1.5 rounded-full ${state.section === section ? "w-4" : "w-1.5"} ${state.checkedAt ? "bg-emerald-600" : state.section === section ? "bg-primary" : "bg-foreground/30"}`} />)}
        </span>
      )}
    </h2>
  );
  return (
    <section aria-label="Parents" data-testid="gym-workout" data-section={section ?? ""}
      className={`relative flex h-full min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-2xl px-2 ${GLASS}`}>
      {others.length > 1 && (
        <div className="mt-1 flex shrink-0 flex-wrap gap-1" role="group" aria-label="Today's workouts">
          {others.map((other, i) => (
            <button key={other.id} type="button" aria-label={`Workout ${i + 1}${other.done ? ", done" : ""}`} aria-pressed={other.id === workout.id} onClick={() => onPick(other.id, null)}
              className={`relative flex min-h-11 min-w-11 flex-1 items-center justify-center rounded-xl text-lg font-medium leading-tight ${other.id === workout.id ? "bg-primary/15 ring-2 ring-inset ring-primary" : "bg-muted/60 ring-1 ring-inset ring-foreground/20"}`}>
              {other.done && <DoneMark />}
              {i + 1}
            </button>
          ))}
        </div>
      )}
      {big ? (
        <div className="flex shrink-0 items-center gap-3 border-b border-border/60 py-1.5">
          {onOpen && <BackToAll onBack={() => onOpen("parents")} />}
          <div className="min-w-0 flex-1">{words}</div>
          {controls}
        </div>
      ) : (
        <header className={`shrink-0 border-b border-border/60 pb-1 pt-1 ${one ? "flex items-center gap-1.5" : ""}`}>
          <OpenBig label="Parents" onOpen={onOpen && (() => onOpen("parents"))}>
            {words}
          </OpenBig>
          {controls}
        </header>
      )}
      {line && <p role="status" className="mt-0.5 shrink-0 rounded-lg bg-foreground px-2 py-0.5 text-sm font-semibold text-background" data-testid="gym-not-saved">{line}</p>}
      {exercises.length === 0 && <p className="shrink-0 py-3 text-foreground/75">No exercises listed for this one.</p>}
      <GymList key={`${workout.id}:${section}`} per={per} title="Parents">
        {exercises.map((exercise, i) => <ExerciseRow key={exercise.id} workout={workout} exercise={exercise} amount={large ? amounts.rows[i] : shortSide(amounts.rows[i])} onNote={setNoteId} />)}
      </GymList>
      {note && <Details exercise={note} onClose={() => setNoteId(null)} />}
    </section>
  );
}, (before, after) => before.per === after.per && before.big === after.big && before.alone === after.alone && before.onOpen === after.onOpen && before.picked === after.picked && before.line === after.line
  && before.onPick === after.onPick && before.onMoveOn === after.onMoveOn && before.onCheck === after.onCheck
  && JSON.stringify([before.workout, before.others]) === JSON.stringify([after.workout, after.others]));

/** The small check on the corner of a part (or a workout) that's done: it takes no room from the words. */
const DoneMark = () => (
  <span className="absolute -right-0.5 -top-1 flex h-[1.15rem] w-[1.15rem] items-center justify-center rounded-full bg-emerald-600 text-white"><Check className="h-3 w-3" strokeWidth={4} aria-hidden /></span>
);

/** "each side" as "each" where the line is short: the exercise's name says which side. */
const shortSide = (words: string) => words.replace(EACH_SIDE_TEXT, "each");

/** One exercise, in the kids' rows' look (KioskGymKidParts.tsx KidExerciseRow). */
function ExerciseRow({ workout, exercise, amount, onNote }: { workout: SectionedGymWorkout; exercise: SectionedGymExercise; amount: string; onNote: (id: string) => void }) {
  const more = !!exercise.notes || !!exercise.weightLbs || shortExerciseName(exercise.name) !== exercise.name;
  const info = more && <>{"\u00a0"}<Info className="inline-block h-[0.55em] w-[0.55em] align-baseline text-foreground/45" aria-hidden /></>;
  // With no amount the sign stays with the last word: alone on a line it looks like another exercise.
  const all = shortExerciseName(exercise.name), cut = amount || !more ? all.length : all.lastIndexOf(" ") + 1;
  const words = (
    <span className="block min-w-0 flex-1 [overflow-wrap:var(--gym-break,break-word)] leading-[1.15]" data-fit-word>
      <span className="font-semibold">{all.slice(0, cut)}</span>
      {amount && <>{" "}<span className="inline-block text-[0.85em] font-bold tabular-nums text-primary">{amount}{info}</span></>}
      {!amount && more && <span className="whitespace-nowrap"><span className="font-semibold">{all.slice(cut)}</span>{info}</span>}
    </span>
  );
  return (
    <li className={`flex min-w-0 items-center gap-2 ${GYM_ROW}`}>
      {more ? (
        <button type="button" onClick={() => onNote(exercise.id)} aria-label={`${exercise.name}: notes`}
          className="flex h-full min-h-[var(--gym-row)] min-w-0 flex-1 items-center py-[var(--gym-pad)] text-left active:bg-muted/40">
          {words}
        </button>
      ) : <span className="flex min-w-0 flex-1 items-center py-[var(--gym-pad)]">{words}</span>}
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
