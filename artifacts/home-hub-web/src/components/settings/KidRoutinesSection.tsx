import { Link } from "wouter";
import { useCallback, useEffect, useState } from "react";
import { ArrowDown, ArrowUp, Flame, ListOrdered, Loader2, Pencil, Plus, Snowflake, Trash2, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { ROUTINE_ICON_KEYS, ROUTINE_ICON_SET, routineIcon } from "@/components/kiosk/routineIcons";
import { PersonAvatar } from "@/components/PersonAvatar";

// Settings → Kids' routines: morning, after school and bedtime routines per
// kid, shown on the wall screen one step at a time while the window is open.

interface Routine {
  id: string;
  memberId: string;
  name: string;
  days: number;
  startsAt: string;
  endsAt: string;
  points: number;
  steps: { id: string; text: string; icon: string; onlyWhen?: OnlyWhen | null }[];
}
/** "snow_or_cold": the wall screen shows the step only on a snowy or cold day (snow, snow on the ground, or a low under 32°F). */
type OnlyWhen = "snow_or_cold";
interface Member { id: string | number; name: string; color?: string | null; role?: string | null }

const STEPS_MAX = 12;
// Sunday = bit 0 … Saturday = bit 6, matching the server (and reminders).
const DAY_LETTERS = ["S", "M", "T", "W", "T", "F", "S"];
const DAY_NAMES = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const PRESETS: Array<{ label: string; days: number }> = [
  { label: "Every day", days: 127 },
  { label: "School days", days: 0b0111110 },
  { label: "School nights", days: 0b0011111 },
  { label: "Weekends", days: 0b1000001 },
];
const STARTERS: Array<{ name: string; startsAt: string; endsAt: string; days: number; steps: Array<{ text: string; icon: string }> }> = [
  { name: "Morning", startsAt: "06:45", endsAt: "07:45", days: 0b0111110, steps: [
    { text: "Eat breakfast", icon: "breakfast" }, { text: "Get dressed", icon: "shirt" }, { text: "Brush teeth", icon: "toothbrush" },
    { text: "Brush hair", icon: "hair" }, { text: "Shoes on", icon: "shoes" }, { text: "Grab your backpack", icon: "backpack" },
  ] },
  { name: "After school", startsAt: "15:30", endsAt: "17:00", days: 0b0111110, steps: [
    { text: "Unpack your backpack", icon: "backpack" }, { text: "Have a snack", icon: "snack" }, { text: "Homework", icon: "homework" },
  ] },
  { name: "Bedtime", startsAt: "19:30", endsAt: "20:30", days: 127, steps: [
    { text: "Pajamas on", icon: "moon" }, { text: "Brush teeth", icon: "toothbrush" }, { text: "Read a book", icon: "book" }, { text: "Lights out", icon: "bed" },
  ] },
];

type DraftStep = { text: string; icon: string; onlyWhen?: OnlyWhen | null };
type Draft = { memberId: string; name: string; days: number; startsAt: string; endsAt: string; points: string; steps: DraftStep[] };

function timeLabel(time: string): string {
  const [hour, minute] = time.split(":").map(Number);
  return `${hour % 12 || 12}:${String(minute).padStart(2, "0")} ${hour < 12 ? "AM" : "PM"}`;
}

function daysLabel(days: number): string {
  return PRESETS.find(preset => preset.days === days)?.label ?? DAY_NAMES.filter((_, index) => days & (1 << index)).join(", ");
}

async function errorFrom(response: Response, fallback: string): Promise<string> {
  const body = await response.json().catch(() => null) as { error?: string } | null;
  return body?.error ?? fallback;
}

export function KidRoutinesSection({ members, canEdit }: { members: Member[]; canEdit: boolean }) {
  const kids = members.filter(member => member.role === "child");
  const kidById = new Map(kids.map(kid => [String(kid.id), kid]));
  const [routines, setRoutines] = useState<Routine[] | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [iconFor, setIconFor] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const response = await fetch("/api/routines");
      if (!response.ok) throw new Error(await errorFrom(response, "Couldn't load routines."));
      setRoutines(await response.json() as Routine[]);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't load routines.");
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

  const start = (starter = STARTERS[0]) => {
    setEditingId(null);
    setIconFor(null);
    setDraft({ memberId: kids[0] ? String(kids[0].id) : "", name: starter.name, days: starter.days, startsAt: starter.startsAt, endsAt: starter.endsAt, points: "0", steps: starter.steps.map(step => ({ ...step })) });
  };
  const edit = (routine: Routine) => {
    setEditingId(routine.id);
    setIconFor(null);
    setDraft({ memberId: routine.memberId, name: routine.name, days: routine.days, startsAt: routine.startsAt, endsAt: routine.endsAt, points: String(routine.points), steps: routine.steps.map(step => ({ text: step.text, icon: step.icon, onlyWhen: step.onlyWhen ?? null })) });
  };
  const save = async () => {
    if (!draft) return;
    const body = { ...draft, points: Number(draft.points || 0), steps: draft.steps.map(step => ({ text: step.text.trim(), icon: step.icon, onlyWhen: step.onlyWhen ?? null })) };
    const ok = editingId
      ? await send(`/api/routines/${encodeURIComponent(editingId)}`, "PUT", body)
      : await send("/api/routines", "POST", body);
    if (ok) { setDraft(null); setEditingId(null); }
  };
  const setStep = (index: number, change: Partial<DraftStep>) => draft && setDraft({ ...draft, steps: draft.steps.map((step, i) => i === index ? { ...step, ...change } : step) });
  const moveStep = (index: number, by: number) => {
    if (!draft) return;
    const steps = [...draft.steps];
    const [step] = steps.splice(index, 1);
    steps.splice(index + by, 0, step);
    setDraft({ ...draft, steps });
    setIconFor(null);
  };

  const valid = !!draft && !!draft.memberId && !!draft.name.trim() && draft.days > 0 && draft.startsAt < draft.endsAt
    && draft.steps.length > 0 && draft.steps.every(step => step.text.trim());

  return (
    <div className="space-y-4">
      <p className="text-sm text-muted-foreground">
        While a routine's time is on, the wall screen shows it on Home and under Kids → Routines. Each kid taps through it one step at a time.
        Finishing it keeps their streak going, and can earn stars. Times follow the wall screen's clock.
      </p>

      {routines === null && !error && <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />}
      {kids.length === 0 && <p className="rounded-xl bg-muted/50 px-4 py-3 text-sm text-muted-foreground">Routines are for kids. <Link href="/people?view=family#family-members" className="font-semibold text-primary hover:underline">Add a kid under Your family</Link> first.</p>}
      {routines && routines.length === 0 && !draft && kids.length > 0 && (
        <p className="rounded-xl bg-muted/50 px-4 py-3 text-sm text-muted-foreground">No routines yet. Start from a morning, after-school or bedtime one below.</p>
      )}

      {routines && routines.length > 0 && (
        <ul className="divide-y divide-border rounded-xl border border-border">
          {routines.map(routine => {
            const kid = kidById.get(routine.memberId);
            return (
              <li key={routine.id} className="flex items-center gap-2 px-3 py-3 sm:gap-3 sm:px-4">
                <PersonAvatar memberId={kid?.id} name={kid?.name ?? "?"} color={kid?.color} label={kid ? kid.name.charAt(0) : "?"} lettersOnly={!kid} className="h-8 w-8 shrink-0 text-xs font-bold" decorative />
                <div className="min-w-0 flex-1">
                  <p className="truncate font-semibold text-foreground">{routine.name}{kid ? ` · ${kid.name}` : ""}</p>
                  <p className="text-xs text-muted-foreground">
                    {timeLabel(routine.startsAt)}–{timeLabel(routine.endsAt)} · {daysLabel(routine.days)} · {routine.steps.length} step{routine.steps.length === 1 ? "" : "s"}
                    {routine.points > 0 ? ` · ${routine.points} ★` : ""}
                  </p>
                  <div className="mt-1 flex gap-1 text-muted-foreground">
                    {routine.steps.slice(0, 10).map(step => { const Icon = routineIcon(step.icon); return <Icon key={step.id} className="h-3.5 w-3.5" aria-hidden="true" />; })}
                  </div>
                </div>
                {canEdit && (
                  <>
                    <button type="button" className="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg text-muted-foreground hover:bg-muted" aria-label={`Edit ${routine.name}`} onClick={() => edit(routine)}>
                      <Pencil className="h-4 w-4" />
                    </button>
                    <button type="button" disabled={busy}
                      className="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
                      aria-label={`Delete ${routine.name}`}
                      onClick={() => { if (window.confirm(`Delete "${routine.name}"${kid ? ` for ${kid.name}` : ""}? Its streak goes too.`)) void send(`/api/routines/${encodeURIComponent(routine.id)}`, "DELETE"); }}>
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
        <form className="space-y-4 rounded-xl border border-primary/30 bg-primary/5 p-4" onSubmit={event => { event.preventDefault(); void save(); }}>
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="space-y-1 text-sm font-semibold">
              <span>Kid</span>
              <NativeSelect value={draft.memberId} onChange={event => setDraft({ ...draft, memberId: event.target.value })} className="w-full md:h-10">
                {kids.map(kid => <option key={kid.id} value={String(kid.id)}>{kid.name}</option>)}
              </NativeSelect>
            </label>
            <label className="space-y-1 text-sm font-semibold">
              <span>Name</span>
              <Input value={draft.name} maxLength={40} placeholder="Morning" onChange={event => setDraft({ ...draft, name: event.target.value })} />
            </label>
          </div>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
            <label className="space-y-1 text-sm font-semibold">
              <span>From</span>
              <Input type="time" value={draft.startsAt} required onChange={event => setDraft({ ...draft, startsAt: event.target.value })} />
            </label>
            <label className="space-y-1 text-sm font-semibold">
              <span>Until</span>
              <Input type="time" value={draft.endsAt} required onChange={event => setDraft({ ...draft, endsAt: event.target.value })} />
            </label>
            <label className="col-span-2 space-y-1 text-sm font-semibold sm:col-span-1">
              <span>Stars for finishing</span>
              <Input type="number" inputMode="numeric" min={0} max={1000} value={draft.points} onChange={event => setDraft({ ...draft, points: event.target.value })} />
            </label>
          </div>
          {draft.startsAt >= draft.endsAt && <p className="text-xs font-semibold text-destructive">It has to end after it starts, on the same day.</p>}

          <div className="space-y-2">
            <div className="flex gap-1.5">
              {DAY_LETTERS.map((letter, index) => {
                const on = (draft.days & (1 << index)) !== 0;
                return (
                  <button key={index} type="button" aria-pressed={on} aria-label={DAY_NAMES[index]}
                    onClick={() => setDraft({ ...draft, days: draft.days ^ (1 << index) })}
                    className={`h-9 w-9 rounded-full text-sm font-bold ${on ? "bg-primary text-primary-foreground" : "border border-border bg-background text-muted-foreground"}`}>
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
          </div>

          <div className="space-y-2">
            <p className="flex items-center gap-2 text-sm font-semibold"><ListOrdered className="h-4 w-4" /> Steps, in order</p>
            <ol className="space-y-2">
              {draft.steps.map((step, index) => {
                const Icon = routineIcon(step.icon);
                return (
                  <li key={index} className="space-y-2 rounded-lg border border-border bg-background p-2">
                    <div className="flex items-center gap-2">
                      <button type="button" onClick={() => setIconFor(iconFor === index ? null : index)} aria-label={`Picture: ${ROUTINE_ICON_SET[step.icon]?.label ?? step.icon}. Change`} aria-expanded={iconFor === index}
                        className="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg border border-border bg-muted/40">
                        <Icon className="h-5 w-5" />
                      </button>
                      <Input value={step.text} maxLength={60} placeholder="Brush teeth" aria-label={`Step ${index + 1}`} onChange={event => setStep(index, { text: event.target.value })} />
                      <button type="button" disabled={index === 0} onClick={() => moveStep(index, -1)} aria-label="Move up" className="flex h-11 w-9 shrink-0 items-center justify-center rounded-lg text-muted-foreground disabled:opacity-30"><ArrowUp className="h-4 w-4" /></button>
                      <button type="button" disabled={index === draft.steps.length - 1} onClick={() => moveStep(index, 1)} aria-label="Move down" className="flex h-11 w-9 shrink-0 items-center justify-center rounded-lg text-muted-foreground disabled:opacity-30"><ArrowDown className="h-4 w-4" /></button>
                      <button type="button" disabled={draft.steps.length === 1} onClick={() => { setDraft({ ...draft, steps: draft.steps.filter((_, i) => i !== index) }); setIconFor(null); }} aria-label="Remove step" className="flex h-11 w-9 shrink-0 items-center justify-center rounded-lg text-muted-foreground hover:text-destructive disabled:opacity-30"><X className="h-4 w-4" /></button>
                    </div>
                    <label className="flex min-h-9 cursor-pointer items-center gap-2 pl-1 text-sm text-muted-foreground">
                      <input type="checkbox" className="h-4 w-4 accent-primary" checked={step.onlyWhen === "snow_or_cold"}
                        onChange={event => setStep(index, { onlyWhen: event.target.checked ? "snow_or_cold" : null })} />
                      <Snowflake className="h-4 w-4 shrink-0" aria-hidden="true" />
                      Only on snowy or cold days
                      <span className="hidden text-xs sm:inline">(snow, snow on the ground, or a low under 32°F)</span>
                    </label>
                    {iconFor === index && (
                      <div className="grid grid-cols-7 gap-1 sm:grid-cols-10" role="group" aria-label="Pictures">
                        {ROUTINE_ICON_KEYS.map(key => {
                          const { Icon: Pick, label } = ROUTINE_ICON_SET[key];
                          return (
                            <button key={key} type="button" title={label} aria-label={label} aria-pressed={step.icon === key}
                              onClick={() => { setStep(index, { icon: key }); setIconFor(null); }}
                              className={`flex h-10 items-center justify-center rounded-lg ${step.icon === key ? "bg-primary text-primary-foreground" : "hover:bg-muted"}`}>
                              <Pick className="h-5 w-5" />
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </li>
                );
              })}
            </ol>
            {draft.steps.length < STEPS_MAX && (
              <Button type="button" variant="outline" size="sm" onClick={() => setDraft({ ...draft, steps: [...draft.steps, { text: "", icon: "star" }] })}>
                <Plus className="mr-1 h-4 w-4" /> Add a step
              </Button>
            )}
          </div>

          <div className="flex gap-2">
            <Button type="submit" disabled={busy || !valid}>
              {busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              {editingId ? "Save" : "Add routine"}
            </Button>
            <Button type="button" variant="outline" onClick={() => { setDraft(null); setEditingId(null); setError(null); }}>Cancel</Button>
          </div>
        </form>
      )}

      {canEdit && !draft && kids.length > 0 && (
        <div className="flex flex-wrap gap-2">
          {STARTERS.map(starter => (
            <Button key={starter.name} type="button" variant="outline" onClick={() => start(starter)}>
              <Plus className="mr-2 h-4 w-4" /> {starter.name}
            </Button>
          ))}
        </div>
      )}
      {!canEdit && <p className="text-xs text-muted-foreground">Only a parent with a linked account can change routines.</p>}
      <p className="flex items-center gap-1.5 text-xs text-muted-foreground"><Flame className="h-3.5 w-3.5" /> A streak counts the days in a row a routine was finished; a missed day starts it over.</p>
      {error && <p role="alert" className="text-sm font-semibold text-destructive">{error}</p>}
    </div>
  );
}
