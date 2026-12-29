// The kids beside the parents' workout on the gym screen (under it on an
// upright one): a row each with their name, their sets and one button for the
// next one, so nobody has to switch for a kid (owner, 2026-12-24 and
// 2026-12-29). What there is to do now is written small under the name when the
// row has room; a tap on the name opens that kid's whole card, with their
// scores, the game at the end, and a set to take back.

import { useRef } from "react";
import { Check, Loader2, Trophy } from "lucide-react";
import { atEndGame, exercisesNow, hasEndGame, setLooks, setsDoneOf, type GymKidWorkout } from "@/lib/gymKids";
import { starsChipName } from "@/lib/kioskCelebrate";
import { FitText } from "./KioskFitText";
import { useKidSetTap, type OnKidSet } from "./KioskGymKidParts";
import { KioskAvatar } from "./KioskAvatar";
import { GLASS } from "./kioskLayout";
import { StarBadge } from "./StarBadge";
import { useFitType } from "./useFitType";

/** The next set's button is in the same place: a double tap is held off it this long. */
const NEXT_SETTLE_MS = 700;

export function KioskGymKidRail({ kids, onKidSet, onOpen }: { kids: GymKidWorkout[]; onKidSet: OnKidSet; onOpen: (workoutId: string) => void }) {
  return (
    <ul className="flex h-full min-h-0 min-w-0 flex-col gap-2" aria-label="Kids' workouts" data-testid="gym-kid-rail">
      {kids.map(workout => <KidRow key={workout.id} workout={workout} onKidSet={onKidSet} onOpen={() => onOpen(workout.id)} />)}
    </ul>
  );
}

function KidRow({ workout, onKidSet, onOpen }: { workout: GymKidWorkout; onKidSet: OnKidSet; onOpen: () => void }) {
  const { tap, busy, problem } = useKidSetTap(workout, onKidSet);
  const tapped = useRef(0);
  const looks = setLooks(workout);
  const done = setsDoneOf(workout);
  const game = atEndGame(workout);
  const now = exercisesNow(workout);
  const words = now.map(exercise => exercise.text).join(" · ");
  const [ref, fits] = useFitType<HTMLParagraphElement>(words, 22, 12);
  const next = (button: HTMLElement) => {
    if (Date.now() - tapped.current < NEXT_SETTLE_MS) return;
    tapped.current = Date.now();
    void tap(done + 1, button);
  };
  const button = "flex h-[3.25rem] w-[4.25rem] shrink-0 flex-col items-center justify-center rounded-2xl leading-none";
  return (
    <li className={`relative flex min-h-0 flex-1 flex-col overflow-hidden rounded-2xl p-1.5 ${GLASS} ${workout.finished ? "ring-2 ring-inset ring-emerald-500/50" : ""}`} data-testid="gym-kid-row">
      <div className="flex shrink-0 items-center gap-1.5">
        <button type="button" onClick={onOpen} aria-label={`${workout.kidName}'s workout: ${workout.finished ? "done" : `${done} of ${looks.length} sets done`}. Open it`}
          className="flex min-h-[3.25rem] min-w-0 flex-1 items-center gap-2 rounded-xl text-left active:bg-muted/50">
          <KioskAvatar memberId={null} name={workout.kidName} initials={null} color={workout.kidColor} className="h-9 w-9 shrink-0 text-base font-bold" />
          <span className="min-w-0 flex-1">
            <span className="block text-lg font-semibold leading-tight"><FitText min={0.65}>{workout.kidName}</FitText></span>
            <span className="mt-0.5 flex items-center gap-1" aria-hidden="true">
              {looks.map((look, index) => <span key={index} className={`h-2.5 w-2.5 rounded-full ${look === "done" || look === "undo" ? "bg-emerald-600" : "border-2 border-foreground/40"}`} />)}
              {hasEndGame(workout) && <Trophy className={`h-3 w-3 ${workout.finished ? "text-emerald-600" : "text-foreground/45"}`} strokeWidth={2.5} />}
            </span>
          </span>
        </button>
        {workout.points > 0 && <span className="flex shrink-0" data-kid-stars-name={starsChipName(workout.kidName)}><StarBadge stars={workout.points} size="fit" /></span>}
        {workout.finished ? (
          <span role="img" aria-label="Done" className={`${button} bg-emerald-600/15 text-emerald-800 dark:text-emerald-300`}><Check className="h-7 w-7" strokeWidth={3} /></span>
        ) : game ? (
          <button type="button" onClick={onOpen} aria-label={`${workout.kidName}'s last game`} className={`${button} gap-1 bg-amber-300 text-amber-950 active:bg-amber-400`}>
            <Trophy className="h-5 w-5" strokeWidth={2.5} aria-hidden /><span className="text-sm font-bold">Game</span>
          </button>
        ) : (
          <button type="button" onClick={event => next(event.currentTarget)} disabled={busy !== null} aria-label={`${workout.kidName}: tap when set ${done + 1} is done`}
            className={`${button} gap-0.5 border-2 border-emerald-500 bg-background/70 text-emerald-800 active:bg-emerald-500/25 dark:text-emerald-200`}>
            <span className="text-xs font-semibold uppercase">Set</span>
            {busy !== null ? <Loader2 className="h-5 w-5 animate-spin" aria-hidden /> : <span className="text-xl font-bold tabular-nums">{done + 1}</span>}
          </button>
        )}
      </div>
      <div className="relative min-h-0 flex-1" onClick={onOpen}>
        <p ref={ref} data-fit-word aria-hidden={!fits || undefined} className={`h-full overflow-hidden px-1 leading-snug text-foreground/85 ${fits ? "" : "invisible"}`}>{words}</p>
        {!fits && <p className="absolute inset-0 px-1 text-base leading-tight text-foreground/85">{now.length} exercises. Tap to read them.</p>}
      </div>
      {problem && <p role="alert" className="absolute inset-x-1 bottom-1 z-10 rounded-xl bg-destructive px-2 py-1 text-center text-sm font-semibold leading-tight text-destructive-foreground">{problem}</p>}
    </li>
  );
}

