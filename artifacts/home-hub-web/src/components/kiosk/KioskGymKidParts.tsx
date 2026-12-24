import { useEffect, useRef, useState, type ReactNode } from "react";
import { Check, Loader2 } from "lucide-react";
import {
  announceKidFinished, setLooks, setTap, type GymKidExercise, type GymKidWorkout, type SetAnswer, type SetLook,
} from "@/lib/gymKids";
import { starsChipName } from "@/lib/kioskCelebrate";
import { KioskAvatar } from "./KioskAvatar";
import { KIOSK_TAP } from "./kioskSizes";
import { routineIcon } from "./routineIcons";
import { StarBadge } from "./StarBadge";

// A kid's workout card on the gym screen's Workout tab, beside the parents' (components/kiosk/KioskGymWorkouts.tsx
// lays them out and measures them): the header (the kid's letter and first name, the workout's name, then a row of
// Set 1, Set 2, Set 3 ending in what it's worth), and the exercises once each with their pictures. One tap does the
// next set, a second tap on the last one done takes it back, later ones wait. The last set pays the stars at once
// (the server's answer says so) and that's the one moment the rest hangs on (lib/gymKids.ts announceKidFinished):
// the stars, "Great job!", anything later. Words wrap between words and are never cut off; the type comes from the
// card's step (GYM_ROW_TYPE), shared with the parents' cards.

/** A step of the gym cards' type (GYM_ROW_TYPE in kioskTextFit.ts). */
export interface GymType { title: string; name: string; detail: string }

/** What tapping a set asks for; resolves to the server's answer. */
export type OnKidSet = (workout: GymKidWorkout, set: number, done: boolean) => Promise<SetAnswer>;

/** The space around an exercise's row, and its picture's size, as the type steps down (0 largest). */
const ROW_SPACE = ["gap-3 py-2", "gap-3 py-2", "gap-2.5 py-1.5", "gap-2.5 py-1.5", "gap-2 py-1", "gap-2 py-1", "gap-1.5 py-1", "gap-1.5 py-0.5", "gap-1.5 py-0.5"] as const;
const PICTURE = [
  "h-10 w-10 rounded-xl [&>svg]:h-6 [&>svg]:w-6", "h-10 w-10 rounded-xl [&>svg]:h-6 [&>svg]:w-6", "h-9 w-9 rounded-xl [&>svg]:h-5 [&>svg]:w-5",
  "h-9 w-9 rounded-xl [&>svg]:h-5 [&>svg]:w-5", "h-8 w-8 rounded-lg [&>svg]:h-5 [&>svg]:w-5", "h-7 w-7 rounded-lg [&>svg]:h-4 [&>svg]:w-4",
  "h-7 w-7 rounded-lg [&>svg]:h-4 [&>svg]:w-4", "h-6 w-6 rounded-md [&>svg]:h-4 [&>svg]:w-4", "h-6 w-6 rounded-md [&>svg]:h-3.5 [&>svg]:w-3.5",
] as const;
const at = <T,>(list: readonly T[], step: number) => list[Math.max(0, Math.min(list.length - 1, step))];

/** The space between two set buttons, px. */
const SET_GAP_PX = 6;
/**
 * A set button: a finger's height, whatever the type, and just narrow enough that two go across the narrowest card
 * column (90 px, lib/gymScreen.ts cardsGeometry).
 */
const SET_BUTTON = { width: 42, height: KIOSK_TAP } as const;

/**
 * A kid's card header: their letter in their colour and first name, the workout's name (whole, wrapping between
 * words), then their sets and what finishing is worth. As tall in every state, so nothing moves under a finger when a
 * set is done; measured with the parents' headers (`still`: a measuring copy, no taps).
 */
export function KidCardHeader({ workout, type, minHeight, onSet, still = false }: {
  workout: GymKidWorkout; type: GymType;
  /** The tallest header among the cards, so their lists start level. */
  minHeight?: number;
  onSet: OnKidSet;
  still?: boolean;
}) {
  return (
    <header className="flex shrink-0 flex-col gap-1 border-b border-border/60 pt-2" style={minHeight ? { minHeight } : undefined}>
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <KioskAvatar memberId={null} name={workout.kidName} initials={null} color={workout.kidColor} className="h-10 w-10 text-base font-bold" />
        {/* First names only. One too long for beside the letter goes under it (never broken in two there); wider
            than the whole card, it wraps, never "…". */}
        <h2 className={`min-w-0 flex-[1_1_auto] break-words font-semibold ${type.title}`}>{workout.kidName}</h2>
      </div>
      <p className={`break-words font-medium text-foreground/75 ${type.detail}`}>{workout.name}</p>
      <KidSets workout={workout} onSet={onSet} still={still} trailing={workout.points > 0 && (
        // Where the stars fly when the congratulations can't show (KioskStarBurst finds it by first name).
        // On a row of its own (a narrow card) it's only as tall as itself, which leaves the exercises 20 px more.
        <span className="flex shrink-0 items-center" data-kid-stars-name={still ? undefined : starsChipName(workout.kidName)}>
          <StarBadge stars={workout.points} size="sm" />
        </span>
      )} />
    </header>
  );
}

