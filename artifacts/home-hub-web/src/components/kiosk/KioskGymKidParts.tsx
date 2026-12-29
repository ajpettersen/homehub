import { createContext, useContext, useEffect, useRef, useState } from "react";
import { Check, Loader2, Plus, Trophy } from "lucide-react";
import {
  announceKidFinished, atEndGame, endGameSet, hasEndGame, scoreChipText, setLooks, setTap, type GymKidExercise, type GymKidWorkout, type SetAnswer, type SetLook,
} from "@/lib/gymKids";
import { starsChipName } from "@/lib/kioskCelebrate";
import { KioskAvatar } from "./KioskAvatar";
import { FitText } from "./KioskFitText";
import { KIOSK_TAP } from "./kioskSizes";
import { routineIcon } from "./routineIcons";
import { StarBadge } from "./StarBadge";

// The parts of a kid's workout card on the gym screen (KioskGymCards.tsx): the header (the kid's letter and first
// name, what it's worth, the workout's name, then Set 1, Set 2, Set 3), and the exercises once each with their
// pictures. One tap does the next set, a second tap on the last one done takes it back, later ones wait. The last set
// (or the game after it) pays the stars at once (the server's answer says so) and that's the one moment the rest hangs
// on (lib/gymKids.ts announceKidFinished): the stars, "Great job!", anything later. Words wrap between words and are
// never cut off; the exercises size themselves in em, from the type all the cards share.

/**
 * Opens the number pad for a kid's exercise that keeps score (components/kiosk/KioskGymScreen.tsx provides it).
 * Null (a screen without scores): the chips are drawn but take no tap.
 */
export const GymScoreContext = createContext<((workout: GymKidWorkout, exercise: GymKidExercise) => void) | null>(null);

/** What tapping a set asks for; resolves to the server's answer. */
export type OnKidSet = (workout: GymKidWorkout, set: number, done: boolean) => Promise<SetAnswer>;

/** The space between two set buttons, px. */
const SET_GAP_PX = 6;
/** A set button: a finger's size, whatever the type (a little narrower when four share a narrow card's line). */
const SET_BUTTON = { width: KIOSK_TAP, height: KIOSK_TAP } as const;
/** Each button takes the taps in the gap beside it too, so a tap between two sets is never lost. */
const SET_TAP = "relative before:absolute before:-inset-x-[3px] before:inset-y-0 before:content-['']";
/** A kid's card header, their sets beside their name when the card is wide enough. As tall in every state, so nothing moves under a finger when a set is done. */
export function KidCardHeader({ workout, onSet }: { workout: GymKidWorkout; onSet: OnKidSet }) {
  return (
    <header className="flex shrink-0 flex-wrap items-center gap-x-2 border-b border-border/60 pt-1.5">
      <div className="flex min-w-0 flex-[1_1_170px] items-center gap-2">
        <KioskAvatar memberId={null} name={workout.kidName} initials={null} color={workout.kidColor} className="h-10 w-10 shrink-0 text-base font-bold" />
        <div className="min-w-0 flex-1">
          {/* The stars beside the name, never on a line of their own: that's a line of exercises, and every card's sets line up. */}
          <div className="flex min-w-0 items-center gap-1.5">
            <h2 className="min-w-0 text-[22px] font-semibold leading-tight"><FitText min={0.6} wordMin={0.45}>{workout.kidName}</FitText></h2>
            {/* Where the stars fly when the congratulations can't show (KioskStarBurst finds it by first name). */}
            {workout.points > 0 && <span className="flex shrink-0" data-kid-stars-name={starsChipName(workout.kidName)}><StarBadge stars={workout.points} size="fit" /></span>}
          </div>
          <p className="break-words text-sm font-medium leading-snug text-foreground/75">{workout.name}</p>
        </div>
      </div>
      <KidSets workout={workout} onSet={onSet} />
    </header>
  );
}

/**
 * One exercise: its picture and its words, the whole of them. One that keeps score ends in its chip, at the row's
 * right edge, and the whole row takes the tap (a finger's target however small the type; neighbours never overlap).
 */
export function KidExerciseRow({ workout, exercise }: { workout: GymKidWorkout; exercise: GymKidExercise }) {
  const Icon = routineIcon(exercise.icon);
  const openScore = useContext(GymScoreContext);
  return (
    <li className="relative flex min-w-0 items-center gap-[0.4em] border-b border-border/50 py-[0.28em] last:border-b-0">
      <span className="flex h-[1.5em] w-[1.5em] shrink-0 items-center justify-center rounded-[0.4em] bg-primary/12 text-primary [&>svg]:h-[1.05em] [&>svg]:w-[1.05em]" aria-hidden="true"><Icon /></span>
      {/* flow-root: the chip floats to the right edge of the words' last line, or just under it when it can't fit there. */}
      <p className="flow-root min-w-0 flex-1 [overflow-wrap:var(--gym-break,break-word)] font-semibold leading-snug [text-wrap-mode:var(--gym-wrap)]" data-fit-word>
        <span>{exercise.text}</span>
        {exercise.score && (
          <>{" "}<ScoreChip score={exercise.score} disabled={!openScore} label={`${workout.kidName}'s ${exercise.text}`}
            onOpen={() => openScore?.(workout, exercise)} /></>
        )}
      </p>
    </li>
  );
}

