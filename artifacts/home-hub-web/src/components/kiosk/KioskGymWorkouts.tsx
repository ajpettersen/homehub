// The gym screen's workouts: a tab per kind (components/kiosk/KioskGymScreen.tsx:
// Workout, Run). Everyone's workout is on the tab at once as equal cards in one
// type size, nobody switching for a kid (AJ, 2026-12-24 and 2026-12-29;
// KioskGymCards.tsx). With the parents done, theirs slims to a small card and
// the kids' take the space; while the parents' are locked, one small card
// opens the keypad and the kids' stay open (KioskGymScreen.tsx).

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Check, Dumbbell, Lock } from "lucide-react";
import { GHOST_TAP_MS, swallowGhostTaps } from "@/lib/kioskGhostTap";
import { defaultKind, peopleText, workoutsOfKind, type GymToday, type GymWorkoutKind } from "@/lib/gymScreen";
import { sectioned, unsectioned } from "@/lib/gymChecks";
import { gymPlace, type GymPlace } from "@/lib/gymPlace";
import type { GymSection } from "@/lib/gymSections";
import type { GymKidWorkout } from "@/lib/gymKids";
import { KioskGymCards } from "./KioskGymCards";
import type { OnKidSet } from "./KioskGymKidParts";
import type { OnCheck } from "./KioskGymSections";
import { GLASS } from "./kioskLayout";
import { KIOSK_TEXT } from "./kioskSizes";
import { useBoxSize } from "./useTextFit";

/** A card's quiet words: stronger than the muted colour, which is too faint at the foot of a light card over a dark background. */
const QUIET = "text-foreground/75";
/** A part's check is seen this long before the next part comes: laying that out takes a slow tablet a moment. */
const MOVE_ON_MS = 250;

export function KioskGymWorkouts({ today, kids, kind, startAt = null, onCheck, checkLine = null, onKidSet, onOpenLock }: {
  /** Today's workouts for the screen's people (Settings → Wall screen → Screens), in the server's order; null while locked. */
  today: GymToday | null;
  /** The kids' workouts today, oldest first (open while locked). */
  kids: GymKidWorkout[];
  /** The tab on screen; null: the one the workouts open to. */
  kind: GymWorkoutKind | null;
  /** The part that was picked before a reload. */
  startAt?: GymPlace["picked"];
  /** Checks a part of a parents' workout off, or takes it back. */
  onCheck: OnCheck;
  /** What to say about saving the checks, if anything. */
  checkLine?: string | null;
  /** Marks a kid's set done or not; resolves to the server's answer. */
  onKidSet: OnKidSet;
  /** While the parents' workouts are locked: opens the keypad. */
  onOpenLock?: () => void;
}) {
  const [areaRef, area] = useBoxSize<HTMLDivElement>();
  // What someone picked: a workout (when there are several) and a part of it. Nothing: the next to do.
  const [picked, setPicked] = useState<GymPlace["picked"]>(startAt);
  useEffect(() => {
    gymPlace.picked = picked;
    return () => { gymPlace.picked = null; };
  }, [picked]);
  const shown = kind ?? (today ? defaultKind(today.workouts) : null) ?? "workout";
  const shownKids = shown === "workout" ? kids : [];
  const parents = useMemo(() => (today && today.people.length > 0 ? workoutsOfKind(today.workouts, shown).map(shown === "run" ? unsectioned : sectioned) : []), [today, shown]);
  const moving = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(moving.current), []);
  const onPick = useCallback((workoutId: string | null, section: GymSection | null) => {
    window.clearTimeout(moving.current);
    setPicked(workoutId ? { workoutId, section } : null);
  }, []);
  const onMoveOn = useCallback((workoutId: string, section: GymSection | null, last: boolean) => {
    onPick(workoutId, section);
    moving.current = window.setTimeout(() => {
      // The kids' cards take the space: the check's second tap must not land on one of their sets or scores.
      if (last) swallowGhostTaps(document, GHOST_TAP_MS - MOVE_ON_MS);
      onPick(last ? null : workoutId, null);
    }, MOVE_ON_MS);
  }, [onPick]);
  const upright = area.height > area.width;
  /** One of the parents' small cards, with the kids' whole workouts taking the rest. */
  const beside = (card: ReactNode) => (
    <div ref={areaRef} className={`flex h-full min-h-0 min-w-0 gap-2 ${upright ? "flex-col" : ""}`}>
      {card}
      {shownKids.length > 0 && <KioskGymCards parents={null} kids={shownKids} onKidSet={onKidSet} />}
    </div>
  );

  if (!today) {
    // Locked: the parents' workout as one card that opens the keypad, then the kids'.
    return beside(
      <SideCard onOpen={onOpenLock} label="Parents' workouts are locked. Tap to type the PIN" testId="gym-locked-card" upright={upright}
        icon={<Lock className="h-7 w-7" aria-hidden />} title="Parents' workouts" text="Locked. Tap to unlock." />,
    );
  }
  if (parents.length === 0 && shownKids.length === 0) {
    return today.people.length === 0
      ? <Notice title="Whose workouts?" text="Pick whose workouts this screen shows in HomeHub: Settings → Wall screen → Screens." />
      : <Notice title="Rest day" text={`Nothing is planned today for ${peopleText(today.people)}.`} />;
  }
  if (parents.length > 0 && parents.every(workout => workout.done) && shownKids.length > 0 && !picked) {
    const last = parents[parents.length - 1];
    return beside(
      <SideCard onOpen={() => setPicked({ workoutId: last.id, section: null })} label="Parents' workout is done. Tap to see it" testId="gym-parents-done" upright={upright}
        icon={<Check className="h-8 w-8" strokeWidth={3} aria-hidden />} done title="Workout done" text="Tap to see it." />,
    );
  }
  const current = parents.find(workout => workout.id === picked?.workoutId) ?? parents.find(workout => !workout.done) ?? parents[parents.length - 1];
  return (
    <div ref={areaRef} className="flex h-full min-h-0 min-w-0">
      <KioskGymCards kids={shownKids} onKidSet={onKidSet}
        parents={current ? { workout: current, others: parents, picked: picked?.workoutId === current.id ? picked.section : null, line: checkLine, onPick, onMoveOn, onCheck } : null} />
    </div>
  );
}

/** The parents' workouts as one narrow card beside the kids': locked (it says nothing about them), or done. */
function SideCard({ onOpen, label, testId, icon, title, text, upright, done = false }: {
  onOpen?: () => void; label: string; testId: string; icon: ReactNode; title: string; text: string; done?: boolean;
  /** On an upright screen: across the top instead. */
  upright: boolean;
}) {
  return (
    <button type="button" onClick={onOpen} aria-label={label} data-testid={testId}
      className={`flex shrink-0 items-center justify-center gap-3 rounded-3xl px-3 text-center ${upright ? "h-[4.5rem] w-full" : "h-full w-[7.5rem] flex-col"} active:bg-muted/40 ${GLASS}`}>
      <span className={`flex h-14 w-14 items-center justify-center rounded-2xl ${done ? "bg-emerald-600 text-white" : "bg-primary/12 text-primary"}`}>{icon}</span>
      <span className="break-words text-lg font-semibold leading-tight">{title}</span>
      <span className={`break-words ${QUIET} ${KIOSK_TEXT.meta}`}>{text}</span>
    </button>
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
