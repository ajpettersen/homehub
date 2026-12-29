import { Link } from "wouter";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { KidBestsList } from "./KidBestsList";
import { ArrowDown, ArrowUp, Check, Copy, Dumbbell, Flame, ListOrdered, Loader2, Pencil, Plus, Snowflake, Trash2, Trophy, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { ROUTINE_ICON_KEYS, ROUTINE_ICON_SET, routineIcon } from "@/components/kiosk/routineIcons";
import { PersonAvatar } from "@/components/PersonAvatar";
import { guessRoutineIcon } from "@/lib/routineIconGuess";
import { getLocalDateOnly, getResolvedTimeZone } from "@/lib/dateOnly";

// Kids → Routines: morning, after school and bedtime routines per kid, shown
// on the kitchen's wall screen one step at a time while the window is open.
// A routine set to show on the gym screen is a kid's workout there instead
// (migration 0151, AJ 2026-12-24): its steps are the exercises, done in sets,
// on its days all day; it never shows in the kitchen. A new one, in either
// place, may be made for several kids at once (one routine each), and "Copy
// to…" makes the same one for more kids later. Editing opens the form in place
// of its row, so on a phone it opens where the parent tapped.
// A new gym workout starts for nobody, on today only (owner, 2026-12-24: a
// workout had landed on the wrong kid and every day); a step's picture follows
// its words (lib/routineIconGuess.ts) until the parent picks one.

/** Where a routine shows: the kitchen's wall screen, or the gym screen as a kid's workout. */
type Place = "kitchen" | "gym";
interface Routine {
  id: string;
  memberId: string;
  name: string;
  days: number;
  startsAt: string;
  endsAt: string;
  points: number;
  /** Missing from a server before this change: the kitchen's. */
  showsOn?: Place;
  sets?: number;
  /** A gym workout for this one day only (migration 0154; the owner's assistant makes these). */
  date?: string | null;
  steps: { id: string; text: string; icon: string; onlyWhen?: OnlyWhen | null; keepScore?: KeepScore | null; onceAtEnd?: boolean }[];
}
/** "snow_or_cold": the wall screen shows the step only on a snowy or cold day (snow, snow on the ground, or a low under 32°F). */
type OnlyWhen = "snow_or_cold";
interface Member { id: string | number; name: string; color?: string | null; role?: string | null }

const STEPS_MAX = 12;
/** A gym workout's sets (1–5), 3 unless picked; its stars 1 unless a parent says (AJ, 2026-12-24); the kitchen's stay 0. */
const SETS = [1, 2, 3, 4, 5];
const SETS_DEFAULT = 3;
const DEFAULT_POINTS: Record<Place, string> = { kitchen: "0", gym: "1" };
/** A gym workout is on all day; these are the times it's stored with (the server's GYM_ALL_DAY). */
const ALL_DAY = { startsAt: "00:00", endsAt: "23:59" };
/** A kitchen routine's window when one is moved off the gym screen. */
const KITCHEN_WINDOW = { startsAt: "15:30", endsAt: "17:00" };
// Sunday = bit 0 … Saturday = bit 6, matching the server (and reminders).
const DAY_LETTERS = ["S", "M", "T", "W", "T", "F", "S"];
const DAY_NAMES = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const PRESETS: Array<{ label: string; days: number }> = [
  { label: "Every day", days: 127 },
  { label: "School days", days: 0b0111110 },
  { label: "School nights", days: 0b0011111 },
  { label: "Weekends", days: 0b1000001 },
];
type Starter = { name: string; startsAt: string; endsAt: string; days: number; showsOn?: Place; label?: string; steps: Array<{ text: string; icon: string }> };
const STARTERS: Starter[] = [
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
  { name: "Workout", label: "Gym workout", showsOn: "gym", ...ALL_DAY, days: 127, steps: [
    { text: "10 push-ups", icon: "push-up" }, { text: "20 jumping jacks", icon: "jump" }, { text: "10 squats", icon: "squat" }, { text: "30-second plank", icon: "plank" },
  ] },
];

/** Personal bests on the gym screen (migration 0155): an exercise keeps no score, the highest number, the fastest time
 * or the longest time. */
type KeepScore = "highest" | "fastest" | "longest";
const KEEP_SCORE_CHOICES: Array<{ value: KeepScore | null; label: string }> = [
  { value: null, label: "No score" }, { value: "highest", label: "Highest score" }, { value: "fastest", label: "Fastest time" }, { value: "longest", label: "Longest time" },
];
/** `auto`: the picture still follows the words (nobody picked one). */
type DraftStep = { text: string; icon: string; onlyWhen?: OnlyWhen | null; keepScore?: KeepScore | null; onceAtEnd?: boolean; auto?: boolean };
type Draft = {
  memberId: string;
  /** Who a new routine is for: one routine each. A change is for `memberId` alone. */
  memberIds: string[];
  name: string; days: number; startsAt: string; endsAt: string; points: string;
  showsOn: Place; sets: number;
  /** Whether the parent typed the stars (else they follow the place's default). */
  pointsSet: boolean;
  /** A one-day gym workout's date: shown, never changed here. */
  date: string | null;
  /** A new gym workout for today only ("Just today"): sent as today's date; any weekday or preset makes it weekly. */
  justToday?: boolean;
  steps: DraftStep[];
};

const placeOf = (routine: Routine): Place => routine.showsOn === "gym" ? "gym" : "kitchen";
const sameName = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

function timeLabel(time: string): string {
  const [hour, minute] = time.split(":").map(Number);
  return `${hour % 12 || 12}:${String(minute).padStart(2, "0")} ${hour < 12 ? "AM" : "PM"}`;
}

/** The picture its words suggest, if the app has it. */
function guessedIcon(text: string): string {
  const icon = guessRoutineIcon(text);
  return ROUTINE_ICON_SET[icon] ? icon : "star";
}
/** A step's picture follows its words while it's what they'd suggest anyway (or Anything); a different one was picked. */
const followsWords = (step: { text: string; icon: string }) => step.icon === "star" || step.icon === guessedIcon(step.text);

/** "Thursday, December 25" for a one-day workout's date. */
function dateLabel(date: string, long = false): string {
  const [year, month, day] = date.split("-").map(Number);
  return new Date(year, month - 1, day).toLocaleDateString(undefined, long
    ? { weekday: "long", month: "long", day: "numeric" } : { weekday: "short", month: "short", day: "numeric" });
}

function daysLabel(days: number): string {
  return PRESETS.find(preset => preset.days === days)?.label ?? DAY_NAMES.filter((_, index) => days & (1 << index)).join(", ");
}

async function errorFrom(response: Response, fallback: string): Promise<string> {
  const body = await response.json().catch(() => null) as { error?: string } | null;
  return body?.error ?? fallback;
}

/**
 * A step's words in a box that grows onto a second (or third) line rather than hiding the end of a long one on a phone.
 * One line of text, like the inputs around it; Enter adds no line break.
 */
function StepText({ value, placeholder, label, onChange }: { value: string; placeholder: string; label: string; onChange: (text: string) => void }) {
  const ref = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    const box = ref.current;
    if (!box) return;
    const fit = () => { box.style.height = "auto"; box.style.height = `${box.scrollHeight + 2}px`; };
    fit();
    const watch = new ResizeObserver(fit);
    watch.observe(box);
    return () => watch.disconnect();
  }, [value]);
  return (
    <textarea ref={ref} rows={1} value={value} maxLength={60} placeholder={placeholder} aria-label={label}
      className="block min-h-10 w-auto min-w-0 flex-[1_1_calc(100%-3.25rem)] resize-none overflow-hidden rounded-xl border border-input bg-background px-3 py-2 text-sm leading-6 shadow-sm ring-offset-background transition-colors placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 lg:flex-1"
      onKeyDown={event => { if (event.key === "Enter") event.preventDefault(); }}
      onChange={event => onChange(event.target.value.replace(/[\r\n]+/g, " "))} />
  );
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
  const [notice, setNotice] = useState<string | null>(null);
  // Save was pressed with something missing: from then on the form says what's still missing, live.
  const [triedSave, setTriedSave] = useState(false);
  // "Copy to…": which routine, and the kids picked.
  const [copyFor, setCopyFor] = useState<string | null>(null);
  const [copyKids, setCopyKids] = useState<string[]>([]);
  const formRef = useRef<HTMLFormElement | null>(null);
  // Opening a form (a new one below the list, or an edit in its row) brings it into view and moves focus to it.
  const opened = draft ? editingId ?? "new" : null;
  useEffect(() => {
    if (!opened) return;
    const form = formRef.current;
    if (!form) return;
    form.scrollIntoView({ block: "nearest", behavior: "smooth" });
    form.focus({ preventScroll: true });
  }, [opened]);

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

  /** Sends a change and reloads the list; answers the reply's body, or null when it failed. */
  const send = async (url: string, method: string, body?: unknown): Promise<unknown | null> => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const response = await fetch(url, {
        method,
        headers: body ? { "Content-Type": "application/json" } : undefined,
        body: body ? JSON.stringify(body) : undefined,
      });
      if (!response.ok) throw new Error(await errorFrom(response, "Couldn't save that."));
      const reply = response.status === 204 ? {} : await response.json().catch(() => ({}));
      await load();
      return reply ?? {};
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't save that.");
      return null;
    } finally {
      setBusy(false);
    }
  };

  const start = (starter = STARTERS[0]) => {
    const showsOn = starter.showsOn ?? "kitchen";
    const gym = showsOn === "gym";
    // A kitchen routine starts for the oldest kid on its usual days; a gym workout for nobody, today only.
    const first = !gym && kids[0] ? String(kids[0].id) : "";
    setEditingId(null);
    setIconFor(null);
    setCopyFor(null);
    setNotice(null);
    setError(null);
    setTriedSave(false);
    setDraft({
      memberId: first, memberIds: first ? [first] : [], name: starter.name, days: gym ? 1 << new Date().getDay() : starter.days,
      startsAt: starter.startsAt, endsAt: starter.endsAt, points: DEFAULT_POINTS[showsOn], pointsSet: false, showsOn, sets: SETS_DEFAULT, date: null,
      steps: starter.steps.map(step => ({ ...step, auto: followsWords(step) })),
    });
  };
  const edit = (routine: Routine) => {
    setEditingId(routine.id);
    setIconFor(null);
    setCopyFor(null);
    setNotice(null);
    setError(null);
    setTriedSave(false);
    setDraft({
      memberId: routine.memberId, memberIds: [routine.memberId], name: routine.name, days: routine.days, startsAt: routine.startsAt, endsAt: routine.endsAt,
      points: String(routine.points), pointsSet: true, showsOn: placeOf(routine), sets: routine.sets ?? SETS_DEFAULT, date: routine.date ?? null,
      steps: routine.steps.map(step => ({ text: step.text, icon: step.icon, onlyWhen: step.onlyWhen ?? null, keepScore: step.keepScore ?? null, onceAtEnd: !!step.onceAtEnd, auto: followsWords(step) })),
    });
  };
  /** Kitchen or gym: the stars follow the place's default until the parent types some; a gym workout is on all day. */
  const moveTo = (showsOn: Place) => {
    // A one-day workout stays on the gym screen.
    if (!draft || draft.showsOn === showsOn || draft.date) return;
    // The kitchen has no "Just today": it goes back to weekly on today's weekday.
    const weekly = draft.justToday ? { justToday: false } : {};
    const allDay = draft.startsAt === ALL_DAY.startsAt && draft.endsAt === ALL_DAY.endsAt;
    setDraft({
      ...draft, ...weekly, showsOn,
      points: draft.pointsSet ? draft.points : DEFAULT_POINTS[showsOn],
      // The gym screen has no snowy-or-cold-day exercises.
      steps: showsOn === "gym" ? draft.steps.map(step => ({ ...step, onlyWhen: null })) : draft.steps,
      ...(showsOn === "kitchen" && allDay ? KITCHEN_WINDOW : {}),
    });
  };
  const save = async () => {
    if (!draft) return;
    if (missing.length) {
      setNotice(null);
      setError(null);
      setTriedSave(true);
      return;
    }
    const gym = draft.showsOn === "gym";
    const forMany = !editingId;
    const body = {
      memberId: forMany ? draft.memberIds[0] : draft.memberId,
      ...(forMany ? { memberIds: draft.memberIds } : {}),
      name: draft.name, days: draft.days,
      // "Just today": the browser's today; the server checks it against the household's day.
      ...(!editingId && gym && draft.justToday ? { date: getLocalDateOnly(), timezone: getResolvedTimeZone() } : {}),
      ...(gym ? ALL_DAY : { startsAt: draft.startsAt, endsAt: draft.endsAt }),
      points: Number(draft.points || 0), showsOn: draft.showsOn, sets: draft.sets,
      steps: draft.steps.map(step => ({ text: step.text.trim(), icon: step.icon, onlyWhen: gym ? null : step.onlyWhen ?? null, keepScore: gym ? step.keepScore ?? null : null, ...(gym ? { onceAtEnd: !!step.onceAtEnd } : {}) })),
    };
    const reply = editingId
      ? await send(`/api/routines/${encodeURIComponent(editingId)}`, "PUT", body)
      : await send("/api/routines", "POST", body);
    if (reply) {
      setDraft(null);
      setEditingId(null);
      if (forMany && draft.memberIds.length > 1) setNotice(`Made one for each: ${names(draft.memberIds)}. Change each one on its own.`);
    }
  };
  const names = (ids: string[]) => ids.map(id => kidById.get(id)?.name.split(" ")[0] ?? "a kid").join(", ").replace(/, ([^,]+)$/, " and $1");
  /** Kids who already have a gym workout by this name (Copy to… skips them). */
  const hasIt = (routine: Routine, kidId: string) => (routines ?? []).some(other =>
    other.memberId === kidId && placeOf(other) === placeOf(routine) && sameName(other.name, routine.name));
  const copy = async (routine: Routine) => {
    const reply = await send(`/api/routines/${encodeURIComponent(routine.id)}/copy`, "POST", { memberIds: copyKids }) as
      { made?: Array<{ memberId: string }>; skipped?: Array<{ memberId: string }> } | null;
    if (!reply) return;
    setCopyFor(null);
    setCopyKids([]);
    const made = (reply.made ?? []).map(row => row.memberId);
    const skipped = (reply.skipped ?? []).map(row => row.memberId);
    setNotice([
      made.length ? `Copied to ${names(made)}.` : "Nothing new to copy.",
      skipped.length ? `${names(skipped)} already ${skipped.length === 1 ? "has" : "have"} it.` : "",
    ].filter(Boolean).join(" "));
  };
  const setStep = (index: number, change: Partial<DraftStep>) => draft && setDraft({ ...draft, steps: draft.steps.map((step, i) => {
    if (i !== index) return step;
    const next = { ...step, ...change };
    // Typing moves an unpicked picture along with the words; picking one stops that.
    if (change.icon !== undefined) next.auto = false;
    else if (change.text !== undefined && step.auto) next.icon = guessedIcon(change.text);
    return next;
  }) });
  const moveStep = (index: number, by: number) => {
    if (!draft) return;
    const steps = [...draft.steps];
    const [step] = steps.splice(index, 1);
    steps.splice(index + by, 0, step);
    setDraft({ ...draft, steps });
    setIconFor(null);
  };

  const gymDraft = draft?.showsOn === "gym";
  const forMany = !editingId;
  /** What Save still needs, in plain words (Save says so rather than sitting greyed out). */
  const missing = !draft ? [] : [
    (forMany ? draft.memberIds.length === 0 : !draft.memberId) ? "pick who it's for" : "",
    draft.name.trim() ? "" : "give it a name",
    draft.days > 0 ? "" : "pick at least one day",
    gymDraft || draft.startsAt < draft.endsAt ? "" : "make it end after it starts",
    draft.steps.length > 0 && draft.steps.every(step => step.text.trim()) ? "" : `write every ${gymDraft ? "exercise" : "step"} (or remove the empty one)`,
  ].filter(Boolean);
  /** Who and when, said in words above Save. */
  const forWhom = !draft ? "" : forMany ? (draft.memberIds.length ? names(draft.memberIds) : "") : kidById.get(draft.memberId)?.name.split(" ")[0] ?? "";
  const kitchenRoutines = (routines ?? []).filter(routine => placeOf(routine) === "kitchen");
  const gymRoutines = (routines ?? []).filter(routine => placeOf(routine) === "gym");
  const today = getLocalDateOnly();
  const todayBit = 1 << new Date().getDay();
  const justToday = !!draft && !editingId && gymDraft && !!draft.justToday;
  /** Kids picked who already have a gym workout today (both will show on the gym screen). */
  const busyToday = !draft || !justToday ? [] : draft.memberIds.filter(id => gymRoutines.some(routine =>
    routine.memberId === id && (routine.date ? routine.date === today : (routine.days & todayBit) !== 0)));
  const when = !draft ? "" : justToday ? `only today, ${dateLabel(today, true)}` : draft.date ? `only ${dateLabel(draft.date, true)}` : draft.days === 0 ? ""
    : draft.days === 127 ? "every day" : `on ${(PRESETS.find(preset => preset.days === draft.days)?.label.toLowerCase()) ?? daysLabel(draft.days)}`;

  /** The add or change form: below the list for a new one, in place of its row for a change. */
  const form = (draft: Draft) => (
    <form ref={formRef} tabIndex={-1} aria-label={editingId ? `Change ${draft.name || "routine"}` : "New routine"} className="space-y-4 rounded-xl border border-primary/30 bg-primary/5 p-4 outline-none scroll-mt-20" onSubmit={event => { event.preventDefault(); void save(); }}>
      <div className="space-y-1">
        <p className="text-sm font-semibold" id="routine-shows-on">Shows on</p>
        <div className="grid grid-cols-[4fr_3fr] gap-1.5 sm:max-w-md sm:grid-cols-2" role="radiogroup" aria-labelledby="routine-shows-on">
          {([["kitchen", "Kitchen wall screen"], ["gym", "Gym screen"]] as const).map(([place, label]) => (
            <button key={place} type="button" role="radio" aria-checked={draft.showsOn === place} onClick={() => moveTo(place)}
              className={`min-h-11 rounded-lg border px-2 text-sm md:min-h-10 font-semibold ${draft.showsOn === place ? "border-primary bg-primary text-primary-foreground" : "border-border bg-background text-muted-foreground"}`}>
              {label}
            </button>
          ))}
        </div>
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        {forMany ? (
          <div className="space-y-1 text-sm font-semibold sm:col-span-2">
            <p id="routine-for">For</p>
            <div className="flex flex-wrap gap-1.5" role="group" aria-labelledby="routine-for">
              {kids.map(kid => {
                const id = String(kid.id);
                const on = draft.memberIds.includes(id);
                return (
                  <button key={id} type="button" aria-pressed={on}
                    onClick={() => setDraft({ ...draft, memberIds: on ? draft.memberIds.filter(kidId => kidId !== id) : [...draft.memberIds, id] })}
                    className={`flex min-h-11 items-center gap-1.5 rounded-full border px-3.5 md:min-h-10 text-sm font-semibold ${on ? "border-primary bg-primary text-primary-foreground" : "border-border bg-background text-foreground"}`}>
                    {on && <Check className="h-3.5 w-3.5" aria-hidden="true" />}
                    {kid.name}
                  </button>
                );
              })}
            </div>
            {(kids.length > 1 || draft.memberIds.length === 0) && <p className="text-xs font-normal text-muted-foreground">
              {draft.memberIds.length === 0 ? "Pick who it's for." : draft.memberIds.length > 1 ? "Each kid gets their own copy, changed on its own."
                : `Pick more kids to give each the same ${gymDraft ? "workout" : "routine"}.`}
            </p>}
          </div>
        ) : (
          <label className="space-y-1 text-sm font-semibold">
            <span className="block">Kid</span>
            <NativeSelect value={draft.memberId} onChange={event => setDraft({ ...draft, memberId: event.target.value })} className="w-full md:h-10">
              {kids.map(kid => <option key={kid.id} value={String(kid.id)}>{kid.name}</option>)}
            </NativeSelect>
          </label>
        )}
        <label className="space-y-1 text-sm font-semibold">
          <span className="block">Name</span>
          <Input value={draft.name} maxLength={40} placeholder={gymDraft ? "Workout" : "Morning"} onChange={event => setDraft({ ...draft, name: event.target.value })} />
        </label>
      </div>
      {gymDraft ? (
        <div className="flex flex-wrap gap-x-8 gap-y-3">
          <div className="space-y-1 text-sm font-semibold">
            <p id="routine-sets">Sets</p>
            <div className="flex gap-1.5" role="radiogroup" aria-labelledby="routine-sets">
              {SETS.map(count => (
                <button key={count} type="button" role="radio" aria-checked={draft.sets === count} aria-label={`${count} set${count === 1 ? "" : "s"}`}
                  onClick={() => setDraft({ ...draft, sets: count })}
                  className={`h-11 w-11 rounded-lg text-sm md:h-10 md:w-10 font-bold ${draft.sets === count ? "bg-primary text-primary-foreground" : "border border-border bg-background text-muted-foreground"}`}>
                  {count}
                </button>
              ))}
            </div>
          </div>
          <label className="space-y-1 text-sm font-semibold">
            <span className="block">Stars for finishing all sets</span>
            <Input type="number" inputMode="numeric" className="w-28" min={0} max={1000} value={draft.points} onChange={event => setDraft({ ...draft, points: event.target.value, pointsSet: true })} />
          </label>
        </div>
      ) : (
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
          <label className="space-y-1 text-sm font-semibold">
            <span className="block">From</span>
            <Input type="time" value={draft.startsAt} required onChange={event => setDraft({ ...draft, startsAt: event.target.value })} />
          </label>
          <label className="space-y-1 text-sm font-semibold">
            <span className="block">Until</span>
            <Input type="time" value={draft.endsAt} required onChange={event => setDraft({ ...draft, endsAt: event.target.value })} />
          </label>
          <label className="col-span-2 space-y-1 text-sm font-semibold sm:col-span-1">
            <span className="block">Stars for finishing</span>
            <Input type="number" inputMode="numeric" min={0} max={1000} value={draft.points} onChange={event => setDraft({ ...draft, points: event.target.value, pointsSet: true })} />
          </label>
        </div>
      )}
      {!gymDraft && draft.startsAt >= draft.endsAt && <p className="text-xs font-semibold text-destructive">It has to end after it starts, on the same day.</p>}

      {draft.date ? (
        <div className="space-y-1">
          <p className="text-sm font-semibold">Day</p>
          <p className="text-sm text-foreground">Only {dateLabel(draft.date, true)}. It won't come back next week.</p>
        </div>
      ) : <div className="space-y-2">
        <p className="text-sm font-semibold" id="routine-days">Days</p>
        <div className="flex gap-1.5" role="group" aria-labelledby="routine-days">
          {DAY_LETTERS.map((letter, index) => {
            const on = (draft.days & (1 << index)) !== 0;
            return (
              <button key={index} type="button" aria-pressed={on} aria-label={DAY_NAMES[index]}
                // From "Just today", a weekday makes it weekly on that day alone.
                onClick={() => setDraft({ ...draft, justToday: false, days: justToday ? 1 << index : draft.days ^ (1 << index) })}
                className={`h-9 w-9 rounded-full text-sm font-bold ${on && justToday ? "border-2 border-primary bg-background text-primary" : on ? "bg-primary text-primary-foreground" : "border border-border bg-background text-muted-foreground"}`}>
                {letter}
              </button>
            );
          })}
        </div>
        <div className="flex flex-wrap gap-1.5">
          {/* A new gym workout can be for today only (it won't come back next week). */}
          {!editingId && gymDraft && (
            <button type="button" aria-pressed={justToday} onClick={() => setDraft({ ...draft, justToday: true, days: todayBit })}
              className={`min-h-11 rounded-full border px-3 py-1 text-xs md:min-h-9 font-semibold ${justToday ? "border-primary bg-primary text-primary-foreground" : "border-border text-muted-foreground"}`}>
              Just today
            </button>
          )}
          {PRESETS.map(preset => (
            <button key={preset.label} type="button" onClick={() => setDraft({ ...draft, justToday: false, days: preset.days })}
              className={`min-h-11 rounded-full border px-3 py-1 text-xs md:min-h-9 font-semibold ${!justToday && draft.days === preset.days ? "border-primary bg-primary text-primary-foreground" : "border-border text-muted-foreground"}`}>
              {preset.label}
            </button>
          ))}
        </div>
        {justToday && <p className="text-pretty text-sm text-muted-foreground">Only today, {dateLabel(today, true)}. It won't come back next week.</p>}
        {busyToday.length > 0 && <p className="text-pretty text-sm text-muted-foreground">{names(busyToday)} already {busyToday.length === 1 ? "has" : "have"} a gym workout today. Both will show.</p>}
      </div>}

      <div className="space-y-2">
        <p className="flex items-center gap-2 text-sm font-semibold"><ListOrdered className="h-4 w-4" /> {gymDraft ? "Exercises, in order" : "Steps, in order"}</p>
        {gymDraft && <p className="flex items-start gap-1.5 text-sm text-muted-foreground"><Trophy className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" /> Kids type their score on the gym screen and try to beat it.</p>}
        <ol className="space-y-2">
          {draft.steps.map((step, index) => {
            const Icon = routineIcon(step.icon);
            return (
              <li key={index} className="space-y-2 rounded-lg border border-border bg-background p-2">
                {/* Where it's narrow the words get the first line to themselves; moving and removing go beside the cold-day tick. */}
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                  <button type="button" onClick={() => setIconFor(iconFor === index ? null : index)} aria-label={`Picture: ${ROUTINE_ICON_SET[step.icon]?.label ?? step.icon}. Change`} aria-expanded={iconFor === index}
                    className="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg border border-border bg-muted/40">
                    <Icon className="h-5 w-5" />
                  </button>
                  <StepText value={step.text} placeholder={gymDraft ? "10 push-ups" : "Brush teeth"} label={`${gymDraft ? "Exercise" : "Step"} ${index + 1}`} onChange={text => setStep(index, { text })} />
                  <div className="order-last -mr-2 flex shrink-0 items-center lg:mr-0">
                    <button type="button" disabled={index === 0} onClick={() => moveStep(index, -1)} aria-label="Move up" className="flex h-11 w-9 shrink-0 items-center justify-center rounded-lg text-muted-foreground disabled:opacity-30"><ArrowUp className="h-4 w-4" /></button>
                    <button type="button" disabled={index === draft.steps.length - 1} onClick={() => moveStep(index, 1)} aria-label="Move down" className="flex h-11 w-9 shrink-0 items-center justify-center rounded-lg text-muted-foreground disabled:opacity-30"><ArrowDown className="h-4 w-4" /></button>
                    <button type="button" disabled={draft.steps.length === 1} onClick={() => { setDraft({ ...draft, steps: draft.steps.filter((_, i) => i !== index) }); setIconFor(null); }} aria-label={gymDraft ? "Remove exercise" : "Remove step"} className="flex h-11 w-9 shrink-0 items-center justify-center rounded-lg text-muted-foreground hover:text-destructive disabled:opacity-30"><X className="h-4 w-4" /></button>
                  </div>
                  {!gymDraft && <label className="flex min-h-11 min-w-0 flex-1 cursor-pointer items-center gap-2 pl-1 text-sm leading-tight text-muted-foreground lg:min-h-9 lg:basis-full">
                    <input type="checkbox" className="h-4 w-4 shrink-0 accent-primary" checked={step.onlyWhen === "snow_or_cold"}
                      onChange={event => setStep(index, { onlyWhen: event.target.checked ? "snow_or_cold" : null })} />
                    <Snowflake className="h-4 w-4 shrink-0" aria-hidden="true" />
                    Only on snowy or cold days
                    <span className="hidden text-xs lg:inline">(snow, snow on the ground, or a low under 32°F)</span>
                  </label>}
                  {gymDraft && (
                    <NativeSelect size="sm" aria-label={`Keep score for exercise ${index + 1}`} value={step.keepScore ?? ""} className="flex-[1_1_8.25rem] lg:w-40 lg:flex-none"
                      onChange={event => setStep(index, { keepScore: KEEP_SCORE_CHOICES.find(choice => choice.value === event.target.value)?.value ?? null })}>
                      {KEEP_SCORE_CHOICES.map(choice => <option key={choice.label} value={choice.value ?? ""}>{choice.label}</option>)}
                    </NativeSelect>
                  )}
                  {/* A game played once: it shows after the last set, and the stars are paid when it's done. */}
                  {gymDraft && (
                    <label className="flex min-h-11 cursor-pointer items-center gap-2 pl-1 text-sm leading-tight text-muted-foreground lg:min-h-9">
                      <input type="checkbox" className="h-4 w-4 shrink-0 accent-primary" checked={!!step.onceAtEnd} aria-label={`Exercise ${index + 1} once at the end`}
                        onChange={event => setStep(index, { onceAtEnd: event.target.checked })} />
                      Once at the end
                    </label>
                  )}
                </div>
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
          <Button type="button" variant="outline" size="sm" className="h-11 md:h-9" onClick={() => setDraft({ ...draft, steps: [...draft.steps, { text: "", icon: "star", auto: true }] })}>
            <Plus className="mr-1 h-4 w-4" /> {gymDraft ? "Add an exercise" : "Add a step"}
          </Button>
        )}
      </div>

      <p className="text-sm" aria-live="polite">
        <span className="font-semibold">For </span>
        {forWhom ? <span className="font-semibold text-foreground">{forWhom}</span> : <span className="text-destructive">nobody yet</span>}
        <span className="font-semibold">{" · "}</span>
        {when ? <span className="text-foreground">{when}</span> : <span className="text-destructive">no day picked</span>}
      </p>
      {triedSave && missing.length > 0
        ? <p role="alert" className="text-sm font-semibold text-destructive">Before saving: {missing.join(", ")}.</p>
        : error && <p role="alert" className="text-sm font-semibold text-destructive">{error}</p>}
      <div className="flex gap-2">
        <Button type="submit" className="h-11 md:h-10" disabled={busy}>
          {busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
          {editingId ? "Save" : draft.memberIds.length > 1 ? `Add for ${draft.memberIds.length} kids` : gymDraft ? "Add workout" : "Add routine"}
        </Button>
        <Button type="button" variant="outline" className="h-11 md:h-10" onClick={() => { setDraft(null); setEditingId(null); setError(null); setTriedSave(false); }}>Cancel</Button>
      </div>
    </form>
  );

  const row = (routine: Routine) => {
    const kid = kidById.get(routine.memberId);
    const gym = placeOf(routine) === "gym";
    const others = kids.filter(other => String(other.id) !== routine.memberId);
    const things = gym ? "exercise" : "step";
    if (draft && editingId === routine.id) return <li key={routine.id} className="p-2 sm:p-3">{form(draft)}</li>;
    return (
      <li key={routine.id} className="px-3 py-3 sm:px-4">
        {/* Until there's room for one line, the buttons share the pictures' line under the name rather than squeezing it. */}
        <div className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-2 sm:gap-x-3">
          <PersonAvatar memberId={kid?.id} name={kid?.name ?? "?"} color={kid?.color} label={kid ? kid.name.charAt(0) : "?"} lettersOnly={!kid} className="h-8 w-8 shrink-0 self-start text-xs font-bold lg:row-span-2 lg:self-center" decorative />
          <div className="col-span-2 min-w-0 lg:col-span-1">
            <p className="break-words font-semibold text-foreground">{routine.name}{kid ? ` · ${kid.name}` : ""}</p>
            <p className="text-xs text-muted-foreground">
              {gym
                ? `${routine.date ? `Only ${dateLabel(routine.date)}` : daysLabel(routine.days)} · ${routine.sets ?? SETS_DEFAULT} set${(routine.sets ?? SETS_DEFAULT) === 1 ? "" : "s"}`
                : `${timeLabel(routine.startsAt)}–${timeLabel(routine.endsAt)} · ${daysLabel(routine.days)}`}
              {` · ${routine.steps.length} ${things}${routine.steps.length === 1 ? "" : "s"}`}
              {routine.points > 0 ? ` · ${routine.points}\u00a0★` : ""}
            </p>
          </div>
          <div className="col-start-2 row-start-2 flex flex-wrap gap-1 text-muted-foreground lg:mt-1">
            {routine.steps.slice(0, 10).map(step => { const Icon = routineIcon(step.icon); return <Icon key={step.id} className="h-3.5 w-3.5" aria-hidden="true" />; })}
          </div>
          {canEdit && (
            <div className="col-start-3 row-start-2 flex shrink-0 items-center lg:row-span-2 lg:row-start-1">
              {gym && others.length > 0 && (
                <button type="button" className="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg text-muted-foreground hover:bg-muted"
                  aria-label={`Copy ${routine.name} to other kids`} aria-expanded={copyFor === routine.id}
                  onClick={() => { setCopyFor(copyFor === routine.id ? null : routine.id); setCopyKids([]); setNotice(null); setError(null); }}>
                  <Copy className="h-4 w-4" />
                </button>
              )}
              <button type="button" className="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg text-muted-foreground hover:bg-muted" aria-label={`Edit ${routine.name}`} onClick={() => edit(routine)}>
                <Pencil className="h-4 w-4" />
              </button>
              <button type="button" disabled={busy}
                className="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
                aria-label={`Delete ${routine.name}`}
                onClick={() => { if (window.confirm(`Delete "${routine.name}"${kid ? ` for ${kid.name}` : ""}? Its streak goes too.`)) void send(`/api/routines/${encodeURIComponent(routine.id)}`, "DELETE"); }}>
                <Trash2 className="h-4 w-4" />
              </button>
            </div>
          )}
        </div>
        {copyFor === routine.id && (
          <div className="mt-3 space-y-2 rounded-lg border border-border bg-muted/30 p-3">
            <p className="text-sm font-semibold">Copy to…</p>
            <p className="text-xs text-muted-foreground">Each kid gets their own copy, changed on its own.</p>
            <div className="flex flex-wrap gap-1.5" role="group" aria-label="Kids">
              {others.map(other => {
                const id = String(other.id);
                const already = hasIt(routine, id);
                const on = copyKids.includes(id);
                return (
                  <button key={id} type="button" disabled={already} aria-pressed={on}
                    onClick={() => setCopyKids(on ? copyKids.filter(kidId => kidId !== id) : [...copyKids, id])}
                    className={`flex min-h-11 items-center gap-1.5 rounded-full border px-3.5 text-sm md:min-h-9 font-semibold disabled:opacity-50 ${on ? "border-primary bg-primary text-primary-foreground" : "border-border bg-background text-foreground"}`}>
                    {on && <Check className="h-3.5 w-3.5" aria-hidden="true" />}
                    {other.name.split(" ")[0]}{already ? " · has it" : ""}
                  </button>
                );
              })}
            </div>
            <div className="flex gap-2">
              <Button type="button" size="sm" className="h-11 md:h-9" disabled={busy || copyKids.length === 0} onClick={() => void copy(routine)}>
                {busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                Copy
              </Button>
              <Button type="button" size="sm" variant="outline" className="h-11 md:h-9" onClick={() => { setCopyFor(null); setCopyKids([]); }}>Cancel</Button>
            </div>
          </div>
        )}
      </li>
    );
  };

  return (
    <div className="space-y-4">
      <div className="space-y-1 text-sm text-muted-foreground">
        <p>Kitchen routines show on the wall screen during their time.</p>
        <p className="flex items-start gap-1.5"><Dumbbell className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" /> Gym workouts show on the gym screen all day.</p>
      </div>

      {routines === null && !error && <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />}
      {kids.length === 0 && <p className="rounded-xl bg-muted/50 px-4 py-3 text-sm text-muted-foreground">Routines are for kids. <Link href="/people?view=family#family-members" className="font-semibold text-primary hover:underline">Add a kid under Your family</Link> first.</p>}
      {routines && routines.length === 0 && !draft && kids.length > 0 && (
        <p className="rounded-xl bg-muted/50 px-4 py-3 text-sm text-muted-foreground">No routines yet. Start from a morning, after-school, bedtime or gym one below.</p>
      )}

      {/* With a gym workout, the two places get a heading each; without, the list looks as it always did. */}
      {kitchenRoutines.length > 0 && (
        <div className="space-y-2">
          {gymRoutines.length > 0 && <p className="text-sm font-semibold text-foreground">Kitchen wall screen</p>}
          <ul className="divide-y divide-border rounded-xl border border-border">{kitchenRoutines.map(row)}</ul>
        </div>
      )}
      {gymRoutines.length > 0 && (
        <div className="space-y-2">
          <p className="flex items-center gap-1.5 text-sm font-semibold text-foreground"><Dumbbell className="h-4 w-4" aria-hidden="true" /> Gym screen</p>
          <ul className="divide-y divide-border rounded-xl border border-border">{gymRoutines.map(row)}</ul>
        </div>
      )}

      {canEdit && gymRoutines.length > 0 && <KidBestsList colors={new Map(kids.map(kid => [String(kid.id), kid.color]))} refreshKey={routines} />}

      {draft && !editingId && form(draft)}

      {notice && <p role="status" className="text-sm font-semibold text-foreground">{notice}</p>}
      {error && !draft && <p role="alert" className="text-sm font-semibold text-destructive">{error}</p>}

      {canEdit && !draft && kids.length > 0 && (
        <div className="flex flex-wrap gap-2">
          {STARTERS.map(starter => (
            <Button key={starter.name} type="button" variant="outline" className="h-11 md:h-10" onClick={() => start(starter)}>
              {starter.showsOn === "gym" ? <Dumbbell className="mr-2 h-4 w-4" /> : <Plus className="mr-2 h-4 w-4" />} {starter.label ?? starter.name}
            </Button>
          ))}
        </div>
      )}
      {!canEdit && <p className="text-xs text-muted-foreground">Only a parent with a linked account can change routines.</p>}
      <p className="flex items-center gap-1.5 text-xs text-muted-foreground"><Flame className="h-3.5 w-3.5 shrink-0" /> A streak counts the days in a row a routine was finished; a missed day starts it over.</p>
    </div>
  );
}
