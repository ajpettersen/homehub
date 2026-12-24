// The weights each parent logged on a workout's exercises (the gym screen's pad, migration 0156), shown in the
// app's workout view, each fixable by a parent taking part. A weight is a person's for an exercise's words; the
// planned weight stays as it is. The server answers only parents taking part in the workout (another adult's
// weights show only on workouts you share), so on any other workout this shows nothing.

import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Pencil, X } from "lucide-react";
import { PersonAvatar } from "@/components/PersonAvatar";
import { WEIGHT_MAX_LBS, weightText } from "@/lib/gymScreen";
import { useUndo } from "@/components/meals/useUndo";

export interface LoggedWeight { exerciseId: string; memberId: string; lbs: number }
type Person = { id: string; name: string; color?: string | null };

const firstName = (person: Person) => person.name.trim().split(/\s+/)[0];
// Two even columns on a phone, fixed-width boxes at the row's end on a computer: each person keeps one column all the way down
// (EMPTY holds the place of someone with nothing to show).
const BOXES = "grid grid-cols-2 gap-2 xl:flex xl:justify-end";
const EMPTY = "xl:w-36";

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
    undo.offer(`Removed ${firstName(person)}'s ${weightText(lbs)} lb`, async () => {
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
      <div className="-mb-2 xl:my-0">
        <div className={BOXES}>
          {/* Adding is only for yourself: another's weight is theirs to log (a shared one shows below, fixable). */}
          {people.map(person => person.id !== me ? <span key={person.id} className={EMPTY} aria-hidden="true" /> : (
            <button key={person.id} type="button" onClick={() => { setEditing(person.id); setText(""); setProblem(null); }}
              className="min-h-11 min-w-0 break-words rounded-xl px-2.5 text-left text-xs font-semibold text-muted-foreground hover:bg-muted hover:text-foreground xl:w-36">
              + Your weight
            </button>
          ))}
        </div>
        {problem && <p role="alert" className="mt-1 text-sm font-medium text-destructive">{problem}</p>}
        {undo.bar}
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
    <div className="mt-2 xl:mt-0">
      <div className={BOXES}>
        {logged.map(({ person, lbs }) => editing === person.id ? (
          <form key={person.id} className="col-span-2 flex flex-wrap items-center gap-1.5" onSubmit={event => { event.preventDefault(); const value = typedWeight(text); if (value === null) setProblem("Type 0 to 999.5 lb. Halves are fine, like 22.5."); else void save(person.id, value); }}>
            <PersonAvatar memberId={person.id} name={person.name} color={person.color} className="h-6 w-6 shrink-0 text-xs font-bold" decorative />
            <input autoFocus inputMode="decimal" value={text} onChange={event => setText(event.target.value)} aria-label={`Weight ${person.name} used, in pounds`}
              className="h-11 w-16 min-w-16 flex-1 rounded-xl border border-input bg-background px-3 text-base tabular-nums focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring md:h-9 md:w-20 md:flex-none md:text-sm" />
            <span className="text-sm text-muted-foreground">lb</span>
            <button type="submit" disabled={busy} className="h-11 rounded-xl bg-primary px-3 text-sm font-semibold text-primary-foreground disabled:opacity-50 md:h-9">Save</button>
            <button type="button" onClick={() => { setEditing(null); setProblem(null); }} aria-label="Cancel" className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl text-muted-foreground hover:bg-muted md:h-9 md:w-9"><X className="h-4 w-4" /></button>
            {lbs !== null && <button type="button" disabled={busy} onClick={() => remove(person, lbs)} className="h-11 rounded-xl px-3 text-sm font-semibold text-muted-foreground hover:bg-muted hover:text-foreground md:h-9">Remove {firstName(person)}'s weight</button>}
          </form>
        ) : lbs === null && person.id !== me ? (
          <span key={person.id} className={EMPTY} aria-hidden="true" />
        ) : (
          <button key={person.id} type="button" onClick={() => { setEditing(person.id); setText(lbs !== null ? weightText(lbs) : ""); setProblem(null); }}
            aria-label={lbs !== null ? `${person.name} used ${weightText(lbs)} pounds. Change` : "Add your weight"}
            className="flex min-h-11 min-w-0 items-center gap-2 rounded-xl border border-border px-2.5 py-1 text-left hover:bg-muted xl:w-36">
            <PersonAvatar memberId={person.id} name={person.name} color={person.color} className="h-6 w-6 shrink-0 text-xs font-bold" decorative />
            <span className="min-w-0 flex-1">
              <span className="block break-words text-xs leading-4 text-muted-foreground">{firstName(person)} used</span>
              <span className={`block text-sm font-semibold leading-5 tabular-nums ${lbs !== null ? "text-foreground" : "text-muted-foreground"}`}>{lbs !== null ? `${weightText(lbs)} lb` : "+ Add"}</span>
            </span>
            {lbs !== null && <Pencil className="hidden h-3.5 w-3.5 shrink-0 text-muted-foreground xl:block" aria-hidden="true" />}
          </button>
        ))}
      </div>
      {problem && <p role="alert" className="mt-1 text-sm font-medium text-destructive">{problem}</p>}
      {undo.bar}
    </div>
  );
}
