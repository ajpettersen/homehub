// Kids → Routines → Personal bests (parents only; GET /api/routines/bests, DELETE /api/routines/bests/scores/:id).
// Each kid's bests on the gym screen, with their recent scores; a wrong one can be deleted and the best is worked out
// again. Scores pay no stars, so deleting one changes nothing else. A delete waits a few seconds behind Undo
// (useUndo, as Kitchen does), so a mistaken tap costs nothing.

import { useCallback, useEffect, useState } from "react";
import { ChevronDown, Trash2, Trophy } from "lucide-react";
import { PersonAvatar } from "@/components/PersonAvatar";
import { useUndo } from "@/components/meals/useUndo";
import { shownBest } from "@/lib/gymScreen";

type Kind = "highest" | "fastest" | "longest";
interface Score { id: string; value: number; day: string; best: boolean }
interface ExerciseBests { key: string; exercise: string; kind: Kind; best: number; scores: Score[] }
interface KidBests { memberId: string; name: string; exercises: ExerciseBests[] }

const show = (kind: Kind, value: number) => kind === "highest" ? String(value) : `${Math.floor(value / 60)}:${String(value % 60).padStart(2, "0")}`;
/** The same words as the Keep score choices, so a time says whether short or long is good. */
const BEST_WORD: Record<Kind, string> = { highest: "Highest", fastest: "Fastest", longest: "Longest" };
const dayLabel = (day: string) => new Date(`${day}T12:00:00`).toLocaleDateString(undefined, { month: "short", day: "numeric" });

export function KidBestsList({ refreshKey, colors }: { refreshKey: unknown; colors: ReadonlyMap<string, string | null | undefined> }) {
  const [kids, setKids] = useState<KidBests[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  // Scores deleted but still waiting behind Undo: hidden here until the delete is sent (or undone).
  const [hidden, setHidden] = useState<ReadonlySet<string>>(new Set());
  const [problem, setProblem] = useState<string | null>(null);
  const undo = useUndo(message => setProblem(message));

  const load = useCallback(async () => {
    try {
      const response = await fetch("/api/routines/bests");
      // 403: not a parent, so nothing to show. Anything else is a failure worth saying.
      if (response.status === 403) { setKids([]); setFailed(false); return; }
      if (!response.ok) { setFailed(true); return; }
      const body = await response.json() as { kids?: KidBests[] };
      setKids(Array.isArray(body.kids) ? body.kids : []);
      setFailed(false);
    } catch { setFailed(true); }
  }, []);
  useEffect(() => { void load(); }, [load, refreshKey]);

  const remove = (kind: Kind, score: Score) => {
    setProblem(null);
    const unhide = () => setHidden(current => { const next = new Set(current); next.delete(score.id); return next; });
    setHidden(current => new Set(current).add(score.id));
    undo.offer(`Deleted ${show(kind, score.value)} from ${dayLabel(score.day)}`, async () => {
      const response = await fetch(`/api/routines/bests/scores/${encodeURIComponent(score.id)}`, { method: "DELETE" });
      if (!response.ok && response.status !== 404) throw new Error("Couldn't delete that score. Try again.");
      await load();
      unhide();
    }, unhide);
  };

  if (failed && kids === null) {
    return (
      <p className="text-sm text-muted-foreground" data-testid="kid-bests-failed">
        Personal bests didn't load. <button type="button" onClick={() => void load()} className="inline-flex min-h-11 items-center px-1 font-semibold text-primary hover:underline md:min-h-9">Try again</button>
      </p>
    );
  }
  if (kids === null) return null;
  if (kids.length === 0) return null;
  return (
    <div className="space-y-2" data-testid="kid-bests">
      <p className="flex items-center gap-1.5 text-sm font-semibold text-foreground"><Trophy className="h-4 w-4" aria-hidden="true" /> Personal bests</p>
      <p className="text-sm text-muted-foreground">From the gym screen. Tap an exercise to see its scores or delete a wrong one.</p>
      <div className="grid items-start gap-3 lg:grid-cols-2 xl:grid-cols-3">
        {kids.map(kid => (
          <div key={kid.memberId} className="min-w-0 rounded-xl border border-border">
            <p className="flex items-center gap-2 border-b border-border px-3 py-2 text-sm font-semibold"><PersonAvatar memberId={kid.memberId} name={kid.name} color={colors.get(kid.memberId)} className="h-7 w-7 shrink-0 text-xs font-bold" decorative /> {kid.name}</p>
            <ul className="divide-y divide-border">
              {kid.exercises.map(entry => {
                const id = `${kid.memberId}|${entry.key}|${entry.kind}`;
                // The best from the scores still showing: a delete waiting behind Undo moves the pill at once.
                const best = shownBest(entry.kind, entry.scores, hidden);
                if (best === null) return null;
                const expanded = open === id;
                return (
                  <li key={id} className="px-3">
                    <button type="button" onClick={() => setOpen(expanded ? null : id)} aria-expanded={expanded}
                      className="flex min-h-12 w-full items-center gap-2 py-1.5 text-left md:min-h-11">
                      <span className="min-w-0 flex-1 break-words text-sm">{entry.exercise}</span>
                      <span className="shrink-0 rounded-full bg-secondary px-2 py-0.5 text-sm font-semibold tabular-nums text-secondary-foreground">
                        {BEST_WORD[entry.kind]} {show(entry.kind, best)}
                      </span>
                      <ChevronDown className={`h-4 w-4 shrink-0 text-muted-foreground transition-transform ${expanded ? "rotate-180" : ""}`} aria-hidden="true" />
                    </button>
                    {expanded && (
                      <ul className="-mr-3.5 pb-2">
                        {entry.scores.filter(score => !hidden.has(score.id)).map(score => (
                          <li key={score.id} className="flex items-center gap-2 text-sm">
                            <span className="w-16 shrink-0 text-muted-foreground">{dayLabel(score.day)}</span>
                            <span className={`flex-1 tabular-nums ${score.value === best ? "font-semibold" : ""}`}>{show(entry.kind, score.value)}{score.value === best ? " · best" : ""}</span>
                            <button type="button" onClick={() => remove(entry.kind, score)} aria-label={`Delete ${show(entry.kind, score.value)} from ${dayLabel(score.day)}`}
                              className="flex h-11 w-11 items-center justify-center rounded-lg text-muted-foreground hover:text-destructive disabled:opacity-40 md:h-9 md:w-9">
                              <Trash2 className="h-4 w-4" />
                            </button>
                          </li>
                        ))}
                      </ul>
                    )}
                  </li>
                );
              })}
            </ul>
          </div>
        ))}
      </div>
      {failed && <p className="text-sm text-muted-foreground">Couldn't refresh personal bests. <button type="button" onClick={() => void load()} className="inline-flex min-h-11 items-center px-1 font-semibold text-primary hover:underline md:min-h-9">Try again</button></p>}
      {problem && <p role="alert" className="text-sm font-semibold text-destructive">{problem}</p>}
      {undo.bar}
    </div>
  );
}
