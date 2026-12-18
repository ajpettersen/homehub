import { useCallback, useEffect, useState } from "react";
import { personStyle } from "@/lib/personColors";
import { BellRing, Loader2, Pencil, Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { getLocalDateOnly } from "@/lib/dateOnly";

interface Reminder {
  id: string;
  title: string;
  familyMemberId: string | null;
  time: string;
  days: number;
  onDate: string | null;
  enabled: boolean;
  /** "screen": a kid added it at the wall screen; "voice": said to the wall screen. */
  source?: "app" | "screen" | "voice";
  /** A voice reminder's person: named, guessed from a taught voice, or answered when asked. */
  whoSource?: "said" | "voice" | "answer";
}
interface Member { id: string | number; name: string; color?: string | null; role?: string | null }

// Sunday = bit 0 … Saturday = bit 6, matching the server.
const DAY_LETTERS = ["S", "M", "T", "W", "T", "F", "S"];
const DAY_NAMES = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const PRESETS: Array<{ label: string; days: number }> = [
  { label: "Every day", days: 127 },
  { label: "School nights", days: 0b0011111 }, // Sun–Thu
  { label: "School days", days: 0b0111110 }, // Mon–Fri
  { label: "Weekends", days: 0b1000001 },
];

type Draft = { title: string; familyMemberId: string; time: string; mode: "repeat" | "once"; days: number; onDate: string };
const emptyDraft = (): Draft => ({ title: "", familyMemberId: "", time: "07:30", mode: "repeat", days: 127, onDate: getLocalDateOnly() });

function timeLabel(time: string): string {
  const [hour, minute] = time.split(":").map(Number);
  return `${hour % 12 || 12}:${String(minute).padStart(2, "0")} ${hour < 12 ? "AM" : "PM"}`;
}

export function scheduleLabel(reminder: Pick<Reminder, "days" | "onDate">): string {
  if (reminder.onDate) {
    return `Once, ${new Date(`${reminder.onDate}T12:00:00`).toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" })}`;
  }
  const preset = PRESETS.find(item => item.days === reminder.days);
  if (preset) return preset.label;
  return DAY_NAMES.filter((_, index) => reminder.days & (1 << index)).join(", ");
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
  const people = members.filter(member => member.role !== "pet");
  const memberById = new Map(members.map(member => [String(member.id), member]));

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
      days: draft.mode === "repeat" ? draft.days : 0,
      onDate: draft.mode === "once" ? draft.onDate : null,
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
      mode: reminder.onDate ? "once" : "repeat",
      days: reminder.days || 127,
      onDate: reminder.onDate ?? getLocalDateOnly(),
    });
  };

  return (
    <div className="space-y-4">
      <p className="text-sm text-muted-foreground">
        At the set time the wall screen chimes, says the reminder out loud, and keeps it on screen until someone taps Done.
        Times follow the wall screen's clock.
      </p>

      {reminders === null && !error && <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />}
      {reminders && reminders.length === 0 && !draft && (
        <p className="rounded-xl bg-muted/50 px-4 py-3 text-sm text-muted-foreground">No reminders yet. Try "Brush teeth" on school nights at 7:30 PM.</p>
      )}

      {reminders && reminders.length > 0 && (
        <ul className="divide-y divide-border rounded-xl border border-border">
          {reminders.map(reminder => {
            const person = reminder.familyMemberId ? memberById.get(reminder.familyMemberId) : undefined;
            return (
              <li key={reminder.id} className={`flex items-center gap-2 sm:gap-3 px-3 sm:px-4 py-3 ${reminder.enabled ? "" : "opacity-55"}`}>
                <span
                  className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-xs font-bold "
                  style={personStyle(person?.color)}
                >
                  {person ? person.name.charAt(0) : <BellRing className="h-4 w-4" />}
                </span>
                <div className="min-w-0 flex-1">
                  <p className="truncate font-semibold text-foreground">{reminder.title}</p>
                  <p className="text-xs text-muted-foreground">
                    {timeLabel(reminder.time)} · {scheduleLabel(reminder)}{person ? ` · ${person.name}` : ""}
                    {reminder.source === "screen" && <span className="mt-1 block w-fit max-w-full rounded-md bg-primary/10 px-1.5 py-0.5 font-bold text-primary">{person ? `${person.name.split(" ")[0]} added this` : "Added at the wall screen"}</span>}
                    {reminder.source === "voice" && <span className="mt-1 block w-fit max-w-full rounded-md bg-muted px-1.5 py-0.5 font-bold">{person && reminder.whoSource === "voice" ? `Said to the wall screen · ${person.name.split(" ")[0]} (by voice)` : "Said to the wall screen"}</span>}
                  </p>
                </div>
                {canEdit && (
                  <>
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
                  </>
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
            <select
              value={draft.familyMemberId}
              onChange={event => setDraft({ ...draft, familyMemberId: event.target.value })}
              className="h-10 w-full rounded-md border border-input bg-background px-3 text-sm"
            >
              <option value="">Everyone</option>
              {people.map(member => <option key={member.id} value={String(member.id)}>{member.name}</option>)}
            </select>
          </label>

          <div className="space-y-2">
            <div className="inline-flex rounded-lg border border-border bg-background p-1 text-sm font-semibold">
              {(["repeat", "once"] as const).map(mode => (
                <button
                  key={mode}
                  type="button"
                  onClick={() => setDraft({ ...draft, mode })}
                  className={`rounded-md px-3 py-1.5 ${draft.mode === mode ? "bg-primary text-primary-foreground" : "text-muted-foreground"}`}
                >
                  {mode === "repeat" ? "Repeats" : "Just once"}
                </button>
              ))}
            </div>
            {draft.mode === "repeat" ? (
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
            <Button type="submit" disabled={busy || !draft.title.trim() || (draft.mode === "repeat" && draft.days === 0)}>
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
