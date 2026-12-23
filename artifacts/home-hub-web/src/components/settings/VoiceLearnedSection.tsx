import { useCallback, useEffect, useState } from "react";
import { Sparkles, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { AccordionSection } from "@/components/settings/SettingsShared";

// Settings → Voice → What Homie learned (api-server routes/voiceLearned.ts):
// wordings the wall screen learned on its own, after it didn't catch one and
// the next thing said worked. Household admins only, like the rest of Voice.
// Hidden until the server has the table (migration 0143).

interface Learned { id: number; said: string; meant: string; uses: number; createdAt: string; lastUsedAt: string | null }
interface LearnedList { ready: boolean; phrases: Learned[]; limits?: { perDay: number; kept: number; unusedDays: number } }

/** How many rows show before "Show all". */
const FIRST_ROWS = 20;

function dayLabel(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const startOf = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const days = Math.round((startOf(new Date()) - startOf(date)) / 86_400_000);
  if (days <= 0) return "today";
  if (days === 1) return "yesterday";
  return date.toLocaleDateString(undefined, { month: "short", day: "numeric", ...(days > 300 ? { year: "numeric" } : {}) });
}

export function usesLabel(uses: number): string {
  if (uses <= 0) return "not used yet";
  return uses === 1 ? "used once" : `used ${uses} times`;
}

export function VoiceLearnedSection() {
  const [data, setData] = useState<LearnedList | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<number | "all" | null>(null);
  const [showAll, setShowAll] = useState(false);

  const load = useCallback(async () => {
    try {
      const res = await fetch("/api/household/voice-learned");
      if (!res.ok) throw new Error(String(res.status));
      setData(await res.json());
      setError(null);
    } catch {
      setError("Couldn't load what Homie learned. Try again in a moment.");
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  const remove = async (item: Learned) => {
    setBusy(item.id);
    try {
      const res = await fetch(`/api/household/voice-learned/${item.id}`, { method: "DELETE" });
      if (!res.ok && res.status !== 404) throw new Error(String(res.status));
      setData(prev => prev ? { ...prev, phrases: prev.phrases.filter(row => row.id !== item.id) } : prev);
      setError(null);
    } catch {
      setError("Couldn't forget that one. Try again.");
    } finally {
      setBusy(null);
    }
  };

  const forgetAll = async () => {
    if (!window.confirm("Forget everything Homie learned? It goes back to understanding only the usual ways of asking.")) return;
    setBusy("all");
    try {
      const res = await fetch("/api/household/voice-learned", { method: "DELETE" });
      if (!res.ok) throw new Error(String(res.status));
      setData(prev => prev ? { ...prev, phrases: [] } : prev);
      setError(null);
    } catch {
      setError("Couldn't forget them. Try again.");
    } finally {
      setBusy(null);
    }
  };

  // Not switched on yet (or couldn't load): nothing to show.
  if (!data?.ready) return null;

  const phrases = data.phrases;
  const shown = showAll ? phrases : phrases.slice(0, FIRST_ROWS);
  const unusedDays = data.limits?.unusedDays ?? 90;

  return (
    <AccordionSection icon={<Sparkles className="w-4 h-4" />} title="What Homie learned">
      <div className="space-y-4">
        <p className="text-sm text-muted-foreground">
          When Homie doesn't catch something at the wall screen and the next thing said there works, it remembers what the first
          words meant. Said again, they do the same thing, with all the usual checks. Anything nobody says for {unusedDays} days is
          forgotten.
        </p>
        {error && <p role="alert" className="text-sm font-medium text-destructive">{error}</p>}
        {phrases.length === 0 ? (
          <p className="text-sm text-muted-foreground">Nothing learned yet.</p>
        ) : (
          <>
            <ul className="divide-y divide-border rounded-xl border border-border">
              {shown.map(item => (
                <li key={item.id} className="flex items-start gap-3 px-4 py-2.5">
                  <span className="min-w-0 flex-1">
                    <span className="block break-words text-sm">
                      When someone says <span className="font-semibold">"{item.said}"</span> Homie now hears{" "}
                      <span className="font-semibold">"{item.meant}"</span>
                    </span>
                    <span className="block text-xs text-muted-foreground">
                      Learned {dayLabel(item.createdAt)} · {usesLabel(item.uses)}
                      {item.lastUsedAt && item.uses > 0 ? `, last ${dayLabel(item.lastUsedAt)}` : ""}
                    </span>
                  </span>
                  <Button type="button" size="sm" variant="ghost" className="h-11 w-11 shrink-0 sm:h-9 sm:w-9"
                    aria-label={`Forget "${item.said}"`} title="Forget this" disabled={busy !== null} onClick={() => void remove(item)}>
                    <Trash2 className="h-4 w-4" />
                  </Button>
                </li>
              ))}
            </ul>
            <div className="flex flex-wrap items-center gap-3">
              {phrases.length > FIRST_ROWS && (
                <Button type="button" size="sm" variant="outline" className="h-11 sm:h-9" onClick={() => setShowAll(value => !value)}>
                  {showAll ? "Show fewer" : `Show all ${phrases.length}`}
                </Button>
              )}
              <Button type="button" size="sm" variant="ghost" className="h-11 text-destructive hover:text-destructive sm:h-9"
                disabled={busy !== null} onClick={() => void forgetAll()}>
                Forget all
              </Button>
            </div>
          </>
        )}
      </div>
    </AccordionSection>
  );
}
