import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { Check, Loader2, Plus, Trophy } from "lucide-react";
import {
  announceKidFinished, atEndGame, endGameSet, hasEndGame, scoreChipText, setLooks, setTap, type GymKidExercise, type GymKidWorkout, type SetAnswer, type SetLook,
} from "@/lib/gymKids";
import { starsChipName } from "@/lib/kioskCelebrate";
import { KioskAvatar } from "./KioskAvatar";
import { KIOSK_TAP } from "./kioskSizes";
import { routineIcon } from "./routineIcons";
import { StarBadge, starBadgeFitPx } from "./StarBadge";

// A kid's workout card on the gym screen's Workout tab, beside the parents' (components/kiosk/KioskGymWorkouts.tsx
// lays them out and measures them): the header (the kid's letter and first name, the workout's name, then a row of
// Set 1, Set 2, Set 3 ending in what it's worth), and the exercises once each with their pictures. One tap does the
// next set, a second tap on the last one done takes it back, later ones wait. The last set pays the stars at once
// (the server's answer says so) and that's the one moment the rest hangs on (lib/gymKids.ts announceKidFinished):
// the stars, "Great job!", anything later. Words wrap between words and are never cut off; the type comes from the
// card's step (GYM_ROW_TYPE), shared with the parents' cards.

/** A step of the gym cards' type (GYM_ROW_TYPE in kioskTextFit.ts). */
export interface GymType { title: string; name: string; detail: string }

/**
 * Opens the number pad for a kid's exercise that keeps score (components/kiosk/KioskGymScreen.tsx provides it).
 * Null (the measuring copies, or a screen without scores): the chips are drawn but take no tap.
 */
export const GymScoreContext = createContext<((workout: GymKidWorkout, exercise: GymKidExercise) => void) | null>(null);

/** What tapping a set asks for; resolves to the server's answer. */
export type OnKidSet = (workout: GymKidWorkout, set: number, done: boolean) => Promise<SetAnswer>;