/** One exercise: its picture and its words, the whole of them. */
export function KidExerciseRow({ exercise, type, step, still = false }: { exercise: GymKidExercise; type: GymType; step: number; still?: boolean }) {
  const Icon = routineIcon(exercise.icon);
  return (
    <li className={`flex items-start border-b border-border/50 last:border-b-0 ${at(ROW_SPACE, step)}`} aria-hidden={still || undefined}>
      <span className={`flex shrink-0 items-center justify-center bg-primary/12 text-primary ${at(PICTURE, step)}`} aria-hidden="true"><Icon /></span>
      <p data-fit-text className={`min-w-0 flex-1 self-center break-words font-semibold ${type.name}`}>{exercise.text}</p>
    </li>
  );
}

/** A card with no exercises (every step was for snowy days, say): one line, so the card still has a body. */
export function KidNoExercises({ type, still = false }: { type: GymType; still?: boolean }) {
  return <li className={`py-1 text-foreground/75 ${type.detail}`} aria-hidden={still || undefined}>No exercises today. Just do the sets!</li>;
}

/**
 * A kid's sets, under their name: Set 1, Set 2, Set 3, a finger's size each, then `trailing` (what it's worth),
 * wrapping onto another row when the card is narrow. One size in every state. `still`: a measuring copy (no taps).
 */
export function KidSets({ workout, onSet, still = false, trailing }: { workout: GymKidWorkout; onSet: OnKidSet; still?: boolean; trailing?: ReactNode }) {
  const looks = setLooks(workout);
  const [busy, setBusy] = useState<number | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const buttons = useRef<Record<number, HTMLButtonElement | null>>({});

  useEffect(() => {
    if (!problem) return;
    const timer = window.setTimeout(() => setProblem(null), 6_000);
    return () => window.clearTimeout(timer);
  }, [problem]);

  const tap = async (set: number) => {
    if (still || busy !== null) return;
    const wanted = setTap(workout, set);
    if (!wanted) return;
    setProblem(null);
    setBusy(set);
    const rect = buttons.current[set]?.getBoundingClientRect() ?? null;
    let answer: SetAnswer;
    try {
      answer = await onSet(workout, set, wanted.done);
    } catch {
      answer = { ok: false, problem: "Couldn't reach HomeHub. Try again.", reload: false };
    }
    setBusy(null);
    if (!answer.ok) {
      if (answer.problem) setProblem(answer.problem);
      return;
    }
    if (answer.justFinished) {
      announceKidFinished({
        name: workout.kidName, kidColor: workout.kidColor, stars: answer.pointsEarned, workout: workout.name,
        from: rect ? { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 } : null,
      });
    }
  };

  return (
    <div className="relative shrink-0 pb-2 pt-1" aria-hidden={still || undefined}>
      <div className="flex flex-wrap items-center" style={{ gap: SET_GAP_PX }} role={still ? undefined : "group"} aria-label={still ? undefined : `${workout.kidName}'s sets`}>
        {looks.map((look, index) => (
          <SetButton key={index} set={index + 1} look={look} saving={busy === index + 1} still={still}
            buttonRef={element => { buttons.current[index + 1] = element; }} onTap={() => void tap(index + 1)} workout={workout} />
        ))}
        {trailing}
      </div>
      {/* Over the list's first lines for a moment, never wider than the card: the card keeps its height. */}
      {problem && (
        <p role="alert" className="absolute inset-x-0 top-full z-10 rounded-xl bg-destructive px-2 py-1 text-center text-sm font-semibold leading-tight text-destructive-foreground shadow-lg">
          {problem}
        </p>
      )}
    </div>
  );
}

const LOOKS: Record<SetLook, string> = {
  done: "bg-emerald-600 text-white",
  undo: "bg-emerald-600 text-white ring-2 ring-emerald-300 ring-offset-2 ring-offset-background active:bg-emerald-700 dark:ring-emerald-700",
  next: "border-2 border-emerald-500 bg-background/70 text-emerald-800 shadow-sm active:bg-emerald-500/15 dark:text-emerald-200",
  later: "border-2 border-dashed border-muted-foreground/40 bg-background/30 text-foreground/75",
};

function SetButton({ set, look, saving, still, buttonRef, onTap, workout }: {
  set: number; look: SetLook; saving: boolean; still: boolean; workout: GymKidWorkout;
  buttonRef: (element: HTMLButtonElement | null) => void; onTap: () => void;
}) {
  const done = look === "done" || look === "undo";
  const label = workout.finished ? `Set ${set} done` : look === "undo" ? `Set ${set} done. Tap to take it back` : look === "next" ? `Set ${set}: tap when it's done` : `Set ${set}, after set ${set - 1}`;
  return (
    <button ref={buttonRef} type="button" onClick={onTap} tabIndex={still ? -1 : undefined}
      disabled={!still && (look === "done" || look === "later" || saving)} aria-label={label}
      className={`flex shrink-0 flex-col items-center justify-center rounded-2xl leading-none transition-colors ${LOOKS[look]}`}
      style={SET_BUTTON} data-set-look={look}>
      <span className="text-[11px] font-semibold uppercase leading-none tracking-wide">Set</span>
      {saving
        ? <Loader2 className="mt-0.5 h-5 w-5 animate-spin" aria-hidden="true" />
        : done ? <Check className="mt-0.5 h-5 w-5" strokeWidth={3} aria-hidden="true" /> : <span className="mt-1 text-lg font-bold leading-none tabular-nums">{set}</span>}
    </button>
  );
}
