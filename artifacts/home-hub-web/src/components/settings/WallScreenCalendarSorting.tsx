import { useCallback, useEffect, useState } from "react";
import { Briefcase, Home, Loader2, RotateCcw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";

type EventKind = "family" | "work";
type SortedBy = "parent" | "calendar" | "ai" | "unsorted";
interface SortedEvent { key: string; title: string; start: string; allDay: boolean; calendar: string; kind: EventKind; by: SortedBy }
interface Sorting { familyOnly: boolean; events: SortedEvent[]; pending: string[]; errors: string[] }

const BY_TEXT: Record<SortedBy, string> = {
  parent: "you said so",
  calendar: "from the calendar's label",
  ai: "sorted by AI",
  unsorted: "not sorted yet (shown to be safe)",
};

function when(event: SortedEvent): string {
  if (event.allDay) {
    const date = new Date(`${event.start}T12:00:00`);
    return Number.isNaN(date.getTime()) ? event.start : date.toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" });
  }
  const date = new Date(event.start);
  return Number.isNaN(date.getTime()) ? event.start
    : date.toLocaleString(undefined, { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}

async function errorFrom(response: Response, fallback: string): Promise<string> {
  const body = await response.json().catch(() => null) as { error?: string } | null;
  return body?.error ?? fallback;
}

/**
 * Settings → Calendar & weather: "Wall screen shows family events only", and
 * how the next two weeks' events were sorted, with a tap to correct one.
 * `version` changes when calendars or their labels change, to reload.
 */
export function WallScreenCalendarSorting({ version }: { version: string }) {
  const [sorting, setSorting] = useState<Sorting | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const response = await fetch("/api/household/kiosk-calendar-sorting", { cache: "no-store" });
      if (!response.ok) throw new Error(await errorFrom(response, "Couldn't load how events were sorted."));
      setSorting(await response.json() as Sorting);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't load how events were sorted.");
    }
  }, []);
  useEffect(() => { void load(); }, [load, version]);

  const save = async (key: string, url: string, body: unknown, fallback: string) => {
    setBusy(key);
    setError(null);
    try {
      const response = await fetch(url, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      if (!response.ok) throw new Error(await errorFrom(response, fallback));
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : fallback);
    } finally {
      setBusy(null);
    }
  };

  const setFamilyOnly = (familyOnly: boolean) =>
    save("switch", "/api/household/kiosk-calendar-sorting", { familyOnly }, "Couldn't change that setting.");
  const correct = (event: SortedEvent, kind: EventKind | null) =>
    save(event.key, `/api/household/kiosk-calendar-sorting/events/${encodeURIComponent(event.key)}`, { kind }, "Couldn't save that.");

  if (!sorting) {
    return error
      ? <p role="alert" className="text-sm font-semibold text-destructive">{error}</p>
      : <p className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" /> Sorting this week's events…</p>;
  }

  const hidden = sorting.events.filter(event => event.kind === "work").length;
  return (
    <div className="space-y-3">
      <label className="flex items-start gap-4 rounded-xl border border-border p-4">
        <span className="flex-1 space-y-1">
          <span className="block text-sm font-semibold">Wall screen shows family events only</span>
          <span className="block text-xs text-muted-foreground">
            {sorting.familyOnly
              ? "On: work events are hidden on the wall screen and from voice. Anything not sorted yet still shows."
              : "Off: the wall screen shows every event from these calendars."}
          </span>
        </span>
        <Switch
          checked={sorting.familyOnly}
          disabled={busy !== null}
          aria-label="Wall screen shows family events only"
          onCheckedChange={value => void setFamilyOnly(value)}
        />
      </label>

      {sorting.events.length > 0 && (
        <div className="space-y-2">
          <p className="text-sm font-semibold">
            How the next two weeks were sorted
            <span className="ml-2 font-normal text-muted-foreground">{hidden} work, {sorting.events.length - hidden} family</span>
          </p>
          <ul className="max-h-96 divide-y divide-border overflow-y-auto rounded-xl border border-border">
            {sorting.events.map(event => {
              const other: EventKind = event.kind === "work" ? "family" : "work";
              return (
                <li key={event.key} className="flex items-center gap-3 px-4 py-2.5">
                  {event.kind === "work"
                    ? <Briefcase className="h-4 w-4 shrink-0 text-muted-foreground" aria-label="Work" />
                    : <Home className="h-4 w-4 shrink-0 text-primary" aria-label="Family" />}
                  <div className="min-w-0 flex-1">
                    <p className={`truncate text-sm font-semibold ${event.kind === "work" && sorting.familyOnly ? "text-muted-foreground line-through decoration-muted-foreground/40" : ""}`}>{event.title}</p>
                    <p className="truncate text-xs text-muted-foreground">
                      {event.kind === "work" ? "Work" : "Family"}, {BY_TEXT[event.by]} · {when(event)} · {event.calendar}
                    </p>
                  </div>
                  {event.by === "parent" && (
                    <Button type="button" variant="ghost" size="icon" aria-label={`Let AI sort "${event.title}" again`} title="Let AI sort it again"
                      onClick={() => void correct(event, null)} disabled={busy !== null}>
                      <RotateCcw className="h-4 w-4" />
                    </Button>
                  )}
                  <Button type="button" variant="outline" className="h-10 shrink-0" onClick={() => void correct(event, other)} disabled={busy !== null}>
                    {busy === event.key ? <Loader2 className="h-4 w-4 animate-spin" /> : other === "family" ? "This is family" : "This is work"}
                  </Button>
                </li>
              );
            })}
          </ul>
          <p className="text-xs text-muted-foreground">
            A correction covers every event with that name on that calendar, and always wins. The AI sees only titles and times,
            never the calendar links.
          </p>
        </div>
      )}
      {sorting.pending.length > 0 && <p className="text-xs text-muted-foreground">Still downloading: {sorting.pending.join(", ")}. Check back in a minute.</p>}
      {error && <p role="alert" className="text-sm font-semibold text-destructive">{error}</p>}
    </div>
  );
}
