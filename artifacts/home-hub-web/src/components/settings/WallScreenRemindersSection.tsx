import { useCallback, useEffect, useState } from "react";
import { Link } from "wouter";
import { personStyle } from "@/lib/personColors";
import { BellRing, Loader2, Pencil, Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { NativeSelect } from "@/components/ui/native-select";
import { getLocalDateOnly, getResolvedTimeZone } from "@/lib/dateOnly";
import {
  DAY_NAMES,
  REMINDER_PRESETS as PRESETS,
  REPEAT_MODE_LABELS,
  type RepeatMode,
  repeatModeOf,
  remindersToList,
  rotationChoices as rotationChoicesFor,
  scheduleBody,
  scheduleLabel,
} from "@/lib/reminderSchedule";

interface Reminder {
  id: string;
  title: string;
  familyMemberId: string | null;
  time: string;
  days: number;
  onDate: string | null;
  /** School rotation days it repeats on ([3] = every Day 3), or null (migration 0141). */
  rotationDays?: number[] | null;
  enabled: boolean;
  /** "screen": a kid added it at the wall screen; "voice": said to the wall screen. */
  source?: "app" | "screen" | "voice";
  /** A voice reminder's person: named, guessed from a taught voice, or answered when asked. */
  whoSource?: "said" | "voice" | "answer";
}
interface Member { id: string | number; name: string; color?: string | null; role?: string | null }

// Sunday = bit 0 … Saturday = bit 6, matching the server.
const DAY_LETTERS = ["S", "M", "T", "W", "T", "F", "S"];

/** GET /api/reminders/rotation-days: whether rotation reminders can be saved yet, whether HomeHub knows the day, and how many Days. */
interface RotationInfo { ready: boolean; known: boolean; cycle: number }

type Draft = { title: string; familyMemberId: string; time: string; mode: RepeatMode; days: number; rotationDays: number[]; onDate: string };
const emptyDraft = (): Draft => ({ title: "", familyMemberId: "", time: "07:30", mode: "repeat", days: 127, rotationDays: [], onDate: getLocalDateOnly() });

function timeLabel(time: string): string {
  const [hour, minute] = time.split(":").map(Number);
  return `${hour % 12 || 12}:${String(minute).padStart(2, "0")} ${hour < 12 ? "AM" : "PM"}`;
}

/** The browser's local day (YYYY-MM-DD), checked every minute so it rolls over at midnight while the page stays open. */
function useLocalDay(): string {
  const [today, setToday] = useState(() => getLocalDateOnly());
  useEffect(() => {
    const timer = window.setInterval(() => setToday(getLocalDateOnly()), 60_000);
    return () => window.clearInterval(timer);
  }, []);
  return today;
}

async function errorFrom(response: Response, fallback: string): Promise<string> {
  const body = await response.json().catch(() => null) as { error?: string } | null;
  return body?.error ?? fallback;
}

/** Settings: reminders the wall screen chimes and says out loud. */
export function WallScreenRemindersSection({ members, canEdit }: { members: Member[]; canEdit: boolean }) {
  const [reminders, setReminders] = useState<Reminder[] | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [rotation, setRotation] = useState<RotationInfo | null>(null);
  const people = members.filter(member => member.role !== "pet");
  const memberById = new Map(members.map(member => [String(member.id), member]));
  // One-time reminders whose day is over fall off the list (they're kept, not deleted); today's stay until midnight.
  const today = useLocalDay();
  const listed = reminders ? remindersToList(reminders, today) : null;

  const load = useCallback(async () => {
    try {
      const response = await fetch("/api/reminders");
      if (!response.ok) throw new Error(await errorFrom(response, "Couldn't load reminders."));
      setReminders(await response.json() as Reminder[]);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't load reminders.");
    }
  }, []);
  useEffect(() => { void load(); }, [load]);
  // Only parents see the form; a failed check just leaves "Rotation day" out.
  useEffect(() => {
    if (!canEdit) return;
    let cancelled = false;
    fetch(`/api/reminders/rotation-days?timezone=${encodeURIComponent(getResolvedTimeZone())}`)
      .then(response => (response.ok ? response.json() as Promise<RotationInfo> : null))
      .then(info => { if (!cancelled && info) setRotation(info); })
      .catch(() => undefined);
    return () => { cancelled = true; };
  }, [canEdit]);

  const send = async (url: string, method: string, body?: unknown) => {
    setBusy(true);
    setError(null);
    try {
      const response = await fetch(url, {
        method,
        headers: body ? { "Content-Type": "application/json" } : undefined,
        body: body ? JSON.stringify(body) : undefined,
      });
      if (!response.ok) throw new Error(await errorFrom(response, "Couldn't save that."));
      await load();
      return true;
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't save that.");
      return false;
    } finally {
      setBusy(false);
    }
  };

  const save = async () => {
    if (!draft) return;
    const body = {
      title: draft.title,
      familyMemberId: draft.familyMemberId || null,
      time: draft.time,
      ...scheduleBody(draft.mode, draft),
    };
    const saved = editingId
      ? await send(`/api/reminders/${encodeURIComponent(editingId)}`, "PATCH", body)
      : await send("/api/reminders", "POST", body);
    if (saved) { setDraft(null); setEditingId(null); }
  };

  const startEdit = (reminder: Reminder) => {
    setEditingId(reminder.id);
    setDraft({
      title: reminder.title,
      familyMemberId: reminder.familyMemberId ?? "",
      time: reminder.time,
      mode: repeatModeOf(reminder),
      days: reminder.days || 127,
      rotationDays: reminder.rotationDays ?? [],
      onDate: reminder.onDate ?? getLocalDateOnly(),
    });
  };

  // "Rotation day" is offered once the server can save it (or for one that already repeats on one).
  const modes: RepeatMode[] = rotation?.ready || draft?.mode === "rotation" ? ["repeat", "rotation", "once"] : ["repeat", "once"];
  // As many Days as the school uses when its calendar shows it, else 1–6.
  const rotationChoices = rotationChoicesFor(rotation?.cycle, draft?.rotationDays);
  // In a narrow form the Day chips fill even rows: up to four on one row, five or six three to a row.
  const rotationColumns = rotationChoices.length === 2 ? "grid-cols-2" : rotationChoices.length === 4 ? "grid-cols-4" : "grid-cols-3";
  const toggleRotationDay = (day: number) => {
    if (!draft) return;
    const has = draft.rotationDays.includes(day);
    setDraft({ ...draft, rotationDays: has ? draft.rotationDays.filter(item => item !== day) : [...draft.rotationDays, day].sort((a, b) => a - b) });
  };

  return (
    <div className="space-y-4">
      <p className="text-sm text-muted-foreground">
        At the set time the wall screen chimes, says the reminder out loud, and keeps it on screen until someone taps Done.
        Times follow the wall screen's clock.
      </p>

      {reminders === null && !error && <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />}
      {reminders && listed && listed.length === 0 && !draft && (
        <p className="rounded-xl bg-muted/50 px-4 py-3 text-sm text-muted-foreground">
          {reminders.length > 0 ? "No reminders coming up." : "No reminders yet."} Try "Brush teeth" on school nights at 7:30 PM.
        </p>
      )}

      {listed && listed.length > 0 && (
        // Narrow list (a phone, a portrait tablet): the switch and buttons go on their own line under the words,
        // so a title is never cut to a few letters. Wider: one line, as before.
        <ul className="@container divide-y divide-border rounded-xl border border-border">
          {listed.map(reminder => {
            const person = reminder.familyMemberId ? memberById.get(reminder.familyMemberId) : undefined;
            return (
              <li key={reminder.id} className={`grid grid-cols-[2rem_minmax(0,1fr)] items-center gap-x-3 px-3 py-3 sm:px-4 @lg:flex ${reminder.enabled ? "" : "opacity-55"}`}>
                <span
                  className="flex h-8 w-8 shrink-0 items-center justify-center self-start rounded-full text-xs font-bold @lg:self-center"
                  style={personStyle(person?.color)}
                >
                  {person ? person.name.charAt(0) : <BellRing className="h-4 w-4" />}
                </span>
                <div className="min-w-0 flex-1">
                  <p className="break-words font-semibold text-foreground">{reminder.title}</p>
                  <p className="text-xs text-muted-foreground">
                    {timeLabel(reminder.time)} · {scheduleLabel(reminder)}{person ? ` · ${person.name}` : ""}
                    {reminder.source === "screen" && <span className="mt-1 block w-fit max-w-full rounded-md bg-primary/10 px-1.5 py-0.5 font-bold text-primary">{person ? `${person.name.split(" ")[0]} added this` : "Added at the wall screen"}</span>}
                    {reminder.source === "voice" && <span className="mt-1 block w-fit max-w-full rounded-md bg-muted px-1.5 py-0.5 font-bold">{person && reminder.whoSource === "voice" ? `Said to the wall screen · ${person.name.split(" ")[0]} (by voice)` : "Said to the wall screen"}</span>}
                  </p>
                </div>
                {canEdit && (
                  <div className="col-start-2 -mb-1.5 flex items-center justify-end gap-1 @lg:mb-0 @lg:gap-3">
                    <Switch
                      checked={reminder.enabled}
                      disabled={busy}
                      aria-label={reminder.enabled ? `Turn off ${reminder.title}` : `Turn on ${reminder.title}`}
                      onCheckedChange={enabled => void send(`/api/reminders/${encodeURIComponent(reminder.id)}`, "PATCH", { enabled })}
                    />
                    <button type="button" className="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg text-muted-foreground hover:bg-muted" aria-label={`Edit ${reminder.title}`} onClick={() => startEdit(reminder)}>
                      <Pencil className="h-4 w-4" />
                    </button>
                    <button
                      type="button"
                      className="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
                      aria-label={`Delete ${reminder.title}`}
                      disabled={busy}
                      onClick={() => { if (window.confirm(`Delete "${reminder.title}"?`)) void send(`/api/reminders/${encodeURIComponent(reminder.id)}`, "DELETE"); }}
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}

      {draft && (
        <form
          className="space-y-4 rounded-xl border border-primary/30 bg-primary/5 p-4"
          onSubmit={event => { event.preventDefault(); void save(); }}
        >
          <div className="grid gap-3 sm:grid-cols-[1fr_auto]">
            <label className="space-y-1 text-sm font-semibold">
              <span>Reminder</span>
              <Input value={draft.title} maxLength={120} placeholder="Brush teeth" autoFocus onChange={event => setDraft({ ...draft, title: event.target.value })} />
            </label>
            <label className="space-y-1 text-sm font-semibold">
              <span>Time</span>
              <Input type="time" value={draft.time} required onChange={event => setDraft({ ...draft, time: event.target.value })} />
            </label>
          </div>

          <label className="block space-y-1 text-sm font-semibold">
            <span>For</span>
            <NativeSelect
              value={draft.familyMemberId}
              onChange={event => setDraft({ ...draft, familyMemberId: event.target.value })}
              className="w-full md:h-10"
            >
              <option value="">Everyone</option>
              {people.map(member => <option key={member.id} value={String(member.id)}>{member.name}</option>)}
            </NativeSelect>
          </label>

          {/* Sized to the form, not the window: the form is as narrow on a portrait tablet (sidebar showing) as on a phone. */}
          <div className="@container space-y-2">
            <span id="reminder-repeats-label" className="block text-sm font-semibold">Repeats on</span>
            <div
              role="group"
              aria-labelledby="reminder-repeats-label"
              className="flex w-full rounded-lg border border-border bg-background p-1 text-sm font-semibold @md:inline-flex @md:w-auto"
            >
              {modes.map(mode => (
                <button
                  key={mode}
                  type="button"
                  aria-pressed={draft.mode === mode}
                  onClick={() => setDraft({ ...draft, mode })}
                  className={`min-h-9 flex-auto whitespace-nowrap rounded-md px-1.5 py-1.5 @md:flex-none @md:px-3 ${draft.mode === mode ? "bg-primary text-primary-foreground" : "text-muted-foreground"}`}
                >
                  {REPEAT_MODE_LABELS[mode]}
                </button>
              ))}
            </div>
            {draft.mode === "rotation" ? (
              <>
                {/* Narrow: even rows (3 + 3, never 5 + 1), edge to edge like the choices above. */}
                <div className={`grid ${rotationColumns} gap-1.5 @md:flex @md:flex-wrap`}>
                  {rotationChoices.map(day => {
                    const on = draft.rotationDays.includes(day);
                    return (
                      <button
                        key={day}
                        type="button"
                        aria-pressed={on}
                        onClick={() => toggleRotationDay(day)}
                        className={`h-9 whitespace-nowrap rounded-full px-2 text-sm font-bold @md:px-3 ${on ? "bg-primary text-primary-foreground" : "border border-border bg-background text-muted-foreground"}`}
                      >
                        Day {day}
                      </button>
                    );
                  })}
                </div>
                <p className="text-xs text-muted-foreground">
                  {rotation && !rotation.known ? (
                    <>
                      HomeHub doesn't know your school's rotation day yet, so these won't go off until it's set in{" "}
                      <Link href="/settings/calendar#school" className="font-semibold text-primary underline underline-offset-2">Settings → Calendars &amp; weather → School → Rotation day</Link>.
                    </>
                  ) : "Only on school days."}
                </p>
              </>
            ) : draft.mode === "repeat" ? (
              <>
                <div className="flex gap-1.5">
                  {DAY_LETTERS.map((letter, index) => {
                    const on = (draft.days & (1 << index)) !== 0;
                    return (
                      <button
                        key={index}
                        type="button"
                        aria-pressed={on}
                        aria-label={DAY_NAMES[index]}
                        onClick={() => setDraft({ ...draft, days: draft.days ^ (1 << index) })}
                        className={`h-9 w-9 rounded-full text-sm font-bold ${on ? "bg-primary text-primary-foreground" : "border border-border bg-background text-muted-foreground"}`}
                      >
                        {letter}
                      </button>
                    );
                  })}
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {PRESETS.map(preset => (
                    <button key={preset.label} type="button" onClick={() => setDraft({ ...draft, days: preset.days })}
                      className={`rounded-full border px-3 py-1 text-xs font-semibold ${draft.days === preset.days ? "border-primary text-primary" : "border-border text-muted-foreground"}`}>
                      {preset.label}
                    </button>
                  ))}
                </div>
              </>
            ) : (
              <Input type="date" value={draft.onDate} min={getLocalDateOnly()} required className="w-auto" onChange={event => setDraft({ ...draft, onDate: event.target.value })} />
            )}
          </div>

          <div className="flex gap-2">
            <Button type="submit" disabled={busy || !draft.title.trim() || (draft.mode === "repeat" && draft.days === 0) || (draft.mode === "rotation" && draft.rotationDays.length === 0)}>
              {busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              {editingId ? "Save" : "Add reminder"}
            </Button>
            <Button type="button" variant="outline" onClick={() => { setDraft(null); setEditingId(null); setError(null); }}>Cancel</Button>
          </div>
        </form>
      )}

      {canEdit && !draft && (
        <Button type="button" variant="outline" onClick={() => { setEditingId(null); setDraft(emptyDraft()); }}>
          <Plus className="mr-2 h-4 w-4" /> Add reminder
        </Button>
      )}
      {!canEdit && <p className="text-xs text-muted-foreground">Only a parent with a linked account can change reminders.</p>}
      {error && <p role="alert" className="text-sm font-semibold text-destructive">{error}</p>}
    </div>
  );
}
