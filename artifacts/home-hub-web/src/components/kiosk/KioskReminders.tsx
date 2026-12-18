import { useEffect, useState } from "react";
import { BellRing, Check, Loader2 } from "lucide-react";
import { announce } from "@/lib/kioskAudio";
import { joinNames, reminderAnnouncements, sameReminderKey } from "@/lib/kioskReminderSpeech";
import { personColor, personStyle } from "@/lib/personColors";
import { PersonAvatar } from "@/components/PersonAvatar";

export interface KioskReminder {
  id: string;
  title: string;
  time: string; // "HH:MM" on the screen's clock
  personName: string | null;
  personColor: string | null;
  personInitials: string | null;
  doneToday: boolean;
}

/** A reminder stays up for this long after its time if nobody taps Done. */
const ACTIVE_FOR_MIN = 180;
/** Full cards at most; any more due at once get a compact row each. */
const MAX_FULL_CARDS = 2;
const ANNOUNCED_KEY = "kiosk-announced-reminders";

export function reminderTimeLabel(time: string): string {
  const [hour, minute] = time.split(":").map(Number);
  return `${hour % 12 || 12}:${String(minute).padStart(2, "0")} ${hour < 12 ? "AM" : "PM"}`;
}

/** Minutes since the reminder's time today; negative if it's still to come. */
export function minutesSince(time: string, now: Date): number {
  const [hour, minute] = time.split(":").map(Number);
  return now.getHours() * 60 + now.getMinutes() - (hour * 60 + minute);
}

export function activeReminders(reminders: KioskReminder[], now: Date): KioskReminder[] {
  return reminders.filter(reminder => {
    if (reminder.doneToday) return false;
    const since = minutesSince(reminder.time, now);
    return since >= 0 && since <= ACTIVE_FOR_MIN;
  });
}

function readAnnounced(today: string): Set<string> {
  try {
    const stored = JSON.parse(localStorage.getItem(ANNOUNCED_KEY) ?? "{}") as { day?: string; keys?: string[] };
    return new Set(stored.day === today ? stored.keys ?? [] : []);
  } catch {
    return new Set();
  }
}

/**
 * Chimes and speaks each reminder when its time comes, and once more if it's
 * still waiting ten minutes later (only if it was said the first time, so
 * opening the screen late never nags about something it never announced).
 * Reminders with the same words at the same time (one per kid) are said once,
 * together (lib/kioskReminderSpeech.ts). What has been said is kept per
 * reminder and day in localStorage so a reload doesn't say it twice.
 */
export function useReminderAnnouncements(active: KioskReminder[], now: Date, today: string): void {
  useEffect(() => {
    const announced = readAnnounced(today);
    const { lines, said } = reminderAnnouncements(active, now, announced);
    if (lines.length === 0) return;
    for (const key of said) announced.add(key);
    localStorage.setItem(ANNOUNCED_KEY, JSON.stringify({ day: today, keys: [...announced] }));
    // One chime, then each line in turn (speech queues itself).
    void announce(lines.join(". "));
  }, [active, now, today]);
}