/** The space around an exercise's row, and its picture's size, as the type steps down (0 largest). */
const ROW_SPACE = ["gap-2 py-1.5", "gap-2 py-1.5", "gap-2 py-1", "gap-2 py-1", "gap-2 py-1", "gap-1.5 py-1", "gap-1.5 py-0.5", "gap-1.5 py-0.5", "gap-1.5 py-0.5"] as const;
const PICTURE = [
  "h-9 w-9 rounded-xl [&>svg]:h-6 [&>svg]:w-6", "h-9 w-9 rounded-xl [&>svg]:h-6 [&>svg]:w-6", "h-9 w-9 rounded-xl [&>svg]:h-5 [&>svg]:w-5",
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
/** The row of `sets` set buttons, px. */
const setsWidth = (sets: number) => sets * SET_BUTTON.width + Math.max(0, sets - 1) * SET_GAP_PX;
/** Whether `badge` px fits after the last set, whose row holds only what wrapped onto it (Set 3 alone, say). */
const fitsAfterSets = (sets: number, width: number, badge: number) => {
  const across = Math.max(1, Math.floor((width + SET_GAP_PX) / (SET_BUTTON.width + SET_GAP_PX)));
  return setsWidth(sets % across || Math.min(sets, across)) + SET_GAP_PX + badge <= width;
};

/**
 * A kid's card header: their letter in their colour and first name, the workout's name (whole, wrapping between
 * words), then their sets and what finishing is worth. As tall in every state, so nothing moves under a finger when a
 * set is done; measured with the parents' headers (`still`: a measuring copy, no taps).
 */
export function KidCardHeader({ workout, type, shape = "after", width = null, minHeight, onSet, still = false }: {
  workout: GymKidWorkout; type: GymType;
  /**
   * Where what it's worth goes when it doesn't fit after the sets, so it never takes a row of its own (2026-12-24):
   * "beside" the name, on the letter's line; "after" the workout's name, ending its last line. The card wears whichever
   * is shorter at its width, of those whose words fit (KioskGymWorkouts.tsx measures both).
   */
  shape?: "beside" | "after";
  /** The header's width, px, when known: what it's worth goes after the sets when they leave room for it. */
  width?: number | null;
  /** The tallest header among the cards, so their lists start level. */
  minHeight?: number;
  onSet: OnKidSet;
  still?: boolean;
}) {
  const place = workout.points > 0 && width !== null && fitsAfterSets(workout.sets + (hasEndGame(workout) ? 1 : 0), width, starBadgeFitPx(workout.points)) ? "sets" : shape;
  const beside = place === "beside";
  // Where the stars fly when the congratulations can't show (KioskStarBurst finds it by first name).
  const stars = workout.points > 0 ? (
    <span className={`${place === "after" ? "inline-flex translate-y-[-1px] align-middle" : "flex shrink-0"} items-center`} data-kid-stars-name={still ? undefined : starsChipName(workout.kidName)}>
      <StarBadge stars={workout.points} size="fit" />
    </span>
  ) : null;
  return (
    <header className="flex shrink-0 flex-col gap-1 border-b border-border/60 pt-1.5" style={minHeight ? { minHeight } : undefined}>
      {beside ? (
        // The letter, the name (wrapping between words) and what it's worth, on one line.
        <div className="flex items-center gap-1.5">
          <KioskAvatar memberId={null} name={workout.kidName} initials={null} color={workout.kidColor} className="h-10 w-10 shrink-0 text-base font-bold" />
          <h2 className={`min-w-0 flex-1 break-words font-semibold ${type.title}`}>{workout.kidName}</h2>
          {stars}
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <KioskAvatar memberId={null} name={workout.kidName} initials={null} color={workout.kidColor} className="h-10 w-10 text-base font-bold" />
          {/* First names only. One too long for beside the letter goes under it (never broken in two there); wider
              than the whole card, it wraps, never "…". */}
          <h2 className={`min-w-0 flex-[1_1_auto] break-words font-semibold ${type.title}`}>{workout.kidName}</h2>
        </div>
      )}
      <p className={`break-words font-medium text-foreground/75 ${type.detail}`}>
        {workout.name}
        {place === "after" && stars && <>{" "}{stars}</>}
      </p>
      <KidSets workout={workout} onSet={onSet} still={still} trailing={place === "sets" ? stars : undefined} />
    </header>
  );
}

/**
 * One exercise: its picture and its words, the whole of them. One that keeps score ends in its chip, at the row's
 * right edge, and the whole row takes the tap (a finger's target however small the type; neighbours never overlap).
 * `minHeight`: the card's spare height shared out to these rows (scoreRowMinPx), px.
 */
export function KidExerciseRow({ workout, exercise, type, step, minHeight, still = false }: {
  workout: GymKidWorkout; exercise: GymKidExercise; type: GymType; step: number; minHeight?: number; still?: boolean;
}) {
  const Icon = routineIcon(exercise.icon);
  const openScore = useContext(GymScoreContext);
  return (
    <li className={`relative flex border-b border-border/50 last:border-b-0 ${minHeight ? "items-center" : "items-start"} ${at(ROW_SPACE, step)}`}
      style={minHeight ? { minHeight } : undefined} aria-hidden={still || undefined}>
      <span className={`flex shrink-0 items-center justify-center bg-primary/12 text-primary ${at(PICTURE, step)}`} aria-hidden="true"><Icon /></span>
      {/* flow-root: the chip floats to the right edge of the words' last line, or just under it when it can't fit there. */}
      <p className={`flow-root min-w-0 flex-1 self-center break-words font-semibold ${type.name}`}>
        <span data-fit-text>{exercise.text}</span>
        {exercise.score && (
          <>{" "}<ScoreChip score={exercise.score} still={still || !openScore} label={`${workout.kidName}'s ${exercise.text}`}
            onOpen={() => openScore?.(workout, exercise)} /></>
        )}
      </p>
    </li>
  );
}

/** The best to beat (a trophy and the number), or "+ Score" before the first. Never under 11 px: kids read it. */
function ScoreChip({ score, still, label, onOpen }: { score: NonNullable<GymKidExercise["score"]>; still: boolean; label: string; onOpen: () => void }) {
  const first = score.best === null;
  const words = scoreChipText(score);
  return (
    <button type="button" onClick={onOpen} tabIndex={still ? -1 : undefined} disabled={still}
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
export function KidNoExercises({ type, still = false }: { type: GymType; still?: boolean }) {
  return <li className={`py-1 text-foreground/75 ${type.detail}`} aria-hidden={still || undefined}>No exercises today. Just do the sets!</li>;
}

/** Tapping a set (or the game after them): asks the server, and says it when that finished the workout. One at a time. */
export function useKidSetTap(workout: GymKidWorkout, onSet: OnKidSet) {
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
export function KidGameLine({ type, still = false }: { type: GymType; still?: boolean }) {
  return <li className={`py-1 font-semibold text-foreground/85 ${type.detail}`} aria-hidden={still || undefined}>Last one! Play it once, then tap the trophy.</li>;
}

/**
 * A kid's sets, under their name: Set 1, Set 2, Set 3, a finger's size each, then `trailing` (what it's worth),
 * wrapping onto another row when the card is narrow. A workout that ends in a game has a trophy
 * after its sets. One size in every state. `still`: a measuring copy (no taps).
 */
export function KidSets({ workout, onSet, still = false, trailing }: { workout: GymKidWorkout; onSet: OnKidSet; still?: boolean; trailing?: ReactNode }) {
  const looks = setLooks(workout);
  const { tap, busy, problem } = useKidSetTap(workout, onSet);
  const buttons = useRef<Record<number, HTMLButtonElement | null>>({});
  const press = (set: number) => { if (!still) void tap(set, buttons.current[set] ?? null); };
  const game = endGameSet(workout);
  const gameLook: SetLook = workout.finished ? "done" : atEndGame(workout) ? "next" : "later";

  return (
    <div className="relative shrink-0 pb-2 pt-1" aria-hidden={still || undefined}>
      <div className="flex flex-wrap items-center" style={{ gap: SET_GAP_PX }} role={still ? undefined : "group"} aria-label={still ? undefined : `${workout.kidName}'s sets`}>
        {looks.map((look, index) => (
          <SetButton key={index} set={index + 1} look={look} saving={busy === index + 1} still={still}
            buttonRef={element => { buttons.current[index + 1] = element; }} onTap={() => press(index + 1)} workout={workout} />
        ))}
        {hasEndGame(workout) && (
          <button ref={element => { buttons.current[game] = element; }} type="button" onClick={() => press(game)} tabIndex={still ? -1 : undefined}
            disabled={!still && (gameLook !== "next" || busy === game)} style={SET_BUTTON} data-testid="gym-game-done"
            aria-label={gameLook === "done" ? "Last game done" : gameLook === "next" ? "Last game: tap when it's done" : "Last game, after the sets"}
            className={`flex shrink-0 items-center justify-center rounded-2xl transition-colors ${LOOKS[gameLook]}`}>
            {busy === game ? <Loader2 className="h-6 w-6 animate-spin" aria-hidden="true" /> : <Trophy className="h-6 w-6" strokeWidth={2.5} aria-hidden="true" />}
          </button>
        )}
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
