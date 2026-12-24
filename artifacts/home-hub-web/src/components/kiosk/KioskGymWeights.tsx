// Weights on the parents' shared card: a small chip at the end of each exercise's line ("A 50 · E 25", each
// initial in that person's colour; a last weight, not today's, is quieter), "+ lb" before anyone has one. Nothing
// for an exercise with no weight (the server leaves `weights` out). Tapping opens the weight pad
// (KioskGymWeightPad) through GymWeightContext; the measuring copies draw the chip but take no tap.

import { createContext, useContext } from "react";
import { weightInitials, weightText, type GymExercise, type GymWorkout } from "@/lib/gymScreen";
import { personStyle } from "@/lib/personColors";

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
      className={`relative inline-flex items-center gap-[0.3em] whitespace-nowrap rounded-full align-middle text-[0.78em] font-semibold leading-none tabular-nums
        before:absolute before:-inset-x-1.5 before:-inset-y-3.5 before:content-[''] disabled:cursor-default
        ${shown.length ? "bg-muted/70 px-[0.3em] py-[0.15em]" : "border border-dashed border-primary/60 px-[0.4em] py-[0.12em] text-primary"}`}>
      {shown.length === 0 && "+ lb"}
      {shown.map(({ person, weight }, i) => (
        <span key={person.id} className={`inline-flex items-center gap-[0.2em] ${weight.today === null ? "opacity-60" : ""}`}>
          {i > 0 && <span className="text-muted-foreground" aria-hidden="true">·</span>}
          <span className="inline-flex h-[1.25em] min-w-[1.25em] items-center justify-center rounded-full px-[0.2em] text-[0.8em]" style={personStyle(person.color)} aria-hidden="true">
            {marks.get(person.id)}
          </span>
          <span aria-hidden="true">{weightText((weight.today ?? weight.last)!)}</span>
        </span>
      ))}
    </button>
  );
}
