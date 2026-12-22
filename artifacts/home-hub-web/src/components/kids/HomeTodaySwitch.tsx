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
  const summary = !data.schoolDay
    ? "No school today, so the wall screen ignores this. It clears at midnight."
    : home.length
      ? `${joinNames(homeNames)} ${home.length === 1 ? "is" : "are"} home today: the wall screen skips their school morning, bus and chore reminders until midnight.`
      : "Just for today: the wall screen skips their school morning, bus and chore reminders.";

  // Layout (app-ui-designer, PR #284): the title and its line read first, the chips after, side by
  // side from 1024 px so the card stays short above Kids' tabs. Nothing appears or leaves under the
  // chips: Undo sits in the title row and "going to school" leads the line, so the tabs below never
  // jump, and a chip keeps its width when it turns on (a house badge, not a word), so a row of
  // kids never re-wraps under a finger.
  return (
    <section
      aria-label="Home from school today"
      className={embedded
        ? "space-y-3 border-t border-border pt-3"
        : `flex flex-col gap-3 rounded-xl border p-3 sm:p-4 lg:flex-row lg:items-center lg:gap-6 ${home.length ? "border-amber-400/60 bg-amber-50/60 dark:bg-amber-500/10" : "border-border bg-card"}`}
    >
      <div className={embedded ? "space-y-1.5" : "min-w-0 space-y-1.5 lg:min-w-64 lg:flex-1"}>
        <div className="flex items-center gap-2">
          <House className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
          <h2 className="min-w-0 flex-1 text-sm font-semibold">Home from school today</h2>
          {busyId && <Loader2 className="h-4 w-4 shrink-0 animate-spin text-muted-foreground" aria-label="Saving" />}
          {undo && data.canEdit && (
            // 44 px to tap on a phone without making the title row taller (the negative margin).
            <Button
              type="button" variant="ghost"
              className="-my-3 h-11 shrink-0 rounded-full px-3 text-xs font-semibold text-muted-foreground hover:text-foreground sm:-my-1.5 sm:h-8"
              disabled={busyId !== null}
              // `undo.home` is what Undo puts back, so true means the last tap sent them to school.
              aria-label={undo.home ? `Undo: ${undo.name} going to school` : `Undo: ${undo.name} home today`}
              onClick={() => { const kid = data.kids.find(item => item.id === undo.id); if (kid) void change(kid, undo.home, false); }}
            >
              <Undo2 className="mr-1 h-3.5 w-3.5" aria-hidden="true" /> Undo
            </Button>
          )}
        </div>
        <p className="text-xs text-muted-foreground" aria-live="polite">
          {/* Turning one on is already said in the line itself; turning one off isn't. */}
          {undo?.home && data.canEdit && <span className="font-semibold text-foreground">{undo.name} is going to school today. </span>}
          {summary}
        </p>
        {error && <p role="alert" className="text-xs text-destructive">{error}</p>}
      </div>
      <div className={embedded ? "flex flex-wrap gap-2" : "flex flex-wrap gap-2 lg:max-w-[60%]"}>
        {(data.canEdit ? data.kids : home).map(kid => {
          const name = firstName(kid.name);
          const avatar = (
            <span className="relative shrink-0">
              <PersonAvatar memberId={kid.id} name={kid.name} color={kid.color} className="h-7 w-7 text-xs" decorative />
              {kid.home && (
                <span className="absolute -bottom-1 -right-1 grid h-4 w-4 place-items-center rounded-full bg-amber-600 text-white ring-2 ring-card dark:bg-amber-400 dark:text-amber-950" aria-hidden="true">
                  <House className="h-2.5 w-2.5" strokeWidth={3} />
                </span>
              )}
            </span>
          );
          if (!data.canEdit) {
            // Nothing to tap here: no pill border, so it doesn't look like a button.
            return (
              <span key={kid.id} className="inline-flex items-center gap-2 py-1 pr-2 text-sm">
                {avatar}
                <span className="font-semibold">{name}</span>
              </span>
            );
          }
          return (
            <button
              key={kid.id}
              type="button"
              aria-pressed={kid.home}
              aria-label={`${name} home today`}
              disabled={busyId !== null}
              onClick={() => void change(kid, !kid.home, true)}
              className={`inline-flex min-h-11 items-center gap-2 rounded-full border pl-2 pr-3.5 text-sm text-foreground transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-card disabled:cursor-default ${busyId === kid.id ? "opacity-60" : ""} ${kid.home
                ? "border-amber-500/70 bg-amber-100/80 hover:bg-amber-100 dark:border-amber-400/50 dark:bg-amber-500/15 dark:hover:bg-amber-500/25"
                : "border-border bg-background hover:bg-muted"}`}
            >
              {avatar}
              <span className="font-semibold">{name}</span>
            </button>
          );
        })}
      </div>
    </section>
  );
}
