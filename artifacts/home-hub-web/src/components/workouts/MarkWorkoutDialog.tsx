import { useEffect, useRef, useState } from "react";
import { format } from "date-fns";
import { useQueryClient } from "@tanstack/react-query";
import {
  getGetWorkoutQueryKey,
  getGetWorkoutPreferencesQueryKey,
  getGetWorkoutSessionsQueryKey,
  getGetWorkoutsQueryKey,
  useGetWorkout,
  useGetWorkoutPreferences,
} from "@workspace/api-client-react";
import { Check, X } from "lucide-react";
import { MarkWorkoutButtons, dayLabel, type WorkoutAnswer } from "@/components/workouts/MarkWorkout";
import { personColor } from "@/lib/personColors";

const DONE_TEXT: Record<WorkoutAnswer, string> = {
  done: "Marked done. Nice work.",
  skipped: "Marked skipped.",
  pushed: "Moved.",
};

/**
 * Where the "Mark your workout" reminder lands (/workouts?mark=<id>): the
 * workout and the same three answers as the notification's buttons.
 */
export function MarkWorkoutDialog({ workoutId, onClose }: { workoutId: string; onClose: () => void }) {
  const queryClient = useQueryClient();
  const workoutQuery = useGetWorkout(workoutId, { query: { queryKey: getGetWorkoutQueryKey(workoutId), retry: false } });
  const { data: prefs } = useGetWorkoutPreferences({ query: { queryKey: getGetWorkoutPreferencesQueryKey() } });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<string | null>(null);
  const closeRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    closeRef.current?.focus();
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const workout = workoutQuery.data;
  const today = prefs?.currentLocalDate ?? format(new Date(), "yyyy-MM-dd");
  const onDay = workout?.scheduledDate ?? workout?.workoutDate ?? null;

  const answer = async (value: WorkoutAnswer, date?: string) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const response = await fetch(`/api/workout-reminders/${encodeURIComponent(workoutId)}/answer`, {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(date ? { answer: value, date } : { answer: value }),
      });
      if (!response.ok) {
        const body = await response.json().catch(() => ({}));
        setError(typeof body?.error === "string" ? body.error : "That didn't save. Try again.");
        return;
      }
      queryClient.invalidateQueries({ queryKey: getGetWorkoutSessionsQueryKey() });
      queryClient.invalidateQueries({ queryKey: getGetWorkoutsQueryKey() });
      queryClient.invalidateQueries({ queryKey: getGetWorkoutQueryKey(workoutId) });
      queryClient.invalidateQueries({ queryKey: ["workout-health"] });
      setResult(value === "pushed" && date ? `Moved to ${dayLabel(date, today).replace(/^(Today|Tomorrow)$/, word => word.toLowerCase())}.` : DONE_TEXT[value]);
    } catch {
      setError("That didn't save. Check the connection and try again.");
    } finally {
      setBusy(false);
    }
  };

  const status = workout?.sessionStatus;
  const already = status === "completed" ? "Already marked done." : status === "skipped" ? "Already marked skipped." : status && status !== "scheduled" ? "This workout isn't on the plan any more." : null;

  return (
    <div className="fixed inset-0 z-[60] flex items-end justify-center bg-black/40 p-3 pb-[calc(6rem+env(safe-area-inset-bottom))] sm:items-center sm:pb-3" role="dialog" aria-modal="true" aria-labelledby="mark-workout-title" onClick={onClose}>
      <section className="max-h-[calc(100dvh-7.5rem-env(safe-area-inset-bottom))] w-full max-w-md overflow-y-auto rounded-3xl border border-border bg-background p-5 shadow-2xl sm:max-h-[calc(100dvh-1.5rem)]" onClick={event => event.stopPropagation()} data-testid="mark-workout-dialog">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <p className="text-[11px] font-bold uppercase tracking-[.13em] text-primary">Mark your workout</p>
            <h2 id="mark-workout-title" className="mt-1 font-serif text-2xl font-bold leading-tight break-words">
              {workout ? workout.title : workoutQuery.isError ? "Workout not found" : "Loading…"}
            </h2>
            {workout && (
              <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-muted-foreground">
                {onDay && <span>{dayLabel(onDay, today) === "Today" ? "Today" : format(new Date(`${onDay}T12:00:00`), "EEEE, MMM d")}</span>}
                {workout.durationMinutes ? <span>{workout.durationMinutes} min</span> : null}
                {(workout.participants ?? []).length > 1 && (
                  <span className="inline-flex items-center gap-1">
                    {(workout.participants ?? []).map(person => (
                      <span key={person.id} className="h-2.5 w-2.5 rounded-full" style={{ backgroundColor: personColor(person.color) }} />
                    ))}
                    Together
                  </span>
                )}
              </div>
            )}
          </div>
          <button ref={closeRef} type="button" onClick={onClose} aria-label="Close" className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-muted-foreground hover:bg-muted hover:text-foreground">
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="mt-5">
          {result ? (
            <div className="flex flex-col items-center gap-3 py-2 text-center" role="status">
              <span className="flex h-12 w-12 items-center justify-center rounded-full bg-primary text-primary-foreground"><Check className="h-6 w-6" strokeWidth={3} /></span>
              <p className="text-base font-bold">{result}</p>
              <button type="button" onClick={onClose} className="min-h-10 rounded-xl bg-foreground px-5 text-sm font-bold text-background">Back to the week</button>
            </div>
          ) : workoutQuery.isError ? (
            <p className="text-sm text-muted-foreground">It may have been deleted, or it's someone else's.</p>
          ) : already ? (
            <p className="text-sm font-medium text-muted-foreground" role="status">{already}</p>
          ) : workout ? (
            <MarkWorkoutButtons today={today} currentDate={onDay} busy={busy} onAnswer={answer} />
          ) : (
            <div className="h-12 animate-pulse rounded-xl bg-muted" />
          )}
          {error && <p className="mt-3 text-sm font-medium text-destructive" role="alert">{error}</p>}
        </div>
      </section>
    </div>
  );
}
