import { useCallback, useEffect, useRef, useState } from "react";
import { House, Loader2, Undo2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { PersonAvatar } from "@/components/PersonAvatar";
import { getResolvedTimeZone } from "@/lib/dateOnly";

// "Home today" (owner, 2026-12-22: "if a kid is staying home from school what
// does the routine do?"): one tap per kid, on Kids and in Calendar → Leaving
// for school. For that kid, today only, the wall screen skips their school
// morning, bus countdown and Home's chore reminders (api-server
// routes/homeToday.ts; components/kiosk/homeToday.ts on the screen). It turns
// itself off at midnight. Parents change it; everyone else sees who's home.

interface HomeTodayKid { id: string; name: string; color: string | null; home: boolean }
interface HomeTodayData { today: string; schoolDay: boolean; kids: HomeTodayKid[]; canEdit: boolean; ready: boolean }

const UNDO_MS = 8_000;
const firstName = (name: string) => name.trim().split(/\s+/)[0] ?? name;

function joinNames(names: string[]): string {
  if (names.length <= 1) return names[0] ?? "";
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

/**
 * `embedded`: inside the Leaving for school card (no card of its own).
 * `version`: bumped to read again.
 */
export function HomeTodaySwitch({ embedded = false, version = 0 }: { embedded?: boolean; version?: number }) {
  const [data, setData] = useState<HomeTodayData | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [undo, setUndo] = useState<{ id: string; home: boolean; name: string } | null>(null);
  const undoTimer = useRef<number | null>(null);

  const load = useCallback(async () => {
    try {
      const response = await fetch(`/api/home-today?timezone=${encodeURIComponent(getResolvedTimeZone())}`, { cache: "no-store" });
      if (response.ok) setData(await response.json() as HomeTodayData);
    } catch { /* the switch just doesn't show */ }
  }, []);
  useEffect(() => { void load(); }, [load, version]);
  useEffect(() => () => { if (undoTimer.current) window.clearTimeout(undoTimer.current); }, []);

  const change = async (kid: HomeTodayKid, home: boolean, offerUndo: boolean) => {
    setBusyId(kid.id); setError(null);
    try {
      const response = await fetch(`/api/home-today/${encodeURIComponent(kid.id)}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ home, timezone: getResolvedTimeZone() }),
      });
      const json = await response.json().catch(() => null) as (HomeTodayData & { error?: string }) | null;
      if (!response.ok || !json?.kids) throw new Error(json?.error ?? "Something went wrong. Try again.");
      setData(json);
      if (undoTimer.current) window.clearTimeout(undoTimer.current);
      if (offerUndo) {
        setUndo({ id: kid.id, home: !home, name: firstName(kid.name) });
        undoTimer.current = window.setTimeout(() => setUndo(null), UNDO_MS);
      } else {
        setUndo(null);
      }
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusyId(null);
    }
  };

  if (!data || !data.ready || data.kids.length === 0) return null;
  const home = data.kids.filter(kid => kid.home);
  // Only on school days, unless someone is already marked home (so it can be turned off).
  if (!data.schoolDay && home.length === 0) return null;
  // Someone without a parent's say: who's home, nothing to tap.
  if (!data.canEdit && home.length === 0) return null;

  const homeNames = home.map(kid => firstName(kid.name));
  const summary = home.length
    ? `${joinNames(homeNames)} ${home.length === 1 ? "is" : "are"} home today: the wall screen skips their school morning, bus countdown and chore reminders on Home. Turns off at midnight.`
    : "Someone home sick or skipping school? Tap them. Just for today: the wall screen skips their school morning, bus countdown and chore reminders on Home.";

  return (
    <section
      aria-label="Home from school today"
      className={embedded ? "space-y-2 border-t border-border pt-3" : `space-y-3 rounded-xl border p-4 ${home.length ? "border-amber-400/60 bg-amber-50/60 dark:bg-amber-500/10" : "border-border bg-card"}`}
    >
      <div className="flex items-center gap-2">
        <House className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
        <h2 className="min-w-0 flex-1 text-sm font-semibold">Home from school today</h2>
        {busyId && <Loader2 className="h-4 w-4 shrink-0 animate-spin text-muted-foreground" aria-label="Saving" />}
      </div>
      <div className="flex flex-wrap gap-2">
        {(data.canEdit ? data.kids : home).map(kid => {
          const name = firstName(kid.name);
          const content = (
            <>
              <PersonAvatar memberId={kid.id} name={kid.name} color={kid.color} className="h-7 w-7 text-xs" decorative />
              <span className="font-semibold">{name}</span>
              {kid.home && <span className="rounded-full bg-amber-200/80 px-2 py-0.5 text-[11px] font-bold text-amber-950 dark:bg-amber-400/25 dark:text-amber-100">Home</span>}
            </>
          );
          const look = `inline-flex min-h-11 items-center gap-2 rounded-full border px-2 pr-3 text-sm transition-colors ${kid.home ? "border-amber-500/70 bg-amber-100/70 text-foreground dark:border-amber-400/50 dark:bg-amber-500/15" : "border-border bg-background text-foreground"}`;
          return data.canEdit ? (
            <button
              key={kid.id}
              type="button"
              aria-pressed={kid.home}
              aria-label={`${name} home today`}
              disabled={busyId !== null}
              onClick={() => void change(kid, !kid.home, true)}
              className={`${look} hover:bg-muted disabled:opacity-60 ${kid.home ? "hover:bg-amber-100 dark:hover:bg-amber-500/25" : ""}`}
            >
              {content}
            </button>
          ) : (
            <span key={kid.id} className={look}>{content}</span>
          );
        })}
      </div>
      <p className="text-xs text-muted-foreground" aria-live="polite">{summary}</p>
      {undo && data.canEdit && (
        <div className="flex items-center gap-2 text-xs text-muted-foreground">
          {/* Turning one on is already said in the line above; turning one off isn't. */}
          {undo.home && <span>{undo.name} is going to school today.</span>}
          <Button
            type="button" size="sm" variant="ghost" className="h-8 px-2"
            disabled={busyId !== null}
            onClick={() => { const kid = data.kids.find(item => item.id === undo.id); if (kid) void change(kid, undo.home, false); }}
          >
            <Undo2 className="mr-1 h-3.5 w-3.5" aria-hidden="true" /> Undo
          </Button>
        </div>
      )}
      {error && <p role="alert" className="text-xs text-destructive">{error}</p>}
    </section>
  );
}