function ReminderCard({ reminder, onDone, compact = false, slim = false }: {
  reminder: KioskReminder; onDone: (id: string) => Promise<string | null>; compact?: boolean;
  /** A short or landscape screen: a little less padding so the tab below keeps its room. */
  slim?: boolean;
}) {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const color = reminder.personColor ?? "#6366f1";
  const markDone = async () => {
    setSaving(true);
    setError(null);
    const problem = await onDone(reminder.id);
    if (problem) { setError(problem); setSaving(false); }
  };
  if (compact) {
    return (
      <li className={`flex min-w-0 items-center gap-4 rounded-2xl border-l-8 bg-card pl-4 pr-2 ${slim ? "py-1.5" : "py-2"} shadow-md shadow-black/5 dark:ring-1 dark:ring-white/15`} style={{ borderLeftColor: color }}>
        <span className="w-24 shrink-0 text-base font-medium tabular-nums text-muted-foreground">{reminderTimeLabel(reminder.time)}</span>
        <span className="min-w-0 flex-1 break-words text-xl leading-snug">
          {reminder.title}{reminder.personName && <span className="text-lg text-muted-foreground"> · {reminder.personName}</span>}
        </span>
        {error && <span role="alert" className="text-base font-medium text-destructive dark:text-red-200">{error}</span>}
        <button
          type="button"
          disabled={saving}
          onClick={() => void markDone()}
          aria-label={`${reminder.title} is done`}
          className={`flex shrink-0 items-center gap-2 rounded-full bg-emerald-600 px-5 text-base min-h-12 font-semibold text-white active:bg-emerald-700`}
        >
          {saving ? <Loader2 className="h-5 w-5 animate-spin" /> : <Check className="h-5 w-5" />}
          Done
        </button>
      </li>
    );
  }
  return (
    <li
      className={`col-span-full flex items-center gap-5 rounded-[1.75rem] border-2 bg-card shadow-xl ${slim ? "px-5 py-3" : "p-5"} shadow-black/10 ring-1 ring-transparent dark:ring-white/20 motion-safe:animate-in motion-safe:slide-in-from-top-4`}
      style={{ borderColor: personColor(color) }}
    >
      {reminder.personName ? (
        <PersonAvatar
          name={reminder.personName}
          color={color}
          label={reminder.personInitials ?? reminder.personName.charAt(0).toUpperCase()}
          className="h-14 w-14 shrink-0 text-xl font-semibold ring-2 ring-white/0 dark:ring-white/40 motion-safe:animate-pulse"
          decorative
        />
      ) : (
        <span
          className="flex h-14 w-14 shrink-0 items-center justify-center rounded-full text-xl font-semibold ring-2 ring-white/0 dark:ring-white/40 motion-safe:animate-pulse"
          style={personStyle(color)}
          aria-hidden
        >
          {reminder.personInitials ?? <BellRing className="h-7 w-7" />}
        </span>
      )}
      <div className="min-w-0 flex-1">
        <p className="text-sm font-semibold uppercase tracking-[0.12em] text-muted-foreground">
          {reminderTimeLabel(reminder.time)}{reminder.personName ? ` · ${reminder.personName}` : ""}
        </p>
        <p className={`break-words font-semibold leading-tight ${slim ? "text-xl" : "text-2xl"}`}>{reminder.title}</p>
        {error && <p role="alert" className="mt-2 rounded-xl bg-destructive/10 px-3 py-1.5 text-lg font-medium text-destructive dark:bg-destructive/25 dark:text-red-200">{error}</p>}
      </div>
      <button
        type="button"
        disabled={saving}
        onClick={() => void markDone()}
        aria-label={`${reminder.title} is done`}
        className={`flex shrink-0 items-center gap-2 rounded-full bg-emerald-600 px-6 text-lg ${slim ? "min-h-12" : "min-h-14"} font-semibold text-white shadow-md shadow-emerald-600/30 active:bg-emerald-700`}
      >
        {saving ? <Loader2 className="h-6 w-6 animate-spin" /> : <Check className="h-6 w-6" />}
        Done
      </button>
    </li>
  );
}

/**
 * Reminders with the same words and time are one card (owner, 2026-12-17:
 * three kids' "Pack your swim bag" were three cards, and were said three
 * times). Each person still ticks their own: one Done per name.
 */
export function groupSameReminders<R extends { title: string; time: string }>(reminders: R[]): R[][] {
  const byKey = new Map<string, R[]>();
  for (const reminder of reminders) {
    const key = sameReminderKey(reminder);
    byKey.set(key, [...(byKey.get(key) ?? []), reminder]);
  }
  return [...byKey.values()];
}

/** One person's Done on a shared reminder's card: their first name with a check. */
function PersonDone({ reminder, onDone, slim }: { reminder: KioskReminder; onDone: (id: string) => Promise<string | null>; slim: boolean }) {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const name = (reminder.personName ?? "Everyone").trim().split(/\s+/)[0];
  const markDone = async () => {
    setSaving(true);
    setError(null);
    const problem = await onDone(reminder.id);
    if (problem) { setError(problem); setSaving(false); }
  };
  return (
    <span className="flex shrink-0 items-center gap-2">
      {error && <span role="alert" className="max-w-[10rem] text-sm font-medium leading-tight text-destructive dark:text-red-200">{error}</span>}
      <button type="button" disabled={saving} onClick={() => void markDone()} aria-label={`${reminder.title} is done for ${name}`}
        className={`flex shrink-0 items-center gap-1.5 rounded-full bg-emerald-600 pl-3 pr-4 text-base font-semibold text-white active:bg-emerald-700 ${slim ? "min-h-12" : "min-h-14"}`}>
        {saving ? <Loader2 className="h-5 w-5 animate-spin" /> : <Check className="h-5 w-5" />}
        {name}
      </button>
    </span>
  );
}

