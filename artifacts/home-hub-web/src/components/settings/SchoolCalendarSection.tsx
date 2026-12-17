import { useCallback, useEffect, useState } from "react";
import { AlertTriangle, GraduationCap, Loader2, Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { getResolvedTimeZone } from "@/lib/dateOnly";

interface DayRange { kind: "off" | "late" | "early"; from: string; to: string; time: string | null; delayMinutes: number | null }
interface SchoolCalendar { id: string; label: string; host: string; readAt: string | null; problem: string | null; days: DayRange[] | null; rotationDays?: number }
interface Departure { id: number; name: string; follows: boolean; byName: boolean }
interface SchoolCalendars { ready: boolean; maxCalendars: number; calendars: SchoolCalendar[]; departures: Departure[] }

async function errorFrom(response: Response, fallback: string): Promise<string> {
  const body = await response.json().catch(() => null) as { error?: string } | null;
  return body?.error ?? fallback;
}

const shortDate = (date: string) => new Date(`${date}T12:00:00Z`).toLocaleDateString(undefined, { month: "short", day: "numeric", timeZone: "UTC" });
const dateSpan = (range: DayRange) => range.from === range.to ? shortDate(range.from) : `${shortDate(range.from)} – ${shortDate(range.to)}`;

function clock(time: string): string {
  const [hours, minutes] = time.split(":").map(Number);
  return `${hours % 12 || 12}:${String(minutes).padStart(2, "0")} ${hours < 12 ? "AM" : "PM"}`;
}

function detail(range: DayRange): string {
  if (range.kind === "late" && range.delayMinutes) return ` (${range.delayMinutes % 60 === 0 ? `${range.delayMinutes / 60} hr` : `${range.delayMinutes} min`})`;
  return range.time ? ` (${clock(range.time)})` : "";
}

const KIND_LABEL: Record<DayRange["kind"], string> = { off: "No school", late: "Late start", early: "Early release" };

/** What HomeHub understood, one line per kind: "No school: Dec 21 – Jan 1, Jan 18, Feb 15". */
function DaysPreview({ days }: { days: DayRange[] }) {
  if (days.length === 0) {
    return <p className="text-sm text-muted-foreground">No days off, late starts or early releases found in the coming year. If the school has some, this may not be the school's own calendar.</p>;
  }
  return (
    <dl className="space-y-1.5 text-sm">
      {(["off", "late", "early"] as const).map(kind => {
        const ranges = days.filter(range => range.kind === kind);
        if (ranges.length === 0) return null;
        return (
          <div key={kind}>
            <dt className="inline font-semibold">{KIND_LABEL[kind]}: </dt>
            <dd className="inline text-muted-foreground">{ranges.map(range => `${dateSpan(range)}${detail(range)}`).join(", ")}</dd>
          </div>
        );
      })}
    </dl>
  );
}

/**
 * Settings → Calendar & weather → School calendar. The school's own calendar
 * decides which days have no school (breakfast, recess weather, what to wear and
 * the bus countdown then skip them); it's never shown on the wall screen.
 * Links are never sent back here: only a name, the site and what was found.
 */
export function SchoolCalendarSection() {
  const [data, setData] = useState<SchoolCalendars | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [label, setLabel] = useState("");
  const [url, setUrl] = useState("");

  const load = useCallback(async () => {
    try {
      const response = await fetch(`/api/household/school-calendars?timezone=${encodeURIComponent(getResolvedTimeZone())}`, { cache: "no-store" });
      if (!response.ok) throw new Error(await errorFrom(response, "Couldn't load the school calendar."));
      setData(await response.json() as SchoolCalendars);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't load the school calendar.");
    }
  }, []);
  useEffect(() => { void load(); }, [load]);

  const run = async (key: string, action: () => Promise<Response>, fallback: string, after?: (response: Response) => Promise<void> | void) => {
    setBusy(key);
    setError(null);
    setSaved(null);
    try {
      const response = await action();
      if (!response.ok) throw new Error(await errorFrom(response, fallback));
      await after?.(response);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : fallback);
    } finally {
      setBusy(null);
    }
  };

  const add = () => run("add", () => fetch("/api/household/school-calendars", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ label, url, timezone: getResolvedTimeZone() }),
  }), "Couldn't add that calendar.", async response => {
    const body = await response.json().catch(() => null) as { days?: DayRange[]; rotationDays?: number } | null;
    setLabel("");
    setUrl("");
    const off = (body?.days ?? []).filter(range => range.kind === "off").length;
    setSaved(off === 0 && (body?.rotationDays ?? 0) > 0 ? "Added. It has rotation days (\"Day 1\" to \"Day 6\"), which the wall screen will show." : off > 0 ? "Added. Check the days below: if one's missing, it won't be skipped." : "Added, but it has no days off in the coming year. Check it's the school's own calendar.");
  });

  const remove = (calendar: SchoolCalendar) => {
    if (!window.confirm(`Stop using ${calendar.label}'s school calendar?`)) return;
    void run(`remove-${calendar.id}`, () => fetch(`/api/household/school-calendars/${encodeURIComponent(calendar.id)}`, { method: "DELETE" }), "Couldn't remove that calendar.");
  };

  const setFollows = (departure: Departure, follows: boolean) => run(`departure-${departure.id}`, () => fetch(`/api/household/school-calendars/departures/${departure.id}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ follows }),
  }), "Couldn't save that.");

  if (!data) {
    return error
      ? <p role="alert" className="text-sm font-semibold text-destructive">{error}</p>
      : <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />;
  }

  return (
    <div className="space-y-4">
      <p className="text-sm text-muted-foreground">
        Add the school's calendar so HomeHub knows the days with no school, late starts and early releases. School
        breakfast, recess weather, what to wear and the bus countdown then skip days off. Only a rotation day ("Day 3") from it is shown on the wall screen.
      </p>
      <details className="rounded-xl bg-muted/40 px-4 py-3 text-sm">
        <summary className="cursor-pointer font-semibold">Where to find the link</summary>
        <div className="mt-2 space-y-1.5 text-muted-foreground">
          <p>Open the district's or school's calendar page and look for <strong>Subscribe</strong>, <strong>iCal</strong>, <strong>Export</strong> or <strong>Add to calendar</strong>. Copy that link (right-click → Copy link); it usually ends in <strong>.ics</strong> or starts with <strong>webcal://</strong>.</p>
          <p>Finalsite and Edlio sites: the Subscribe or "iCal feed" button on the calendar. Blackboard / SchoolMessenger: the calendar's "Subscribe" or RSS/iCal icon. A Google Calendar: "Public address in iCal format".</p>
          <p>The address bar of the calendar web page won't work: HomeHub needs the calendar file, not the page.</p>
        </div>
      </details>

      {data.calendars.length > 0 && (
        <ul className="space-y-3">
          {data.calendars.map(calendar => (
            <li key={calendar.id} className="space-y-2 rounded-xl border border-border px-4 py-3">
              <div className="flex items-center gap-3">
                <GraduationCap className="h-5 w-5 shrink-0 text-primary" />
                <div className="min-w-0 flex-1">
                  <p className="truncate font-semibold">{calendar.label}</p>
                  <p className="truncate text-xs text-muted-foreground">
                    {calendar.host}{calendar.readAt ? ` · read ${new Date(calendar.readAt).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}` : ""}
                  </p>
                </div>
                <Button type="button" variant="ghost" size="icon" aria-label={`Remove ${calendar.label}`} onClick={() => remove(calendar)} disabled={busy !== null}>
                  {busy === `remove-${calendar.id}` ? <Loader2 className="h-4 w-4 animate-spin" /> : <Trash2 className="h-4 w-4" />}
                </Button>
              </div>
              {calendar.problem && (
                <p className="flex gap-2 text-sm text-amber-700 dark:text-amber-400">
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                  <span>{calendar.problem}{calendar.days ? " Using the last copy HomeHub read." : ""}</span>
                </p>
              )}
              {calendar.days ? <DaysPreview days={calendar.days} /> : !calendar.problem && <p className="text-sm text-muted-foreground">Not read yet.</p>}
              {(calendar.rotationDays ?? 0) > 0 && <p className="text-sm text-muted-foreground">Has rotation days ("Day 1" to "Day 6"): the wall screen uses them.</p>}
            </li>
          ))}
        </ul>
      )}

      {!data.ready ? (
        <p className="text-sm text-muted-foreground">School calendars aren't switched on yet: the database needs an update first.</p>
      ) : data.calendars.length < data.maxCalendars ? (
        <form className="grid gap-2 rounded-xl border border-dashed border-border p-4" onSubmit={event => { event.preventDefault(); void add(); }}>
          <Input value={label} onChange={event => setLabel(event.target.value)} placeholder="Name, like Clear Springs" aria-label="School calendar name" maxLength={40} className="h-11" />
          <Input value={url} onChange={event => setUrl(event.target.value)} placeholder="webcal://… or https://….ics" aria-label="School calendar link" className="h-11" autoComplete="off" spellCheck={false} />
          <Button type="submit" className="h-11 justify-self-start" disabled={busy !== null || !label.trim() || !url.trim()}>
            {busy === "add" ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Plus className="mr-2 h-4 w-4" />}
            {busy === "add" ? "Reading the calendar…" : "Add school calendar"}
          </Button>
          {data.calendars.length > 0 && <p className="text-xs text-muted-foreground">Kids at different schools: add each school's calendar. A day counts as no school only when every school is off.</p>}
        </form>
      ) : (
        <p className="text-sm text-muted-foreground">That's the most HomeHub reads ({data.maxCalendars}).</p>
      )}

      {/* Right under the add form, so a phone sees the answer without scrolling. */}
      {error && <p role="alert" className="text-sm font-semibold text-destructive">{error}</p>}
      {saved && <p role="status" className="text-sm font-semibold text-emerald-700 dark:text-emerald-400">{saved}</p>}

      {data.calendars.length > 0 && data.departures.length > 0 && (
        <div className="space-y-2">
          <p className="text-sm font-semibold">Countdowns that skip days with no school</p>
          <p className="text-xs text-muted-foreground">
            On a late start the countdown moves by the delay ("2 hour late start"); if the calendar doesn't say how late, it's skipped that day.
            A special date you set on the countdown always wins.
          </p>
          <ul className="divide-y divide-border rounded-xl border border-border">
            {data.departures.map(departure => (
              <li key={departure.id} className="flex items-center gap-3 px-4 py-2.5">
                <label htmlFor={`school-departure-${departure.id}`} className="min-w-0 flex-1 truncate text-sm">{departure.name}</label>
                {busy === `departure-${departure.id}` && <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />}
                <Switch id={`school-departure-${departure.id}`} checked={departure.follows} disabled={busy !== null} onCheckedChange={value => void setFollows(departure, value)} />
              </li>
            ))}
          </ul>
        </div>
      )}

    </div>
  );
}
