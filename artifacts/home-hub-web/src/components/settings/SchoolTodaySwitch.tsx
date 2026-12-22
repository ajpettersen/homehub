import { useCallback, useEffect, useState } from "react";
import { CalendarOff, Clock, Loader2, Undo2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { getResolvedTimeZone } from "@/lib/dateOnly";
import { HomeTodaySwitch } from "@/components/kids/HomeTodaySwitch";

// Calendar → Leaving for school: one tap for a snow day or a late start
// (family survey, 2026-12-15). It writes today's special date on every
// departure that follows the school calendar (api-server routes/departures.ts,
// POST /api/departures/school-today), so the wall screen's bus countdown and
// School morning view follow it. "Back to normal" undoes it the same day and
// never touches a date a parent typed. Parents only; everyone sees the state.

type State = { kind: "normal" } | { kind: "off" } | { kind: "late"; delayMinutes: number | null };
interface SchoolToday {
  today: string;
  state: State;
  departures: Array<{ id: string; name: string; time: string; today: string | null }>;
  changed?: number;
  kept?: number;
}

const DELAYS = [
  { minutes: 60, label: "1 hour" },
  { minutes: 90, label: "1½ hours" },
  { minutes: 120, label: "2 hours" },
];

function timeLabel(time: string): string {
  const [hour, minute] = time.split(":").map(Number);
  return `${hour % 12 || 12}:${String(minute).padStart(2, "0")} ${hour < 12 ? "AM" : "PM"}`;
}

function delayLabel(minutes: number | null): string {
  if (!minutes) return "Late start";
  const hours = minutes / 60;
  return `${hours === 1.5 ? "1½" : hours}-hour late start`;
}

/** `version`: bumped when the departures change, to read again. `onChanged`: after a tap, so the list shows the new date. */
export function SchoolTodaySwitch({ canEdit, version, onChanged }: { canEdit: boolean; version: number; onChanged: () => void }) {
  const [data, setData] = useState<SchoolToday | null>(null);
  const [busy, setBusy] = useState(false);
  const [late, setLate] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const response = await fetch(`/api/departures/school-today?timezone=${encodeURIComponent(getResolvedTimeZone())}`, { cache: "no-store" });
      if (response.ok) setData(await response.json() as SchoolToday);
    } catch { /* the card just doesn't show */ }
  }, []);
  useEffect(() => { void load(); }, [load, version]);

  const change = async (body: { kind: "off" | "normal" } | { kind: "late"; delayMinutes: number }) => {
    setBusy(true); setError(null); setNote(null);
    try {
      const response = await fetch("/api/departures/school-today", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...body, timezone: getResolvedTimeZone() }),
      });
      const json = await response.json().catch(() => null) as (SchoolToday & { error?: string }) | null;
      if (!response.ok || !json) throw new Error(json?.error ?? "Something went wrong.");
      setData(json);
      setLate(false);
      onChanged();
      if (json.kept) setNote(`${json.kept} departure${json.kept === 1 ? " has" : "s have"} a time you typed for today, so ${json.kept === 1 ? "it was" : "they were"} left as is.`);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  // Nothing follows school today (a weekend, or no school-run departures): no card.
  if (!data || data.departures.length === 0) return null;
  const { state } = data;
  const running = data.departures.filter(item => item.today);
  const day = new Date(`${data.today}T12:00:00`).toLocaleDateString(undefined, { weekday: "long", month: "short", day: "numeric" });

  return (
    <div className={`space-y-3 rounded-xl border p-4 ${state.kind === "normal" ? "border-border" : "border-amber-400/60 bg-amber-50/60 dark:bg-amber-500/10"}`} aria-live="polite">
      <div className="flex flex-wrap items-start gap-3">
        <span className="min-w-0 flex-1">
          <span className="block text-sm font-semibold">
            {state.kind === "off" ? "No school today" : state.kind === "late" ? delayLabel(state.delayMinutes) : "Today, school as usual"}
          </span>
          <span className="block text-xs text-muted-foreground">
            {day} · {state.kind === "off"
              ? "the wall screen won't count down to the bus."
              : running.map(item => `${item.name} ${timeLabel(item.today!)}`).join(" · ") || "nothing leaves today"}
          </span>
        </span>
        {busy && <Loader2 className="h-4 w-4 shrink-0 animate-spin text-muted-foreground" aria-label="Saving" />}
      </div>
      {canEdit && (
        state.kind === "normal" ? (
          late ? (
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs font-semibold text-muted-foreground">How late?</span>
              {DELAYS.map(delay => (
                <Button key={delay.minutes} type="button" size="sm" variant="outline" disabled={busy} onClick={() => void change({ kind: "late", delayMinutes: delay.minutes })}>
                  {delay.label}
                </Button>
              ))}
              <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => setLate(false)}>Cancel</Button>
            </div>
          ) : (
            <div className="flex flex-wrap gap-2">
              <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => void change({ kind: "off" })}>
                <CalendarOff className="mr-1.5 h-4 w-4" aria-hidden="true" /> No school today
              </Button>
              <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => setLate(true)}>
                <Clock className="mr-1.5 h-4 w-4" aria-hidden="true" /> Late start
              </Button>
            </div>
          )
        ) : (
          <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => void change({ kind: "normal" })}>
            <Undo2 className="mr-1.5 h-4 w-4" aria-hidden="true" /> Back to normal
          </Button>
        )
      )}
      {state.kind === "normal" && canEdit && !late && (
        <p className="text-xs text-muted-foreground">For a snow day or a late start the school calendar doesn't have yet. Only today changes; you can undo it.</p>
      )}
      {note && <p className="text-xs text-muted-foreground">{note}</p>}
      {error && <p role="alert" className="text-xs text-destructive">{error}</p>}
      {/* One kid home (sick, an appointment): the others' school run stays. Not on a no-school day. */}
      {state.kind !== "off" && <HomeTodaySwitch embedded version={version} />}
    </div>
  );
}
