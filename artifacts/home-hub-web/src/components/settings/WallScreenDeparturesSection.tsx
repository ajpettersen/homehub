import { useCallback, useEffect, useState } from "react";
import { Bus, CalendarClock, Loader2, Pencil, Plus, Trash2, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { NativeSelect } from "@/components/ui/native-select";
import { getLocalDateOnly, getResolvedTimeZone } from "@/lib/dateOnly";
import { personStyle } from "@/lib/personColors";
import { SchoolTodaySwitch } from "./SchoolTodaySwitch";

// Settings → Wall screen → Leaving & countdowns. School-run departures the
// wall screen counts down to ("Bus in 12 min"), and countdowns to big days
// ("Disney in 23 days"). Parents (linked adults) change them; the wall
// screen only reads them. Server: routes/departures.ts, lib/departures.ts.

/** `quick`: from the one-tap "No school today" / "Late start" (SchoolTodaySwitch), kept when the departure is saved so "Back to normal" still finds it. */
interface DepartureException { date: string; time: string | null; quick?: true }
interface Departure {
  id: string; name: string; time: string; days: number; exceptions: DepartureException[];
  windowMinutes: number; announce: boolean; memberIds: number[]; enabled: boolean;
}
interface Member { id: string | number; name: string; color?: string | null; role?: string | null }
interface Countdown { id: string; name: string; onDate: string; emoji: string | null }

// Sunday = bit 0 … Saturday = bit 6, matching the server.
const DAY_LETTERS = ["S", "M", "T", "W", "T", "F", "S"];
const DAY_NAMES = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const SCHOOL_DAYS = 0b0111110;
/** How long before it the wall screen flips to the full-screen countdown (the server allows 5–30). */
const WINDOWS = [5, 10, 15, 20, 30];

function timeLabel(time: string): string {
  const [hour, minute] = time.split(":").map(Number);
  return `${hour % 12 || 12}:${String(minute).padStart(2, "0")} ${hour < 12 ? "AM" : "PM"}`;
}

function dateLabel(date: string): string {
  return new Date(`${date}T12:00:00`).toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" });
}

function daysLabel(days: number): string {
  if (days === SCHOOL_DAYS) return "School days";
  if (days === 127) return "Every day";
  return DAY_NAMES.filter((_, index) => days & (1 << index)).join(", ");
}

function daysAway(date: string): string {
  const days = Math.round((Date.parse(`${date}T00:00:00Z`) - Date.parse(`${getLocalDateOnly()}T00:00:00Z`)) / 86_400_000);
  return days === 0 ? "today" : days === 1 ? "tomorrow" : `in ${days} days`;
}

async function call<T>(url: string, method: string, body?: unknown): Promise<T> {
  const response = await fetch(url, {
    method,
    cache: "no-store",
    headers: body ? { "Content-Type": "application/json" } : undefined,
    body: body ? JSON.stringify({ ...body as object, timezone: getResolvedTimeZone() }) : undefined,
  });
  const json = await response.json().catch(() => null) as (T & { error?: string }) | null;
  if (!response.ok) throw new Error(json?.error ?? "Something went wrong.");
  return json as T;
}

type DepartureDraft = Omit<Departure, "id">;
const emptyDeparture = (): DepartureDraft => ({ name: "School bus", time: "07:30", days: SCHOOL_DAYS, exceptions: [], windowMinutes: 10, announce: true, memberIds: [], enabled: true });

/** School-run departures: name, time, weekdays, special dates, how early it shows, who it's for, and whether it's announced. */
export function DeparturesSection({ canEdit, members }: { canEdit: boolean; members: Member[] }) {
  const people = members.filter(member => member.role !== "pet");
  const memberName = new Map(members.map(member => [Number(member.id), member.name]));
  const [items, setItems] = useState<Departure[] | null>(null);
  const [draft, setDraft] = useState<DepartureDraft | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [special, setSpecial] = useState<{ date: string; time: string; none: boolean }>({ date: getLocalDateOnly(), time: "09:00", none: true });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [version, setVersion] = useState(0);

  const load = useCallback(async () => {
    try { setItems(await call<Departure[]>("/api/departures", "GET")); setVersion(v => v + 1); } catch (err) { setError((err as Error).message); }
  }, []);
  const reloadList = useCallback(async () => {
    try { setItems(await call<Departure[]>("/api/departures", "GET")); } catch (err) { setError((err as Error).message); }
  }, []);
  useEffect(() => { void load(); }, [load]);

  const save = async () => {
    if (!draft) return;
    setBusy(true); setError(null);
    try {
      await call(editingId ? `/api/departures/${editingId}` : "/api/departures", editingId ? "PATCH" : "POST", draft);
      setDraft(null); setEditingId(null);
      await load();
    } catch (err) { setError((err as Error).message); } finally { setBusy(false); }
  };

  const patch = async (item: Departure, change: Partial<DepartureDraft>) => {
    setBusy(true); setError(null);
    try { await call(`/api/departures/${item.id}`, "PATCH", change); await load(); } catch (err) { setError((err as Error).message); } finally { setBusy(false); }
  };

  const remove = async (item: Departure) => {
    setBusy(true); setError(null);
    try { await call(`/api/departures/${item.id}`, "DELETE"); await load(); } catch (err) { setError((err as Error).message); } finally { setBusy(false); }
  };

  if (items === null) return error ? <p className="text-sm text-destructive">{error}</p> : <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />;

  return (
    <div className="space-y-3">
      <p className="text-sm text-muted-foreground">
        Before each one, the wall screen chimes, says it ("School bus in 10 minutes") and flips to a full-screen countdown, amber in the last 5 minutes. A tap closes it; a small countdown stays at the top until it's time. Voice answers "when's the bus?" too.
      </p>
      <SchoolTodaySwitch canEdit={canEdit} version={version} onChanged={() => void reloadList()} />
      {items.length === 0 && !draft && <p className="text-sm text-muted-foreground">No departures yet.</p>}
      <ul className="space-y-2">
        {items.map(item => (
          <li key={item.id} className="flex flex-wrap items-center gap-3 rounded-xl border border-border px-4 py-3">
            <Bus className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
            <span className="min-w-0 flex-1">
              <span className="block truncate text-sm font-semibold">{item.name} · {timeLabel(item.time)}</span>
              <span className="block truncate text-xs text-muted-foreground">
                {daysLabel(item.days)} · {item.windowMinutes} min before{item.announce ? "" : " · quiet"}
                {item.memberIds.length > 0 ? ` · ${item.memberIds.map(id => memberName.get(id)).filter(Boolean).join(", ")}` : ""}
                {item.exceptions.length > 0 ? ` · ${item.exceptions.length} special date${item.exceptions.length === 1 ? "" : "s"}` : ""}
              </span>
            </span>
            <Switch checked={item.enabled} disabled={!canEdit || busy} aria-label={`${item.name} on`} onCheckedChange={enabled => void patch(item, { enabled })} />
            {canEdit && (
              <>
                <Button type="button" variant="ghost" size="icon" aria-label={`Edit ${item.name}`} disabled={busy}
                  onClick={() => { const { id: _id, ...rest } = item; setDraft(rest); setEditingId(item.id); }}>
                  <Pencil className="h-4 w-4" />
                </Button>
                <Button type="button" variant="ghost" size="icon" aria-label={`Delete ${item.name}`} disabled={busy} onClick={() => void remove(item)}>
                  <Trash2 className="h-4 w-4" />
                </Button>
              </>
            )}
          </li>
        ))}
      </ul>

      {draft ? (
        <div className="space-y-3 rounded-xl border border-border bg-muted/30 p-4">
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-[1fr_auto_auto]">
            <label className="text-sm sm:col-span-2 lg:col-span-1">
              <span className="mb-1 block text-xs font-semibold text-muted-foreground">Name</span>
              <Input value={draft.name} maxLength={40} onChange={event => setDraft({ ...draft, name: event.target.value })} placeholder="School bus" />
            </label>
            <label className="text-sm">
              <span className="mb-1 block text-xs font-semibold text-muted-foreground">Leaves at</span>
              <Input type="time" value={draft.time} onChange={event => setDraft({ ...draft, time: event.target.value })} />
            </label>
            <label className="text-sm">
              <span className="mb-1 block text-xs font-semibold text-muted-foreground">Show it</span>
              <NativeSelect className="w-full md:h-10" value={draft.windowMinutes}
                onChange={event => setDraft({ ...draft, windowMinutes: Number(event.target.value) })}>
                {[...new Set([...WINDOWS, draft.windowMinutes])].sort((a, b) => a - b).map(minutes => <option key={minutes} value={minutes}>{minutes} min before</option>)}
              </NativeSelect>
            </label>
          </div>
          <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Days">
            {DAY_LETTERS.map((letter, index) => {
              const on = (draft.days & (1 << index)) !== 0;
              return (
                <button key={DAY_NAMES[index]} type="button" aria-pressed={on} aria-label={DAY_NAMES[index]}
                  onClick={() => setDraft({ ...draft, days: draft.days ^ (1 << index) })}
                  className={`h-9 w-9 rounded-full text-sm font-semibold ${on ? "bg-primary text-primary-foreground" : "border border-border bg-background text-muted-foreground"}`}>
                  {letter}
                </button>
              );
            })}
          </div>

          <div className="space-y-2">
            <p className="text-xs font-semibold text-muted-foreground">Special dates (late start, no school)</p>
            {draft.exceptions.length > 0 && (
              <ul className="flex flex-wrap gap-2">
                {draft.exceptions.map(item => (
                  <li key={item.date} className="flex items-center gap-1 rounded-full border border-border bg-background py-1 pl-3 pr-1 text-xs">
                    {dateLabel(item.date)}: {item.time ? timeLabel(item.time) : "none"}
                    <button type="button" className="rounded-full p-1 hover:bg-muted" aria-label={`Remove ${dateLabel(item.date)}`}
                      onClick={() => setDraft({ ...draft, exceptions: draft.exceptions.filter(other => other.date !== item.date) })}>
                      <X className="h-3 w-3" />
                    </button>
                  </li>
                ))}
              </ul>
            )}
            <div className="flex flex-wrap items-center gap-2">
              <Input type="date" className="w-auto" value={special.date} min={getLocalDateOnly()} onChange={event => setSpecial({ ...special, date: event.target.value })} />
              <NativeSelect className="md:h-10" value={special.none ? "none" : "time"}
                onChange={event => setSpecial({ ...special, none: event.target.value === "none" })}>
                <option value="none">No departure</option>
                <option value="time">Leaves at…</option>
              </NativeSelect>
              {!special.none && <Input type="time" className="w-auto" value={special.time} onChange={event => setSpecial({ ...special, time: event.target.value })} />}
              <Button type="button" variant="outline" size="sm" disabled={!special.date || draft.exceptions.length >= 60}
                onClick={() => setDraft({
                  ...draft,
                  exceptions: [...draft.exceptions.filter(item => item.date !== special.date), { date: special.date, time: special.none ? null : special.time }]
                    .sort((a, b) => a.date.localeCompare(b.date)),
                })}>
                Add date
              </Button>
            </div>
          </div>

          {people.length > 0 && (
            <div>
              <span className="mb-1 block text-xs font-semibold text-muted-foreground">Who it's for (shown in their colours)</span>
              <div className="flex flex-wrap gap-2">
                {people.map(member => {
                  const id = Number(member.id);
                  const on = draft.memberIds.includes(id);
                  return (
                    <button key={id} type="button" aria-pressed={on}
                      onClick={() => setDraft({ ...draft, memberIds: on ? draft.memberIds.filter(other => other !== id) : [...draft.memberIds, id].slice(0, 8) })}
                      style={on ? personStyle(member.color) : undefined}
                      className={`h-9 rounded-full border px-3 text-sm ${on ? "border-transparent" : "border-border bg-background text-foreground"}`}>
                      {member.name}
                    </button>
                  );
                })}
              </div>
            </div>
          )}
          <label className="flex items-center gap-3 text-sm">
            <Switch checked={draft.announce} onCheckedChange={announce => setDraft({ ...draft, announce })} aria-label="Announce it" />
            <span>Chime and say it when the countdown opens, and at 5 minutes <span className="text-muted-foreground">(off: the countdown still shows, quietly)</span></span>
          </label>
          {error && <p role="alert" className="text-sm font-semibold text-destructive">{error}</p>}
          <div className="flex gap-2">
            <Button type="button" onClick={() => void save()} disabled={busy || !draft.name.trim() || draft.days === 0}>
              {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : editingId ? "Save" : "Add departure"}
            </Button>
            <Button type="button" variant="ghost" onClick={() => { setDraft(null); setEditingId(null); setError(null); }}>Cancel</Button>
          </div>
        </div>
      ) : (
        <>
          {error && <p role="alert" className="text-sm font-semibold text-destructive">{error}</p>}
          {canEdit
            ? <Button type="button" variant="outline" onClick={() => { setDraft(emptyDeparture()); setEditingId(null); }} disabled={items.length >= 10}><Plus className="mr-1 h-4 w-4" />Add a departure</Button>
            : <p className="text-xs text-muted-foreground">Only parents can change departures.</p>}
        </>
      )}
    </div>
  );
}

/** Countdowns to big days, nearest first; past ones disappear. */
export function CountdownsSection({ canEdit }: { canEdit: boolean }) {
  const [items, setItems] = useState<Countdown[] | null>(null);
  const [draft, setDraft] = useState<{ name: string; onDate: string; emoji: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setItems(await call<Countdown[]>(`/api/countdowns?${new URLSearchParams({ timezone: getResolvedTimeZone() })}`, "GET"));
    } catch (err) { setError((err as Error).message); }
  }, []);
  useEffect(() => { void load(); }, [load]);

  const add = async () => {
    if (!draft) return;
    setBusy(true); setError(null);
    try {
      await call("/api/countdowns", "POST", { name: draft.name, onDate: draft.onDate, emoji: draft.emoji.trim() || null });
      setDraft(null);
      await load();
    } catch (err) { setError((err as Error).message); } finally { setBusy(false); }
  };

  const remove = async (item: Countdown) => {
    setBusy(true); setError(null);
    try { await call(`/api/countdowns/${item.id}`, "DELETE"); await load(); } catch (err) { setError((err as Error).message); } finally { setBusy(false); }
  };

  if (items === null) return error ? <p className="text-sm text-destructive">{error}</p> : <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />;

  return (
    <div className="space-y-3">
      <p className="text-sm text-muted-foreground">
        The nearest show on the wall screen's Home, and all of them in Calendar. To count down to a calendar event, mark it in Calendar &amp; weather.
      </p>
      {items.length === 0 && !draft && <p className="text-sm text-muted-foreground">No countdowns yet.</p>}
      <ul className="space-y-2">
        {items.map(item => (
          <li key={item.id} className="flex items-center gap-3 rounded-xl border border-border px-4 py-3">
            <span className="flex h-8 w-8 shrink-0 items-center justify-center text-xl" aria-hidden="true">{item.emoji ?? <CalendarClock className="h-4 w-4 text-muted-foreground" />}</span>
            <span className="min-w-0 flex-1">
              <span className="block truncate text-sm font-semibold">{item.name}</span>
              <span className="block truncate text-xs text-muted-foreground">{dateLabel(item.onDate)} · {daysAway(item.onDate)}</span>
            </span>
            {canEdit && (
              <Button type="button" variant="ghost" size="icon" aria-label={`Delete ${item.name}`} disabled={busy} onClick={() => void remove(item)}>
                <Trash2 className="h-4 w-4" />
              </Button>
            )}
          </li>
        ))}
      </ul>
      {draft ? (
        <div className="space-y-3 rounded-xl border border-border bg-muted/30 p-4">
          <div className="grid gap-3 sm:grid-cols-[1fr_auto_6rem]">
            <label className="text-sm">
              <span className="mb-1 block text-xs font-semibold text-muted-foreground">Name</span>
              <Input value={draft.name} maxLength={60} onChange={event => setDraft({ ...draft, name: event.target.value })} placeholder="Disney" />
            </label>
            <label className="text-sm">
              <span className="mb-1 block text-xs font-semibold text-muted-foreground">Date</span>
              <Input type="date" value={draft.onDate} min={getLocalDateOnly()} onChange={event => setDraft({ ...draft, onDate: event.target.value })} />
            </label>
            <label className="text-sm">
              <span className="mb-1 block text-xs font-semibold text-muted-foreground">Emoji (optional)</span>
              <Input value={draft.emoji} maxLength={16} onChange={event => setDraft({ ...draft, emoji: event.target.value })} placeholder="🎉" aria-label="Emoji" />
            </label>
          </div>
          {error && <p role="alert" className="text-sm font-semibold text-destructive">{error}</p>}
          <div className="flex gap-2">
            <Button type="button" onClick={() => void add()} disabled={busy || !draft.name.trim() || !draft.onDate}>
              {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : "Add countdown"}
            </Button>
            <Button type="button" variant="ghost" onClick={() => { setDraft(null); setError(null); }}>Cancel</Button>
          </div>
        </div>
      ) : (
        <>
          {error && <p role="alert" className="text-sm font-semibold text-destructive">{error}</p>}
          {canEdit
            ? <Button type="button" variant="outline" onClick={() => setDraft({ name: "", onDate: getLocalDateOnly(), emoji: "" })} disabled={items.length >= 30}><Plus className="mr-1 h-4 w-4" />Add a countdown</Button>
            : <p className="text-xs text-muted-foreground">Only parents can change countdowns.</p>}
        </>
      )}
    </div>
  );
}
