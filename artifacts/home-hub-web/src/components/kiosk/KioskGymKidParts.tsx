import { createContext, useContext, useEffect, useRef, useState } from "react";
import { Check, Loader2, Plus, Star, Trophy } from "lucide-react";
import {
  announceKidFinished, atEndGame, endGameSet, hasEndGame, scoreChipText, repeatsTap, setLooks, setTap, amountParts, shortKidText, type GymKidExercise, type GymKidWorkout, type SetAnswer, type SetLook, type SetPress,
} from "@/lib/gymKids";
import { starsChipName } from "@/lib/kioskCelebrate";
import { FitText } from "./KioskFitText";
import { BackToAll, GYM_ROW, OpenBig } from "./KioskGymBig";
import { routineIcon } from "./routineIcons";

// The parts of a kid's workout card on the gym screen (KioskGymCards.tsx): the header (the kid's first name, then
// under it a button a set, the last with the stars it pays), and the exercises once each with their pictures. One tap does the next set, a second tap on the last one done takes it back, later ones wait. The last set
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

/** A kid's card header, as tall as the parents': their name (it fills the screen with their card), then their sets. As tall in every state, so nothing moves under a finger when a set is done. */
export function KidCardHeader({ workout, label, onSet, onOpen, big }: { workout: GymKidWorkout; label: string; onSet: OnKidSet; onOpen?: (card: string) => void; big: boolean }) {
  const name = <h2 className={`min-w-0 font-semibold leading-tight ${big ? "text-[clamp(1.75rem,5.5vh,3rem)]" : "text-2xl"}`}><FitText min={0.6} wordMin={0.45}>{label}</FitText></h2>;
  return (
    <header className={`flex shrink-0 flex-wrap items-center border-b border-border/60 ${big ? "gap-x-3 py-1.5" : "gap-x-1 pb-1 pt-1"}`}>
      {/* Their colour, along the card's top edge: a letter in a circle would cost their name its size. */}
      <span className="absolute inset-x-0 top-0 h-1" style={{ background: workout.kidColor ?? "transparent" }} aria-hidden="true" />
      {big && onOpen ? <><BackToAll onBack={() => onOpen(workout.id)} /><div className="min-w-0 flex-1 basis-32">{name}</div></>
        : <OpenBig label={label} onOpen={onOpen && (() => onOpen(workout.id))} className="basis-full">{name}</OpenBig>}
      <KidSets workout={workout} onSet={onSet} big={big} />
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
    <li className={`relative flex min-w-0 items-center py-[var(--gym-pad)] ${GYM_ROW} ${exercise.score ? "min-h-[var(--gym-row)]" : ""}`}>
      {/* flow-root: the chip floats to the right edge of the words' last line, or just under it when it can't fit there. */}
      <p className="flow-root min-w-0 flex-1 [overflow-wrap:var(--gym-break,break-word)] font-semibold leading-[1.15]" data-fit-word>
        {/* The picture ends the first line: the words keep one straight left edge, and the lines after it their whole width. */}
        <span className="float-right ml-[0.2em] pt-[0.1em] text-foreground/60 [&>svg]:h-[0.95em] [&>svg]:w-[0.95em]" aria-hidden="true"><Icon /></span>
        <span>{amountParts(shortKidText(exercise.text)).map((part, i) => (i % 2 ? <span key={i} className="font-bold text-primary">{part}</span> : part))}</span>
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
  const pressed = useRef<SetPress | null>(null);
  const tap = async (press: SetPress, button: HTMLElement | null) => {
    const { set } = press;
    // Repeats count from the latest tap, so tapping on and on never takes back what the first one did.
    if (busy !== null || repeatsTap(pressed.current, press)) {
      if (pressed.current) pressed.current = { ...pressed.current, at: press.at };
      return;
    }
    const wanted = setTap(workout, set);
    if (!wanted) return;
    setProblem(null);
    pressed.current = press;
    setBusy(set);
    const rect = button?.getBoundingClientRect() ?? null;
    let answer: SetAnswer;
    try {
      answer = await onSet(workout, set, wanted.done);
    } catch {
      answer = { ok: false, problem: "Couldn't reach HomeHub. Try again.", reload: false };
    }
    // A slow answer: a tap on its way as the button changes still means the old one.
    if (answer.ok) pressed.current = { ...press, at: performance.now() };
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
export function KidGameLine({ big }: { big: boolean }) {
  return <p className={`shrink-0 font-semibold leading-snug text-foreground/85 ${big ? "py-1.5 text-2xl" : "pt-1 text-lg"}`}>Last one! Play it once, then tap the trophy.</p>;
}

/** Set buttons, px: drawn this narrow at least, with what a finger needs around them (TAP_REACH). */
const SET_MIN = 40;
const SET_HEIGHT = 44;
const SET_GAP = 3;
/**
 * Only two sets ever take a tap: the next, and the last one done (to take it back). Each reaches over its neighbour that
 * takes none, away from the other, so both are a finger wide however narrow they're drawn. Never up: the name above them opens the card.
 */
const TAP_REACH: Partial<Record<SetLook, string>> = {
  next: "z-10 before:absolute before:-bottom-0.5 before:-right-[18px] before:top-0 before:left-0 before:content-['']",
  undo: "z-10 before:absolute before:-bottom-0.5 before:-left-[18px] before:top-0 before:right-0 before:content-['']",
};

/** A kid's sets on one line. A workout that ends in a game has a trophy after its sets. One size in every state. */
function KidSets({ workout, onSet, big }: { workout: GymKidWorkout; onSet: OnKidSet; big: boolean }) {
  const { tap, busy, problem } = useKidSetTap(workout, onSet);
  const buttons = useRef<Record<number, HTMLButtonElement | null>>({});
  const game = hasEndGame(workout) ? endGameSet(workout) : null;
  const looks: SetLook[] = setLooks(workout);
  if (game) looks.push(workout.finished ? "done" : atEndGame(workout) ? "next" : "later");
  const height = big ? 64 : SET_HEIGHT;
  const least = big ? 64 : SET_MIN;
  return (
    <div className="relative" style={{ flex: `3 1 ${looks.length * (least + SET_GAP) + 7}px`, maxWidth: looks.length * (height + 12) }}>
      <div className="flex" role="group" aria-label={`${workout.kidName}'s sets`} style={{ gap: big ? 8 : SET_GAP }}>
        {looks.map((look, index) => {
          const set = index + 1;
          const last = set === looks.length;
          const done = look === "done" || look === "undo";
          const label = set === game
            ? done ? "Last game done" : look === "next" ? "Last game: tap when it's done" : "Last game, after the sets"
            : done ? `Set ${set} done${look === "undo" ? ". Tap to take it back" : ""}` : look === "next" ? `Set ${set}: tap when it's done` : `Set ${set}, after set ${index}`;
          const icon = big ? "h-8 w-8" : "h-5 w-5";
          return (
            <button key={set} ref={element => { buttons.current[set] = element; }} type="button" onClick={event => { void tap({ set, x: event.clientX, y: event.clientY, at: event.timeStamp }, buttons.current[set] ?? null); }}
              // Not disabled while it saves: a tap then has to be heard to be held off.
              disabled={(look === "done" || look === "later") && busy !== set} aria-busy={busy === set} aria-label={label} data-set-look={look} data-testid={set === game ? "gym-game-done" : undefined}
              style={{ height, flex: last ? 1.35 : 1 }}
              className={`relative flex min-w-0 flex-col items-center justify-center rounded-xl leading-none transition-colors ${TAP_REACH[look] ?? ""} ${LOOKS[look]}`}>
              {busy === set ? <Loader2 className={`${icon} animate-spin`} aria-hidden="true" />
                : set === game ? <Trophy className={icon} strokeWidth={2.5} aria-hidden="true" />
                : done ? <Check className={icon} strokeWidth={3} aria-hidden="true" />
                : <span className={`${big ? "text-3xl" : "text-xl"} font-bold leading-none tabular-nums`}>{set}</span>}
              {/* What finishing pays. Also where the stars fly when the congratulations can't show (KioskStarBurst finds it by first name). */}
              {last && workout.points > 0 && (
                <span className={`mt-0.5 flex items-center gap-px font-bold leading-none tabular-nums ${big ? "text-base" : "text-xs"}`} data-kid-stars-name={starsChipName(workout.kidName)} aria-label={`${workout.points} ${workout.points === 1 ? "star" : "stars"}`}>
                  <Star className={`${big ? "h-4 w-4" : "h-3 w-3"} fill-amber-400 text-amber-500`} aria-hidden="true" />{workout.points}
                </span>
              )}
            </button>
          );
        })}
      </div>
      {/* Over the list's first lines for a moment, never wider than the card: the card keeps its height. */}
      {problem && (
        <p role="alert" className="absolute inset-x-0 top-full z-20 rounded-xl bg-destructive px-2 py-1 text-center text-sm font-semibold leading-tight text-destructive-foreground shadow-lg">
          {problem}
        </p>
      )}
    </div>
  );
}

const LOOKS: Record<SetLook, string> = {
  done: "bg-emerald-600 text-white",
  undo: "bg-emerald-600 text-white ring-2 ring-inset ring-emerald-300 active:bg-emerald-700 dark:ring-emerald-400",
  next: "border-[3px] border-emerald-600 bg-background dark:border-emerald-500 text-emerald-800 shadow-sm active:bg-emerald-500/15 dark:text-emerald-200",
  later: "border-2 border-dashed border-muted-foreground/40 bg-background/30 text-foreground/75",
};
