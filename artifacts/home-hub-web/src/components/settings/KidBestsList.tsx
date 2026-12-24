// Kids → Routines → Personal bests (parents only; GET /api/routines/bests, DELETE /api/routines/bests/scores/:id).
// Each kid's bests on the gym screen, with their recent scores; a wrong one can be deleted and the best is worked out
// again. Scores pay no stars, so deleting one changes nothing else.

import { useCallback, useEffect, useState } from "react";
import { Loader2, Trash2, Trophy } from "lucide-react";

type Kind = "highest" | "fastest" | "longest";
interface Score { id: string; value: number; day: string; best: boolean }
interface ExerciseBests { key: string; exercise: string; kind: Kind; best: number; scores: Score[] }
interface KidBests { memberId: string; name: string; exercises: ExerciseBests[] }

const show = (kind: Kind, value: number) => kind === "highest" ? String(value) : `${Math.floor(value / 60)}:${String(value % 60).padStart(2, "0")}`;
const dayLabel = (day: string) => new Date(`${day}T12:00:00`).toLocaleDateString(undefined, { month: "short", day: "numeric" });

export function KidBestsList({ refreshKey }: { refreshKey: unknown }) {
  const [kids, setKids] = useState<KidBests[] | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const response = await fetch("/api/routines/bests");
      if (!response.ok) { setKids([]); return; }
      const body = await response.json() as { kids?: KidBests[] };
      setKids(Array.isArray(body.kids) ? body.kids : []);
    } catch { setKids([]); }
  }, []);
  useEffect(() => { void load(); }, [load, refreshKey]);

  const remove = async (score: Score) => {
    setBusy(score.id);
    setProblem(null);
    try {
      const response = await fetch(`/api/routines/bests/scores/${encodeURIComponent(score.id)}`, { method: "DELETE" });
      if (!response.ok && response.status !== 404) setProblem("Couldn't delete that score. Try again.");
      await load();
    } catch {
      setProblem("Couldn't reach HomeHub. Try again.");
    } finally { setBusy(null); }
  };

  if (kids === null) return null;
  if (kids.length === 0) return null;
  return (
    <div className="space-y-2" data-testid="kid-bests">
      <p className="flex items-center gap-1.5 text-sm font-semibold text-foreground"><Trophy className="h-4 w-4" aria-hidden="true" /> Personal bests</p>
      <p className="text-sm text-muted-foreground">From the gym screen. Delete a score that was typed wrong and the best is worked out again.</p>
      <div className="space-y-3">
        {kids.map(kid => (
          <div key={kid.memberId} className="rounded-xl border border-border">
            <p className="border-b border-border px-3 py-2 text-sm font-semibold">{kid.name}</p>
            <ul className="divide-y divide-border">
              {kid.exercises.map(entry => {
                const id = `${kid.memberId}|${entry.key}|${entry.kind}`;
                const expanded = open === id;
                return (
                  <li key={id} className="px-3 py-2">
                    <button type="button" onClick={() => setOpen(expanded ? null : id)} aria-expanded={expanded}
                      className="flex min-h-11 w-full items-center gap-3 text-left md:min-h-9">
                      <span className="min-w-0 flex-1 break-words text-sm">{entry.exercise}</span>
                      <span className="shrink-0 rounded-full bg-amber-100 px-2 py-0.5 text-sm font-semibold tabular-nums text-amber-900 dark:bg-amber-500/25 dark:text-amber-100">
                        Best {show(entry.kind, entry.best)}
                      </span>
                    </button>
                    {expanded && (
                      <ul className="mt-1 space-y-1">
                        {entry.scores.map(score => (
                          <li key={score.id} className="flex items-center gap-2 text-sm">
                            <span className="w-16 shrink-0 text-muted-foreground">{dayLabel(score.day)}</span>
                            <span className={`flex-1 tabular-nums ${score.best ? "font-semibold" : ""}`}>{show(entry.kind, score.value)}{score.best ? " · best" : ""}</span>
                            <button type="button" disabled={busy !== null} onClick={() => void remove(score)} aria-label={`Delete ${show(entry.kind, score.value)} from ${dayLabel(score.day)}`}
                              className="flex h-11 w-11 items-center justify-center rounded-lg text-muted-foreground hover:text-destructive disabled:opacity-40 md:h-9 md:w-9">
                              {busy === score.id ? <Loader2 className="h-4 w-4 animate-spin" /> : <Trash2 className="h-4 w-4" />}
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
      {problem && <p role="alert" className="text-sm font-semibold text-destructive">{problem}</p>}
    </div>
  );
}
