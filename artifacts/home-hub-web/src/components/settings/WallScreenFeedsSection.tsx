import { useCallback, useEffect, useState } from "react";
import { CalendarDays, CloudSun, Loader2, MapPin, Plus, Search, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { WallScreenCalendarSorting } from "./WallScreenCalendarSorting";
import { connectionsChanged } from "@/lib/connectionHealth";

// "games": a team's schedule, read only for the game-time chant (api-server lib/gameChant.ts), never shown.
type CalendarKind = "family" | "work" | "mixed" | "games";
const KIND_OPTIONS: Array<{ value: CalendarKind; label: string }> = [
  { value: "family", label: "Family" },
  { value: "work", label: "Work" },
  { value: "mixed", label: "Mixed: let AI decide" },
  { value: "games", label: "Game schedule" },
];

interface Feeds {
  calendars: Array<{ label: string; host: string; kind: CalendarKind }>;
  calendarsFromEnv: boolean;
  location: { name: string } | null;
  locationFromEnv: boolean;
  maxCalendars: number;
}
interface Place { name: string; latitude: number; longitude: number }

async function errorFrom(response: Response, fallback: string): Promise<string> {
  const body = await response.json().catch(() => null) as { error?: string } | null;
  return body?.error ?? fallback;
}

/** Settings → Calendar & weather: which calendars the wall screen shows, and where its weather is for. */
export function WallScreenFeedsSection({ part }: { part: "calendars" | "weather" }) {
  const [feeds, setFeeds] = useState<Feeds | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const [label, setLabel] = useState("");
  const [url, setUrl] = useState("");
  const [kind, setKind] = useState<CalendarKind>("mixed");
  const [query, setQuery] = useState("");
  const [places, setPlaces] = useState<Place[] | null>(null);

  const load = useCallback(async () => {
    try {
      const response = await fetch("/api/household/kiosk-feeds", { cache: "no-store" });
      if (!response.ok) throw new Error(await errorFrom(response, "Couldn't load the wall screen's settings."));
      setFeeds(await response.json() as Feeds);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't load the wall screen's settings.");
    }
  }, []);
  useEffect(() => { void load(); }, [load]);

  const run = async (key: string, action: () => Promise<Response>, fallback: string, after?: () => void) => {
    setBusy(key);
    setError(null);
    try {
      const response = await action();
      if (!response.ok) throw new Error(await errorFrom(response, fallback));
      after?.();
      await load();
      connectionsChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : fallback);
    } finally {
      setBusy(null);
    }
  };

  const addCalendar = () => run("add", () => fetch("/api/household/kiosk-calendars", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ label, url, kind }),
  }), "Couldn't add that calendar.", () => { setLabel(""); setUrl(""); setKind("mixed"); });

  const setCalendarKind = (index: number, value: CalendarKind) => run(`kind-${index}`, () => fetch(`/api/household/kiosk-calendars/${index}/kind`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ kind: value }),
  }), "Couldn't change that calendar's label.");

  const removeCalendar = (index: number, name: string) => {
    if (!window.confirm(`Take "${name}" off the wall screen?`)) return;
    void run(`remove-${index}`, () => fetch(`/api/household/kiosk-calendars/${index}`, { method: "DELETE" }), "Couldn't remove that calendar.");
  };

  const search = async () => {
    setBusy("search");
    setError(null);
    try {
      const response = await fetch(`/api/household/kiosk-places?q=${encodeURIComponent(query)}`);
      if (!response.ok) throw new Error(await errorFrom(response, "Couldn't search for places."));
      setPlaces((await response.json() as { places: Place[] }).places);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't search for places.");
    } finally {
      setBusy(null);
    }
  };

  const choosePlace = (place: Place) => run("place", () => fetch("/api/household/kiosk-location", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(place),
  }), "Couldn't save that place.", () => { setPlaces(null); setQuery(""); });

  const clearPlace = () => run("clear", () => fetch("/api/household/kiosk-location", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ clear: true }),
  }), "Couldn't turn the weather off.");

  if (!feeds) {
    return error
      ? <p role="alert" className="text-sm font-semibold text-destructive">{error}</p>
      : <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />;
  }

  if (part === "weather") {
    return (
      <div className="space-y-4">
        <div className="flex flex-wrap items-center gap-3 rounded-xl bg-muted/40 px-4 py-3">
          <CloudSun className="h-5 w-5 text-primary" />
          <span className="flex-1 text-sm">
            {feeds.location ? <>Weather for <strong>{feeds.location.name}</strong></> : "No weather yet."}
          </span>
          {feeds.location && !feeds.locationFromEnv && (
            <Button type="button" variant="ghost" size="sm" onClick={() => void clearPlace()} disabled={busy !== null}>Turn off</Button>
          )}
        </div>
        <form className="flex gap-2" onSubmit={event => { event.preventDefault(); void search(); }}>
          <Input value={query} onChange={event => setQuery(event.target.value)} placeholder="Town or zip code" aria-label="Town or zip code" className="h-11" />
          <Button type="submit" className="h-11" disabled={busy !== null || query.trim().length < 2}>
            {busy === "search" ? <Loader2 className="h-4 w-4 animate-spin" /> : <Search className="h-4 w-4" />}
            <span className="ml-2">Find</span>
          </Button>
        </form>
        {places && (places.length === 0
          ? <p className="text-sm text-muted-foreground">No places found. Try the town's name with its state.</p>
          : (
            <div className="grid gap-2">
              {places.map(place => (
                <button
                  key={`${place.latitude},${place.longitude},${place.name}`}
                  type="button"
                  onClick={() => void choosePlace(place)}
                  disabled={busy !== null}
                  className="flex min-h-12 items-center gap-3 rounded-xl border border-border px-4 text-left text-sm font-semibold transition-colors hover:border-primary/50 hover:bg-primary/5"
                >
                  <MapPin className="h-4 w-4 shrink-0 text-primary" /> {place.name}
                </button>
              ))}
            </div>
          ))}
        {error && <p role="alert" className="text-sm font-semibold text-destructive">{error}</p>}
        <p className="text-xs text-muted-foreground">Only the town's rough location is saved, to about a kilometre. The forecast comes from Open-Meteo.</p>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <p className="text-sm text-muted-foreground">
        Add each calendar the family should see, and label it Family, Work, or Mixed if it has both (the AI sorts those
        event by event). For a Google calendar, open Google Calendar
        on a computer → Settings → the calendar → <strong>Integrate calendar</strong> → copy <strong>Secret address in iCal format</strong>.
        Team and school sites usually have a "Subscribe" or "Sync to calendar" link; copy that.
      </p>
      <p className="text-xs text-muted-foreground">
        For a team's schedule (like one from Calendar Labs), pick <strong>Game schedule</strong>: its games never show anywhere, and the wall screen only uses them to chant before your teams play.
      </p>

      {feeds.calendarsFromEnv && (
        <p className="rounded-xl bg-amber-500/10 px-4 py-3 text-sm text-amber-800 dark:text-amber-300">
          These calendars come from Railway's KIOSK_CALENDAR_ICS_URLS. Adding one here replaces that list.
        </p>
      )}

      {feeds.calendars.length > 0 ? (
        <ul className="divide-y divide-border rounded-xl border border-border">
          {feeds.calendars.map((calendar, index) => (
            <li key={`${calendar.label}-${index}`} className="flex items-center gap-3 px-4 py-3">
              <CalendarDays className="h-5 w-5 shrink-0 text-primary" />
              <div className="min-w-0 flex-1">
                <p className="truncate font-semibold">{calendar.label}</p>
                <p className="truncate text-xs text-muted-foreground">{calendar.host}</p>
              </div>
              {!feeds.calendarsFromEnv && (
                <NativeSelect
                  className="max-w-[9.5rem] sm:max-w-none"
                  value={calendar.kind}
                  aria-label={`What ${calendar.label} has`}
                  disabled={busy !== null}
                  onChange={event => void setCalendarKind(index, event.target.value as CalendarKind)}
                >
                  {KIND_OPTIONS.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
                </NativeSelect>
              )}
              {!feeds.calendarsFromEnv && (
                <Button type="button" variant="ghost" size="icon" aria-label={`Remove ${calendar.label}`} onClick={() => removeCalendar(index, calendar.label)} disabled={busy !== null}>
                  {busy === `remove-${index}` ? <Loader2 className="h-4 w-4 animate-spin" /> : <Trash2 className="h-4 w-4" />}
                </Button>
              )}
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-sm text-muted-foreground">No calendars on the wall screen yet.</p>
      )}

      {feeds.calendars.length < feeds.maxCalendars || feeds.calendarsFromEnv ? (
        <form className="grid gap-2 rounded-xl border border-dashed border-border p-4" onSubmit={event => { event.preventDefault(); void addCalendar(); }}>
          <Input value={label} onChange={event => setLabel(event.target.value)} placeholder="Name, like Family or Soccer" aria-label="Calendar name" maxLength={40} className="h-11" />
          <Input value={url} onChange={event => setUrl(event.target.value)} placeholder="https://… or webcal://…" aria-label="Calendar link" className="h-11" autoComplete="off" spellCheck={false} />
          <NativeSelect className="w-full" value={kind} aria-label="What this calendar has" onChange={event => setKind(event.target.value as CalendarKind)}>
            {KIND_OPTIONS.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
          </NativeSelect>
          <Button type="submit" className="h-11 justify-self-start" disabled={busy !== null || !label.trim() || !url.trim()}>
            {busy === "add" ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Plus className="mr-2 h-4 w-4" />}
            {busy === "add" ? "Checking the calendar…" : "Add calendar"}
          </Button>
        </form>
      ) : (
        <p className="text-sm text-muted-foreground">That's the most the wall screen shows ({feeds.maxCalendars}).</p>
      )}
      {error && <p role="alert" className="text-sm font-semibold text-destructive">{error}</p>}
      <p className="text-xs text-muted-foreground">Links are stored encrypted and never shown again; the wall screen refreshes them every 10 minutes.</p>
      {feeds.calendars.length > 0 && (
        <WallScreenCalendarSorting version={feeds.calendars.map(calendar => `${calendar.label}:${calendar.kind}`).join("|")} />
      )}
    </div>
  );
}
