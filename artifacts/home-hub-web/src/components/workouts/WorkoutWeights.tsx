// The weights each parent logged on a workout's exercises (the gym screen's pad, migration 0156), shown in the
// app's workout view, each fixable by a parent taking part. A weight is a person's for an exercise's words; the
// planned weight stays as it is. The server answers only parents taking part in the workout (another adult's
// weights show only on workouts you share), so on any other workout this shows nothing.

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Pencil, Undo2, X } from "lucide-react";
import { PersonAvatar } from "@/components/PersonAvatar";
import { WEIGHT_MAX_LBS, weightRemovalLabel, weightText } from "@/lib/gymScreen";

export interface LoggedWeight { exerciseId: string; memberId: string; lbs: number }
type Person = { id: string; name: string; color?: string | null };

const firstName = (person: Person) => person.name.trim().split(/\s+/)[0];
// Two even columns on a phone, fixed-width boxes at the row's end on a computer: each person keeps one column all the way down
// (EMPTY holds the place of someone with nothing to show).
const BOXES = "grid grid-cols-2 gap-2 xl:flex xl:justify-end";
const EMPTY = "xl:w-36";

const key = (workoutId: string) => ["workout-weights", workoutId];

/** `takes`: exercise ids a new weight may be added to (the gym screen's rule, from the server). */
export interface WorkoutWeightsData { weights: LoggedWeight[]; me: string | null; takes: ReadonlySet<string> }

async function readWeights(workoutId: string): Promise<WorkoutWeightsData | null> {
  const response = await fetch(`/api/workout-sessions/${encodeURIComponent(workoutId)}/weights`, { credentials: "include", cache: "no-store" });
  if (response.status === 403 || response.status === 404) return null;
  if (!response.ok) throw new Error("weights");
  const body = await response.json() as { weights?: LoggedWeight[]; me?: string | null; takes?: string[] };
  return { weights: body.weights ?? [], me: body.me ?? null, takes: new Set(body.takes ?? []) };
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

const UNDO_MS = 6000;
type Removal = { workoutId: string; exerciseId: string; memberId: string; name: string; lbs: number };
const removalKey = (workoutId: string, exerciseId: string, memberId: string) => `${workoutId}|${exerciseId}|${memberId}`;

/**
 * One Undo for every weight removed in the open workout view: removals made within 6 s of each other wait together
 * behind one line ("Removed 2 weights · Undo"), hidden meanwhile; Undo brings all of them back, and otherwise each is
 * sent exactly once (the list is emptied before sending), also when the view closes.
 */
export function useWeightRemovals() {
  const queryClient = useQueryClient();
  const [waiting, setWaiting] = useState<Removal[]>([]);
  const waitingRef = useRef<Removal[]>([]);
  const timer = useRef<number | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [sending, setSending] = useState<ReadonlySet<string>>(new Set());

  const put = (items: Removal[]) => { waitingRef.current = items; setWaiting(items); };
  const send = useCallback((items: Removal[]) => {
    if (!items.length) return;
    const keys = items.map(item => removalKey(item.workoutId, item.exerciseId, item.memberId));
    // Still hidden while on their way, so a removed weight doesn't flash back before the list is read again.
    setSending(current => new Set([...current, ...keys]));
    void Promise.all(items.map(async item => {
      const response = await fetch(`/api/workout-sessions/${encodeURIComponent(item.workoutId)}/weights`, {
        method: "PUT", credentials: "include", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ exerciseId: item.exerciseId, memberId: item.memberId, lbs: null }),
      }).catch(() => null);
      return response?.ok === true;
    })).then(async results => {
      if (results.some(ok => !ok)) setProblem("Couldn't remove every weight. Try again.");
      await Promise.all([...new Set(items.map(item => item.workoutId))].map(id => queryClient.invalidateQueries({ queryKey: key(id) }))).catch(() => undefined);
      setSending(current => { const next = new Set(current); for (const k of keys) next.delete(k); return next; });
    });
  }, [queryClient]);
  const flush = useCallback(() => {
    if (timer.current) window.clearTimeout(timer.current);
    timer.current = null;
    const items = waitingRef.current;
    waitingRef.current = [];
    setWaiting([]);
    send(items);
  }, [send]);

  const remove = useCallback((item: Removal) => {
    setProblem(null);
    const k = removalKey(item.workoutId, item.exerciseId, item.memberId);
    if (waitingRef.current.some(other => removalKey(other.workoutId, other.exerciseId, other.memberId) === k)) return;
    put([...waitingRef.current, item]);
    if (timer.current) window.clearTimeout(timer.current);
    timer.current = window.setTimeout(flush, UNDO_MS);
  }, [flush]);
  const undo = () => {
    if (timer.current) window.clearTimeout(timer.current);
    timer.current = null;
    put([]);
  };
  // Closing the view sends whatever is waiting.
  useEffect(() => () => {
    if (timer.current) window.clearTimeout(timer.current);
    const items = waitingRef.current;
    waitingRef.current = [];
    send(items);
  }, [send]);

  const hidden = (workoutId: string, exerciseId: string, memberId: string) => {
    const k = removalKey(workoutId, exerciseId, memberId);
    return sending.has(k) || waiting.some(item => removalKey(item.workoutId, item.exerciseId, item.memberId) === k);
  };
  const bar: ReactNode = (
    <>
      {problem && <p role="alert" className="text-sm font-medium text-destructive">{problem}</p>}
      {waiting.length > 0 && (
        <div role="status" data-testid="undo-bar"
          className="fixed inset-x-3 z-50 mx-auto flex max-w-md items-center gap-3 rounded-2xl bg-foreground px-4 py-2 text-background shadow-xl animate-in fade-in slide-in-from-bottom-2 bottom-[calc(var(--phone-tab-bar)+0.5rem)] md:bottom-6">
          <span className="min-w-0 flex-1 break-words text-sm font-medium">{weightRemovalLabel(waiting)}</span>
          <button type="button" onClick={undo} className="flex min-h-11 shrink-0 items-center gap-1.5 rounded-xl bg-primary px-3 text-sm font-bold text-primary-foreground">
            <Undo2 className="h-4 w-4" /> Undo
          </button>
        </div>
      )}
    </>
  );
  return { remove, hidden, bar };
}
export type WeightRemovals = ReturnType<typeof useWeightRemovals>;

/** Each participant's logged weight on one exercise, with a pencil to fix it. */
export function ExerciseWeights({ workoutId, exerciseId, people, data, removals }: { workoutId: string; exerciseId: string; people: Person[]; data: WorkoutWeightsData; removals: WeightRemovals }) {
  const { weights } = data;
  // Adding is only for yourself, and only on an exercise that takes a weight; a logged one stays fixable.
  const me = data.takes.has(exerciseId) ? data.me : null;
  const queryClient = useQueryClient();
  const [editing, setEditing] = useState<string | null>(null);
  const [text, setText] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const logged = people.map(person => ({ person, lbs: removals.hidden(workoutId, exerciseId, person.id) ? null : weights.find(entry => entry.exerciseId === exerciseId && entry.memberId === person.id)?.lbs ?? null }));
  const remove = (person: Person, lbs: number) => {
    setEditing(null);
    setProblem(null);
    removals.remove({ workoutId, exerciseId, memberId: person.id, name: firstName(person), lbs });
  };
  if (!logged.some(entry => entry.lbs !== null) && editing === null) {
    if (me === null) return null;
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
    </div>
  );
}
