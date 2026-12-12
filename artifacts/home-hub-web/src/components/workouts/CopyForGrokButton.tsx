import { useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Check, ClipboardCopy, X } from "lucide-react";
import { getWorkout, getGetWorkoutQueryKey, type Workout } from "@workspace/api-client-react";
import { workoutWeekText } from "@/lib/workoutExport";

// Copies the week on screen (plan, what was checked off, extra logged
// workouts, with exercises) as plain text to paste into Grok. Nothing is sent
// anywhere: the text only goes to the clipboard, or into a box to copy by
// hand when the browser won't allow the clipboard.
export function CopyForGrokButton({ weekStart, today, sessions, people, className = "" }: {
  weekStart: string;
  today: string | null;
  sessions: Workout[];
  people: string[];
  className?: string;
}) {
  const queryClient = useQueryClient();
  const [state, setState] = useState<"idle" | "busy" | "copied">("idle");
  const [error, setError] = useState<string | null>(null);
  const [manualText, setManualText] = useState<string | null>(null);
  const textRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    if (state !== "copied") return;
    const timer = window.setTimeout(() => setState("idle"), 2500);
    return () => window.clearTimeout(timer);
  }, [state]);

  useEffect(() => {
    if (manualText !== null) textRef.current?.select();
  }, [manualText]);

  const copy = async () => {
    setState("busy");
    setError(null);
    let text: string;
    try {
      const details = await Promise.all(sessions.map(session =>
        queryClient.fetchQuery({
          queryKey: getGetWorkoutQueryKey(session.id),
          queryFn: () => getWorkout(session.id),
          staleTime: 30_000,
        })));
      text = workoutWeekText({ weekStart, today, people, workouts: details });
    } catch {
      setState("idle");
      setError("Couldn't load this week's workouts. Try again.");
      return;
    }
    try {
      await navigator.clipboard.writeText(text);
      setManualText(null);
      setState("copied");
    } catch {
      setManualText(text);
      setState("idle");
    }
  };

  return (
    <>
      <button
        type="button"
        data-testid="button-copy-for-grok"
        onClick={copy}
        disabled={state === "busy"}
        title="Copy this week's plan and what was done, to paste into Grok"
        className={`inline-flex min-h-9 items-center gap-2 rounded-lg border border-border px-3 text-xs font-bold hover:bg-muted disabled:opacity-60 ${className}`}
      >
        {state === "copied" ? <Check className="h-4 w-4 text-primary" /> : <ClipboardCopy className="h-4 w-4 text-primary" />}
        <span aria-live="polite">{state === "busy" ? "Copying…" : state === "copied" ? "Copied" : "Copy for Grok"}</span>
      </button>
      {error && <p role="alert" className="order-last basis-full text-xs font-medium text-destructive">{error}</p>}
      {manualText !== null && (
        <div className="order-last basis-full rounded-xl border border-border bg-muted/40 p-3" data-testid="copy-for-grok-manual">
          <div className="mb-2 flex items-center justify-between gap-2">
            <p className="text-xs font-medium text-muted-foreground">This browser didn't allow copying. Select the text below and copy it.</p>
            <button type="button" aria-label="Close" onClick={() => setManualText(null)} className="flex h-8 w-8 items-center justify-center rounded-lg hover:bg-muted">
              <X className="h-4 w-4" />
            </button>
          </div>
          <textarea ref={textRef} readOnly value={manualText} rows={10} className="w-full rounded-lg border border-border bg-background p-2 font-mono text-xs" />
        </div>
      )}
    </>
  );
}
