// Reading one workout from across the room (owner, 2026-12-29): the parents'
// sets and reps, or a kid's name, fills the screen with that one card, and
// Back returns to everyone's (KioskGymWorkouts.tsx).

import type { ReactNode } from "react";
import { ArrowLeft, Maximize2 } from "lucide-react";

/** The part of a card's top line that isn't another button, with the sign that it opens. Nothing to open (one card on the page): only its words. */
export function OpenBig({ label, onOpen, className = "", children }: { label: string; onOpen?: () => void; className?: string; children: ReactNode }) {
  const look = `flex min-h-11 w-full min-w-0 flex-1 items-center gap-1.5 text-left ${className}`;
  if (!onOpen) return <div className={look}><div className="min-w-0 flex-1">{children}</div></div>;
  return (
    <button type="button" onClick={onOpen} aria-label={`${label}: fill the screen`} data-testid="gym-open-big" className={`${look} rounded-xl active:bg-muted/40`}>
      <span className="block min-w-0 flex-1">{children}</span>
      <Maximize2 className="h-4 w-4 shrink-0 text-foreground/60" aria-hidden />
    </button>
  );
}

export function BackToAll({ onBack }: { onBack: () => void }) {
  return (
    <button type="button" onClick={onBack} aria-label="Back to everyone's workouts" data-testid="gym-big-back"
      className="flex h-14 shrink-0 items-center gap-2 rounded-2xl bg-muted px-4 text-xl font-semibold ring-1 ring-inset ring-foreground/20 active:bg-muted/70">
      <ArrowLeft className="h-7 w-7" aria-hidden />Back
    </button>
  );
}

/** An exercise is one block, told from the next at a glance: every other one on a soft band, with more room between two than between a name's own lines. */
export const GYM_ROW = "-mx-1 rounded-lg px-1.5 odd:bg-foreground/[0.07]";