/** The best to beat (a trophy and the number), or "+ Score" before the first. Never under 11 px: kids read it. */
function ScoreChip({ score, disabled, label, onOpen }: { score: NonNullable<GymKidExercise["score"]>; disabled: boolean; label: string; onOpen: () => void }) {
  const first = score.best === null;
  const words = scoreChipText(score);
  return (
    <button type="button" onClick={onOpen} disabled={disabled}
      aria-label={first ? `Add a score for ${label}` : `${label}: best ${words}. Tap to add a score`}
      data-testid="gym-score-chip"
      className={`float-right ml-1 inline-flex h-[1.4em] items-center gap-[0.25em] whitespace-nowrap rounded-full px-[0.5em] text-[max(11px,0.92em)] font-bold leading-none
        before:absolute before:inset-x-0 before:-bottom-px before:top-0 before:content-[''] disabled:cursor-default
        ${first ? "bg-primary/12 text-primary" : "bg-amber-200 text-amber-950 dark:bg-amber-500/30 dark:text-amber-100"}`}>
      {first ? <Plus className="h-[1em] w-[1em] shrink-0" strokeWidth={3} aria-hidden="true" /> : <Trophy className="h-[1em] w-[1em] shrink-0" strokeWidth={2.5} aria-hidden="true" />}
      <span className="tabular-nums">{words}</span>
    </button>
  );
}

/** A card with no exercises (every step was for snowy days, say): one line, so the card still has a body. */
export function KidNoExercises() {
  return <li className="py-1 text-foreground/75">No exercises today. Just do the sets!</li>;
}

/** Tapping a set (or the game after them): asks the server, and says it when that finished the workout. One at a time. */
function useKidSetTap(workout: GymKidWorkout, onSet: OnKidSet) {
  const [busy, setBusy] = useState<number | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => {
    if (!problem) return;
    const timer = window.setTimeout(() => setProblem(null), 6_000);
    return () => window.clearTimeout(timer);
  }, [problem]);
  const tap = async (set: number, button: HTMLElement | null) => {
    if (busy !== null) return;
    const wanted = setTap(workout, set);
    if (!wanted) return;
    setProblem(null);
    setBusy(set);
    const rect = button?.getBoundingClientRect() ?? null;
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
  return { tap, busy, problem };
}

/** The line over the game at the end, in place of the sets' exercises. */
export function KidGameLine() {
  return <p className="shrink-0 pt-1 text-sm font-semibold leading-snug text-foreground/85">Last one! Play it once, then tap the trophy.</p>;
}

/**
 * A kid's sets, a finger's size each, wrapping onto another row in a narrow card. A workout that ends in a game has a
 * trophy after its sets. One size in every state.
 */
function KidSets({ workout, onSet }: { workout: GymKidWorkout; onSet: OnKidSet }) {
  const looks = setLooks(workout);
  const { tap, busy, problem } = useKidSetTap(workout, onSet);
  const buttons = useRef<Record<number, HTMLButtonElement | null>>({});
  const press = (set: number) => { void tap(set, buttons.current[set] ?? null); };
  const game = endGameSet(workout);
  // On a line too narrow for them all at full size, they reach a little into the card's own edges (marginInline).
  const across = looks.length + (hasEndGame(workout) ? 1 : 0);
  const gameLook: SetLook = workout.finished ? "done" : atEndGame(workout) ? "next" : "later";

  return (
    <div className="relative min-w-0 max-w-full pb-2 pt-1">
      <div className={`flex items-center ${across > 4 ? "flex-wrap" : ""}`} role="group" aria-label={`${workout.kidName}'s sets`}
        style={{ gap: SET_GAP_PX, marginInline: `clamp(-6px, calc((100% - ${across * (KIOSK_TAP + SET_GAP_PX) - SET_GAP_PX}px) * 999), 0px)` }}>
        {looks.map((look, index) => (
          <SetButton key={index} set={index + 1} look={look} saving={busy === index + 1}
            buttonRef={element => { buttons.current[index + 1] = element; }} onTap={() => press(index + 1)} workout={workout} />
        ))}
        {hasEndGame(workout) && (
          <button ref={element => { buttons.current[game] = element; }} type="button" onClick={() => press(game)}
            disabled={gameLook !== "next" || busy === game} style={SET_BUTTON} data-testid="gym-game-done"
            aria-label={gameLook === "done" ? "Last game done" : gameLook === "next" ? "Last game: tap when it's done" : "Last game, after the sets"}
            className={`${SET_TAP} flex min-w-8 items-center justify-center rounded-2xl transition-colors ${LOOKS[gameLook]}`}>
            {busy === game ? <Loader2 className="h-6 w-6 animate-spin" aria-hidden="true" /> : <Trophy className="h-6 w-6" strokeWidth={2.5} aria-hidden="true" />}
          </button>
        )}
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

function SetButton({ set, look, saving, buttonRef, onTap, workout }: {
  set: number; look: SetLook; saving: boolean; workout: GymKidWorkout;
  buttonRef: (element: HTMLButtonElement | null) => void; onTap: () => void;
}) {
  const done = look === "done" || look === "undo";
  const label = workout.finished ? `Set ${set} done` : look === "undo" ? `Set ${set} done. Tap to take it back` : look === "next" ? `Set ${set}: tap when it's done` : `Set ${set}, after set ${set - 1}`;
  return (
    <button ref={buttonRef} type="button" onClick={onTap}
      disabled={look === "done" || look === "later" || saving} aria-label={label}
      className={`${SET_TAP} flex min-w-8 flex-col items-center justify-center rounded-2xl leading-none transition-colors ${LOOKS[look]}`}
      style={SET_BUTTON} data-set-look={look}>
      <span className="text-[11px] font-semibold uppercase leading-none tracking-wide">Set</span>
      {saving
        ? <Loader2 className="mt-0.5 h-5 w-5 animate-spin" aria-hidden="true" />
        : done ? <Check className="mt-0.5 h-5 w-5" strokeWidth={3} aria-hidden="true" /> : <span className="mt-1 text-lg font-bold leading-none tabular-nums">{set}</span>}
    </button>
  );
}
