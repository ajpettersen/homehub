// The weights each parent logged on a workout's exercises (the gym screen's pad, migration 0156), shown in the
// app's workout view, each fixable by a parent taking part. A weight is a person's for an exercise's words; the
// planned weight stays as it is. The server answers only parents taking part in the workout (another adult's
// weights show only on workouts you share), so on any other workout this shows nothing.

import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, Pencil, X } from "lucide-react";
import { personStyle } from "@/lib/personColors";
import { WEIGHT_MAX_LBS, weightText } from "@/lib/gymScreen";
import { useUndo } from "@/components/meals/useUndo";

export interface LoggedWeight { exerciseId: string; memberId: string; lbs: number }
type Person = { id: string; name: string; color?: string | null };

const key = (workoutId: string) => ["workout-weights", workoutId];

export interface WorkoutWeightsData { weights: LoggedWeight[]; me: string | null }

async function readWeights(workoutId: string): Promise<WorkoutWeightsData | null> {
  const response = await fetch(`/api/workout-sessions/${encodeURIComponent(workoutId)}/weights`, { credentials: "include", cache: "no-store" });
  if (response.status === 403 || response.status === 404) return null;
  if (!response.ok) throw new Error("weights");
  const body = await response.json() as { weights?: LoggedWeight[]; me?: string | null };
  return { weights: body.weights ?? [], me: body.me ?? null };
}

/** The workout's logged weights, or null where this account can't see them. */
export function useWorkoutWeights(workoutId: string | null) {
  return useQuery({ queryKey: key(workoutId ?? ""), queryFn: () => readWeights(workoutId!), enabled: !!workoutId, retry: false });
}

/** "22.5" from what was typed, or null: 0 to 999.5 in halves. */
export function typedWeight(text: string): number | null {
  const value = Number(text.trim());
  return text.trim() !== "" && Number.isFinite(value) && value >= 0 && value <= WEIGHT_MAX_LBS && Number.isInteger(value * 2) ? value : null;
}

/** Each participant's logged weight on one exercise, with a pencil to fix it. */
export function ExerciseWeights({ workoutId, exerciseId, people, data }: { workoutId: string; exerciseId: string; people: Person[]; data: WorkoutWeightsData }) {
  const { weights, me } = data;
  const queryClient = useQueryClient();
  const [editing, setEditing] = useState<string | null>(null);
  const [text, setText] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // A removed weight waits a few seconds behind Undo (useUndo), hidden here meanwhile.
  const [removing, setRemoving] = useState<ReadonlySet<string>>(new Set());
  const undo = useUndo(message => setProblem(message));
  const logged = people.map(person => ({ person, lbs: removing.has(person.id) ? null : weights.find(entry => entry.exerciseId === exerciseId && entry.memberId === person.id)?.lbs ?? null }));
  const remove = (person: Person, lbs: number) => {
    setEditing(null);
    setProblem(null);
    const back = () => setRemoving(current => { const next = new Set(current); next.delete(person.id); return next; });
    setRemoving(current => new Set(current).add(person.id));
    undo.offer(`Removed ${person.name.split(/\s+/)[0]}'s ${weightText(lbs)} lb`, async () => {
      const response = await fetch(`/api/workout-sessions/${encodeURIComponent(workoutId)}/weights`, {
        method: "PUT", credentials: "include", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ exerciseId, memberId: person.id, lbs: null }),
      });
      if (!response.ok) throw new Error("Couldn't remove that weight. Try again.");
      await queryClient.invalidateQueries({ queryKey: key(workoutId) });
      back();
    }, back);
  };
  if (!logged.some(entry => entry.lbs !== null) && editing === null) {
    return (
      <div className="mt-1.5 flex flex-wrap gap-1.5">
        {undo.bar}
        {/* Adding is only for yourself: another's weight is theirs to log (a shared one shows below, fixable). */}
        {people.filter(person => person.id === me).map(person => (
          <button key={person.id} type="button" onClick={() => { setEditing(person.id); setText(""); setProblem(null); }}
            className="rounded-full border border-dashed border-border px-2 py-0.5 text-xs font-semibold text-muted-foreground hover:text-foreground">
            + Your weight
          </button>
        ))}
        {problem && <p role="alert" className="w-full text-xs font-medium text-destructive">{problem}</p>}
      </div>
    );
  }
  const save = async (memberId: string, lbs: number | null) => {
    setBusy(true);
    setProblem(null);
    try {
      const response = await fetch(`/api/workout-sessions/${encodeURIComponent(workoutId)}/weights`, {
        method: "PUT", credentials: "include", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ exerciseId, memberId, lbs }),
      });
      const body = await response.json().catch(() => null) as { error?: string } | null;
      if (!response.ok) { setProblem(body?.error ?? "Couldn't save that."); return; }
      setEditing(null);
      await queryClient.invalidateQueries({ queryKey: key(workoutId) });
    } catch {
      setProblem("Couldn't reach HomeHub. Try again.");
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="mt-1.5 space-y-1">
      <div className="flex flex-wrap gap-1.5">
        {logged.filter(entry => entry.lbs !== null || entry.person.id === me).map(({ person, lbs }) => editing === person.id ? (
          <form key={person.id} className="flex items-center gap-1" onSubmit={event => { event.preventDefault(); const value = typedWeight(text); if (value === null) setProblem("0 to 999.5 lb, in halves (22.5)."); else void save(person.id, value); }}>
            <span className="flex h-5 w-5 items-center justify-center rounded-full text-[10px] font-bold" style={personStyle(person.color)}>{person.name.slice(0, 1).toUpperCase()}</span>
            <input autoFocus inputMode="decimal" value={text} onChange={event => setText(event.target.value)} aria-label={`${person.name}'s weight in pounds`}
              className="h-7 w-20 rounded-md border border-border bg-background px-2 text-sm tabular-nums" />
            <span className="text-xs text-muted-foreground">lb</span>
            <button type="submit" disabled={busy} aria-label="Save weight" className="flex h-7 w-7 items-center justify-center rounded-md bg-primary text-primary-foreground disabled:opacity-50"><Check className="h-4 w-4" /></button>
            {lbs !== null && <button type="button" disabled={busy} onClick={() => remove(person, lbs)} className="h-7 rounded-md px-2 text-xs font-semibold text-muted-foreground hover:text-foreground">Remove</button>}
            <button type="button" onClick={() => { setEditing(null); setProblem(null); }} aria-label="Cancel" className="flex h-7 w-7 items-center justify-center rounded-md text-muted-foreground"><X className="h-4 w-4" /></button>
          </form>
        ) : (
          <button key={person.id} type="button" onClick={() => { setEditing(person.id); setText(lbs !== null ? weightText(lbs) : ""); setProblem(null); }}
            aria-label={lbs !== null ? `${person.name}: ${weightText(lbs)} pounds. Change` : `Add ${person.name}'s weight`}
            className="inline-flex items-center gap-1 rounded-full bg-muted px-2 py-0.5 text-xs font-semibold tabular-nums hover:bg-muted/70">
            <span className="flex h-4 w-4 items-center justify-center rounded-full text-[9px]" style={personStyle(person.color)}>{person.name.slice(0, 1).toUpperCase()}</span>
            {lbs !== null ? `${weightText(lbs)} lb` : "+ lb"}
            <Pencil className="h-3 w-3 text-muted-foreground" />
          </button>
        ))}
      </div>
      {problem && <p role="alert" className="text-xs font-medium text-destructive">{problem}</p>}
      {undo.bar}
    </div>
  );
}