/** Several people's reminder with the same words and time: one card, one Done per person. */
function ReminderGroupCard({ group, onDone, compact = false, slim = false }: {
  group: KioskReminder[]; onDone: (id: string) => Promise<string | null>; compact?: boolean; slim?: boolean;
}) {
  const first = group[0];
  const names = joinNames(group.map(reminder => (reminder.personName ?? "Everyone").trim().split(/\s+/)[0]));
  const dones = <span className="flex shrink-0 items-center gap-2">{group.map(reminder => <PersonDone key={reminder.id} reminder={reminder} onDone={onDone} slim={slim || compact} />)}</span>;
  if (compact) {
    return (
      <li className={`flex min-w-0 items-center gap-4 rounded-2xl border-l-8 border-l-primary bg-card pl-4 pr-2 ${slim ? "py-1.5" : "py-2"} shadow-md shadow-black/5 dark:ring-1 dark:ring-white/15`}>
        <span className="w-24 shrink-0 text-base font-medium tabular-nums text-muted-foreground">{reminderTimeLabel(first.time)}</span>
        <span className="min-w-0 flex-1 break-words text-xl leading-snug">{first.title}</span>
        {dones}
      </li>
    );
  }
  return (
    <li className={`col-span-full flex items-center gap-5 rounded-[1.75rem] border-2 border-primary/60 bg-card shadow-xl ${slim ? "px-5 py-3" : "p-5"} shadow-black/10 ring-1 ring-transparent dark:ring-white/20 motion-safe:animate-in motion-safe:slide-in-from-top-4`}>
      <span className="flex shrink-0 -space-x-3" aria-hidden>
        {group.slice(0, 4).map(reminder => reminder.personName ? (
          <PersonAvatar key={reminder.id} name={reminder.personName} color={reminder.personColor ?? "#6366f1"}
            label={reminder.personInitials ?? reminder.personName.charAt(0).toUpperCase()}
            className="h-12 w-12 shrink-0 text-lg font-semibold ring-2 ring-card" decorative />
        ) : (
          <span key={reminder.id} className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full bg-primary text-primary-foreground ring-2 ring-card"><BellRing className="h-6 w-6" /></span>
        ))}
      </span>
      <div className="min-w-0 flex-1">
        <p className="break-words text-sm font-semibold uppercase tracking-[0.12em] text-muted-foreground">{reminderTimeLabel(first.time)} · {names}</p>
        <p className={`break-words font-semibold leading-tight ${slim ? "text-xl" : "text-2xl"}`}>{first.title}</p>
      </div>
      {dones}
    </li>
  );
}

/** Reminders whose time has come, pinned above whatever tab is showing. */
export function ReminderAlerts({ reminders, onDone, short = false, wide = false }: {
  reminders: KioskReminder[]; onDone: (id: string) => Promise<string | null>;
  /**
   * A short or landscape screen: one full card, slimmer, and the
   * rest as compact rows, two to a line when it's also wide, so a few
   * reminders at once don't push the tab below off the screen.
   */
  short?: boolean; wide?: boolean;
}) {
  if (reminders.length === 0) return null;
  const maxFull = short ? 1 : MAX_FULL_CARDS;
  const groups = groupSameReminders(reminders);
  return (
    <ul className={`mx-6 mb-3 grid ${short ? "gap-2" : "gap-3"} ${short && wide ? "grid-cols-2" : "grid-cols-1"}`} aria-live="polite" aria-label="Reminders">
      {groups.map((group, index) => group.length > 1
        ? <ReminderGroupCard key={group[0].id} group={group} onDone={onDone} compact={index >= maxFull} slim={short} />
        : <ReminderCard key={group[0].id} reminder={group[0]} onDone={onDone} compact={index >= maxFull} slim={short} />)}
    </ul>
  );
}
