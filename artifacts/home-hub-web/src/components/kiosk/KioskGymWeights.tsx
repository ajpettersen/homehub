// Weights on the parents' shared card: at the end of each exercise's words, a pill per person ("A 50", "E 25"),
// filled with their colour once today's is in, only outlined in it (with a clock turning back) while it's last
// time's; "+ lb" before anyone has one. Nothing for an exercise with no weight (the server leaves `weights` out).
// Like the kids' scores, it's never under 11 px, sits at the row's right edge, and the whole row (its `relative`
// li) takes the tap, so neighbours never overlap. Tapping opens the weight pad (KioskGymNumberPad) through
// GymWeightContext; the measuring copies draw the chip but take no tap.

import { createContext, useContext } from "react";
import { History, Plus } from "lucide-react";
import { weightInitials, weightText, type GymExercise, type GymWorkout } from "@/lib/gymScreen";
import { personColor, personStyle } from "@/lib/personColors";

export const GymWeightContext = createContext<((workout: GymWorkout, exercise: GymExercise) => void) | null>(null);

export function WeightChip({ workout, exercise, still }: { workout: GymWorkout; exercise: GymExercise; still: boolean }) {
  const open = useContext(GymWeightContext);
  const weights = exercise.weights;
  if (!weights || weights.length === 0) return null;
  const marks = weightInitials(workout.participants);
  const people = workout.participants.filter(person => weights.some(weight => weight.memberId === person.id));
  const shown = people.map(person => ({ person, weight: weights.find(weight => weight.memberId === person.id)! }))
    .filter(({ weight }) => weight.today !== null || weight.last !== null);
  const off = still || !open;
  const words = shown.map(({ person, weight }) => `${person.name}: ${weightText((weight.today ?? weight.last)!)} pounds${weight.today === null ? ", last time" : ""}`).join(", ");
  return (
    <button type="button" disabled={off} tabIndex={off ? -1 : undefined} onClick={() => open?.(workout, exercise)}
      aria-label={shown.length ? `${exercise.name} weights: ${words}. Tap to change` : `Add weights for ${exercise.name}`}
      data-testid="gym-weight-chip"
      className="float-right ml-1 inline-flex max-w-full flex-wrap items-center justify-end gap-[0.25em] whitespace-nowrap text-[max(11px,0.92em)] font-bold leading-none tabular-nums before:absolute before:inset-x-0 before:-bottom-px before:top-0 before:content-[''] disabled:cursor-default">
      {shown.length === 0 && (
        <span className="inline-flex h-[1.4em] items-center gap-[0.2em] rounded-full bg-primary/12 px-[0.5em] text-primary"><Plus className="h-[1em] w-[1em] shrink-0" strokeWidth={3} aria-hidden="true" />lb</span>
      )}
      {shown.map(({ person, weight }) => (
        // Today's fills the pill with their colour; last time's is only outlined in it.
        <span key={person.id} aria-hidden="true" data-when={weight.today === null ? "last" : "today"}
          className={`inline-flex h-[1.4em] items-center gap-[0.2em] rounded-full border-[1.5px] px-[0.3em] ${weight.today === null ? "bg-card/60 font-semibold text-foreground/80" : ""}`}
          style={weight.today === null ? { borderColor: personColor(person.color) } : { ...personStyle(person.color), borderColor: personColor(person.color) }}>
          <span>{marks.get(person.id)}</span>
          {weight.today === null && <History className="h-[0.9em] w-[0.9em] shrink-0" strokeWidth={2.5} />}
          <span>{weightText((weight.today ?? weight.last)!)}</span>
        </span>
      ))}
    </button>
  );
}
