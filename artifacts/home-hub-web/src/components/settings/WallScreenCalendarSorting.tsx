import { useCallback, useEffect, useState } from "react";
import { Briefcase, Home, Loader2, RotateCcw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { NativeSelect } from "@/components/ui/native-select";
import { personColor, personStyle } from "@/lib/personColors";
import { useHouseholdTheme } from "@/hooks/useHouseholdTheme";
import { getResolvedTimeZone } from "@/lib/dateOnly";

type EventKind = "family" | "work";
type SortedBy = "parent" | "calendar" | "ai" | "title" | "unsorted";
type PeopleBy = "parent" | "ai" | "name" | "calendar" | "none";
/** Stands for the whole family in `people` (the server's FAMILY_ID). */
const FAMILY_ID = 0;
interface SortedEvent {
  key: string; title: string; start: string; allDay: boolean; calendar: string; kind: EventKind; by: SortedBy;
  /** Who it's for (missing from older servers). */
  seriesKey?: string; people?: number[]; peopleBy?: PeopleBy;
  /** A parent's travel time for the series ("Leave by 3:40" on the wall screen) and "count down to this". */
  travelMinutes?: number | null; countDown?: boolean;
}
/** Travel times a parent can pick; 0 = none, so the wall screen never guesses. */
const TRAVEL_CHOICES = [0, 5, 10, 15, 20, 25, 30, 40, 45, 60, 75, 90, 120];

interface Person { id: number; name: string; color: string; initials: string }
interface Sorting { familyOnly: boolean; events: SortedEvent[]; pending: string[]; errors: string[]; people?: Person[]; familyColor?: string }

const PEOPLE_BY_TEXT: Record<PeopleBy, string> = {
  parent: "you chose",
  ai: "picked by AI",
  name: "from the name in it",
  calendar: "from the calendar's name",
  none: "nobody in particular",
};

const BY_TEXT: Record<SortedBy, string> = {
  parent: "you said so",
  calendar: "from the calendar's label",
  ai: "sorted by AI",
  title: "the title says work",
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
  const { theme } = useHouseholdTheme();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      // The household's own day decides which of today's all-day events are still listed.
      const response = await fetch(`/api/household/kiosk-calendar-sorting?${new URLSearchParams({ timezone: getResolvedTimeZone() })}`, { cache: "no-store" });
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
  const setPeople = (event: SortedEvent, memberIds: number[] | null) =>
    save(`people-${event.seriesKey}`, `/api/household/kiosk-calendar-people/${encodeURIComponent(event.seriesKey ?? "")}`, { memberIds }, "Couldn't save who that's for.");
  // Family is a choice of its own: picking it replaces the people, picking a person replaces it.
  // The first person picked is the main one (their colour on the calendar).
  const togglePerson = (event: SortedEvent, id: number) => {
    const current = (event.people ?? []).filter(other => other !== FAMILY_ID);
    if (id === FAMILY_ID) return setPeople(event, (event.people ?? []).includes(FAMILY_ID) ? [] : [FAMILY_ID]);
    return setPeople(event, current.includes(id) ? current.filter(other => other !== id) : [...current, id]);
  };
  // Travel time and countdown are one series setting; each change sends both.
  const setSeries = (event: SortedEvent, change: { travelMinutes?: number | null; countDown?: boolean }) =>
    save(`series-${event.seriesKey}`, `/api/household/kiosk-calendar-series/${encodeURIComponent(event.seriesKey ?? "")}`,
      { travelMinutes: event.travelMinutes ?? null, countDown: event.countDown ?? false, ...change }, "Couldn't save that.");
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
              ? "On (the default): work events are hidden on the wall screen, the app's calendar and from voice. Tap one below to show it after all."
              : "Off: the wall screen and the app's calendar show every event from these calendars."}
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
          <p className="text-xs text-muted-foreground">
            Your corrections teach future sorting: HomeHub keeps the titles of events you correct (only those, for up to 90 days) to show the AI as examples. "Let AI sort it again" forgets one at once.
          </p>
          <ul className="max-h-96 divide-y divide-border overflow-y-auto rounded-xl border border-border">
            {sorting.events.map(event => {
              const other: EventKind = event.kind === "work" ? "family" : "work";
              return (
                <li key={event.key} className="flex flex-wrap items-center gap-x-3 gap-y-2 px-4 py-2.5">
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
                  {event.kind === "family" && event.seriesKey && (sorting.people?.length ?? 0) > 0 && (
                    <div className="flex basis-full flex-wrap items-center gap-1.5 pl-7" role="group" aria-label={`Who "${event.title}" is for`}>
                      <span className="mr-1 text-xs text-muted-foreground">For:</span>
                      {[{ id: FAMILY_ID, name: "Family", color: sorting.familyColor ?? theme.family.hex, initials: "F" }, ...sorting.people!].map(person => {
                        const on = (event.people ?? []).includes(person.id);
                        return (
                          <button
                            key={person.id}
                            type="button"
                            aria-pressed={on}
                            disabled={busy !== null}
                            onClick={() => void togglePerson(event, person.id)}
                            className={`h-8 rounded-full border-2 px-3 text-xs font-bold transition-opacity ${on ? "border-transparent" : "bg-transparent text-muted-foreground opacity-80 hover:opacity-100"}`}
                            style={on ? personStyle(person.color) : { borderColor: personColor(person.color) }}
                          >
                            {person.name}
                          </button>
                        );
                      })}
                      <span className="ml-1 text-xs text-muted-foreground">{PEOPLE_BY_TEXT[event.peopleBy ?? "none"]}</span>
                      {event.peopleBy === "parent" && (
                        <Button type="button" variant="ghost" size="icon" className="h-8 w-8" aria-label={`Let AI pick who "${event.title}" is for`} title="Let AI pick again"
                          onClick={() => void setPeople(event, null)} disabled={busy !== null}>
                          <RotateCcw className="h-3.5 w-3.5" />
                        </Button>
                      )}
                      {busy === `people-${event.seriesKey}` && <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />}
                    </div>
                  )}
                  {event.kind === "family" && event.seriesKey && (
                    <div className="flex basis-full flex-wrap items-center gap-x-4 gap-y-2 pl-7 text-xs text-muted-foreground">
                      <label className="flex items-center gap-2">
                        Travel time
                        <NativeSelect
                          size="sm"
                          className="md:text-xs"
                          value={event.travelMinutes ?? 0}
                          disabled={busy !== null}
                          aria-label={`Travel time to "${event.title}"`}
                          onChange={change => void setSeries(event, { travelMinutes: Number(change.target.value) || null })}
                        >
                          {TRAVEL_CHOICES.map(minutes => <option key={minutes} value={minutes}>{minutes ? `${minutes} min` : "None"}</option>)}
                        </NativeSelect>
                      </label>
                      <label className="flex items-center gap-2">
                        <input
                          type="checkbox"
                          className="h-4 w-4"
                          checked={event.countDown ?? false}
                          disabled={busy !== null}
                          onChange={change => void setSeries(event, { countDown: change.target.checked })}
                        />
                        Count down to this
                      </label>
                      {busy === `series-${event.seriesKey}` && <Loader2 className="h-4 w-4 animate-spin" />}
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
          <p className="text-xs text-muted-foreground">
            With a travel time, the wall screen shows "Leave by" for that event, every time it repeats.
            A correction covers every event with that name on that calendar, and always wins. Who an event is for covers every
            time it repeats, and sticks when it's edited. The AI sees titles, times, a short piece of the description and
            attendees' names, never the calendar links or email addresses.
          </p>
        </div>
      )}
      {sorting.pending.length > 0 && <p className="text-xs text-muted-foreground">Still downloading: {sorting.pending.join(", ")}. Check back in a minute.</p>}
      {error && <p role="alert" className="text-sm font-semibold text-destructive">{error}</p>}
    </div>
  );
}
