import { useCallback, useEffect, useState } from "react";
import { Loader2, RotateCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { getResolvedTimeZone } from "@/lib/dateOnly";

interface Rotation {
  /** False before the database update (migration 0129): nothing can be saved yet. */
  ready: boolean;
  cycle: number;
  /** Today's day and where it came from: a school calendar's "Day 3" event, or counted from your anchor. */
  today: { day: number; source: "calendar" | "count" } | null;
  anchor: { date: string; day: number } | null;
}

async function errorFrom(response: Response, fallback: string): Promise<string> {
  const body = await response.json().catch(() => null) as { error?: string } | null;
  return body?.error ?? fallback;
}

/**
 * Settings → Calendars & weather → School → Rotation day: the elementary "Day 1" to "Day 6" shown on the wall
 * screen's School morning view and School today card. A school calendar with "Day 3" events wins; otherwise a
 * parent says what today is once and HomeHub counts school days on from there (skipping weekends and the school
 * calendar's days off).
 */
export function SchoolRotationSection() {
  const [data, setData] = useState<Rotation | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const [busy, setBusy] = useState<number | "clear" | null>(null);

  const load = useCallback(async () => {
    try {
      const response = await fetch(`/api/household/school-rotation?timezone=${encodeURIComponent(getResolvedTimeZone())}`, { cache: "no-store" });
      if (!response.ok) throw new Error(await errorFrom(response, "Couldn't load the rotation day."));
      setData(await response.json() as Rotation);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't load the rotation day.");
    }
  }, []);
  useEffect(() => { void load(); }, [load]);

  const save = async (day: number | null) => {
    setBusy(day ?? "clear");
    setError(null);
    setSaved(null);
    try {
      const response = await fetch("/api/household/school-rotation", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ day, timezone: getResolvedTimeZone() }),
      });
      if (!response.ok) throw new Error(await errorFrom(response, "Couldn't save that."));
      setSaved(day === null ? "Stopped counting." : `Saved. Today is Day ${day}; HomeHub counts on from here.`);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't save that.");
    } finally {
      setBusy(null);
    }
  };

  if (!data) {
    return error
      ? <p role="alert" className="text-sm font-semibold text-destructive">{error}</p>
      : <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />;
  }

  const fromCalendar = data.today?.source === "calendar";
  return (
    <div className="space-y-3">
      <p className="text-sm text-muted-foreground">
        The elementary "Day 1" to "Day {data.cycle}" shows on the wall screen's School morning and School today card.
        If a school calendar above has "Day 3"-style events, HomeHub reads it from there. Otherwise, tap what today is
        once and HomeHub counts school days on from here, skipping weekends and the school calendar's days off.
      </p>
      <p className="flex items-center gap-2 text-sm font-semibold">
        <RotateCw className="h-4 w-4 text-primary" aria-hidden="true" />
        {data.today ? `Today is Day ${data.today.day}${fromCalendar ? " (from the school calendar)" : " (counted)"}` : "No rotation day today"}
      </p>
      {!data.ready ? (
        <p className="text-sm text-muted-foreground">This isn't switched on yet: the database needs an update first.</p>
      ) : (
        <div className="space-y-2">
          <p className="text-sm">{fromCalendar ? "If the calendar is ever wrong, today is:" : "Today is:"}</p>
          <div className="flex flex-wrap gap-2" role="group" aria-label="Today's rotation day">
            {Array.from({ length: data.cycle }, (_, i) => i + 1).map(day => (
              <Button key={day} type="button" variant={data.anchor && data.today?.source === "count" && data.today.day === day ? "default" : "outline"}
                className="h-11 min-w-16" disabled={busy !== null} onClick={() => void save(day)}>
                {busy === day ? <Loader2 className="h-4 w-4 animate-spin" /> : `Day ${day}`}
              </Button>
            ))}
            {data.anchor && (
              <Button type="button" variant="ghost" className="h-11" disabled={busy !== null} onClick={() => void save(null)}>
                {busy === "clear" ? <Loader2 className="h-4 w-4 animate-spin" /> : "Stop counting"}
              </Button>
            )}
          </div>
          <p className="text-xs text-muted-foreground">A snow day the school calendar doesn't list will put the count off by one: tap the right day again that morning.</p>
        </div>
      )}
      {error && <p role="alert" className="text-sm font-semibold text-destructive">{error}</p>}
      {saved && <p role="status" className="text-sm font-semibold text-emerald-700 dark:text-emerald-400">{saved}</p>}
    </div>
  );
}
