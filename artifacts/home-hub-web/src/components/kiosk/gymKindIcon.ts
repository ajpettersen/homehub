// The gym screen's picture for a workout's kind (lib/gymScreen.ts workoutKind): a dumbbell for a workout, a
// running figure for a run. lucide-react has no running figure, so this one is drawn on lucide's own grid
// (24 × 24, round 2 px strokes) to sit beside its icons in the tab bar.

import { createLucideIcon, Dumbbell, type LucideIcon } from "lucide-react";
import type { GymWorkoutKind } from "@/lib/gymScreen";

export const RunningFigure = createLucideIcon("running-figure", [
  ["circle", { cx: "15", cy: "4", r: "2", key: "head" }],
  // Arms: the back hand, its elbow, the shoulder, the front elbow, the front hand.
  ["path", { d: "m6 12 2.5-3.5 4.5-.5 3 3.5 3 .5", key: "arms" }],
  // The body down to the hip, then the front leg: knee up, foot down.
  ["path", { d: "m13 8-2 6 3.5 2.5-1 4.5", key: "body" }],
  // The back leg, pushing off.
  ["path", { d: "M11 14l-2.5 3.5-4 .5", key: "back-leg" }],
]);

export function workoutKindIcon(kind: GymWorkoutKind): LucideIcon {
  return kind === "run" ? RunningFigure : Dumbbell;
}
