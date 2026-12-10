import { useEffect, useState } from "react";
import { BellRing, Check, Loader2 } from "lucide-react";
import { announce } from "@/lib/kioskAudio";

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
/** Say it again this long after the first time if it's still up. */
const NAG_AFTER_MIN = 10;
/** Full cards at most; any more due at once get a compact row each. */
const MAX_FULL_CARDS = 2;
/** Only speak a reminder this fresh, so reloading the page at 9 PM doesn't replay 7:30. */
const SPEAK_WITHIN_MIN = 3;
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

function spokenText(reminder: KioskReminder, again: boolean): string {
  const lead = reminder.personName ? `${reminder.personName}, ` : again ? "" : "Reminder: ";
  return again ? `${lead}don't forget: ${reminder.title}` : `${lead}${reminder.title}`;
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
 * opening the screen late never nags about something it never announced). What has been said is kept per day in
 * localStorage so a reload doesn't say it twice.
 */
export function useReminderAnnouncements(active: KioskReminder[], now: Date, today: string): void {
  useEffect(() => {
    const announced = readAnnounced(today);
    const queue: string[] = [];
    for (const reminder of active) {
      const since = minutesSince(reminder.time, now);
      const firstKey = `${reminder.id}:first`;
      const nagKey = `${reminder.id}:nag`;
      if (!announced.has(firstKey) && since <= SPEAK_WITHIN_MIN) {
        announced.add(firstKey);
        queue.push(spokenText(reminder, false));
      } else if (announced.has(firstKey) && !announced.has(nagKey) && since >= NAG_AFTER_MIN && since <= NAG_AFTER_MIN + SPEAK_WITHIN_MIN) {
        announced.add(nagKey);
        queue.push(spokenText(reminder, true));
      }
    }
    if (queue.length === 0) return;
    localStorage.setItem(ANNOUNCED_KEY, JSON.stringify({ day: today, keys: [...announced] }));
    // One chime, then each reminder in turn (speech queues itself).
    void announce(queue.join(". "));
  }, [active, now, today]);
}

function ReminderCard({ reminder, onDone, compact = false }: { reminder: KioskReminder; onDone: (id: string) => Promise<string | null>; compact?: boolean }) {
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
      <li className="flex items-center gap-4 rounded-2xl border-l-8 bg-card py-2 pl-4 pr-2 shadow-md shadow-black/5 dark:ring-1 dark:ring-white/15" style={{ borderLeftColor: color }}>
        <span className="w-24 shrink-0 text-lg font-bold tabular-nums text-muted-foreground">{reminderTimeLabel(reminder.time)}</span>
        <span className="min-w-0 flex-1 truncate text-xl font-semibold">
          {reminder.title}{reminder.personName && <span className="text-lg font-medium text-muted-foreground"> · {reminder.personName}</span>}
        </span>
        {error && <span role="alert" className="text-lg font-bold text-destructive dark:text-red-200">{error}</span>}
        <button
          type="button"
          disabled={saving}
          onClick={() => void markDone()}
          aria-label={`${reminder.title} is done`}
          className="flex min-h-14 shrink-0 items-center gap-2 rounded-full bg-emerald-600 px-5 text-lg font-bold text-white active:bg-emerald-700"
        >
          {saving ? <Loader2 className="h-6 w-6 animate-spin" /> : <Check className="h-6 w-6" />}
          Done
        </button>
      </li>
    );
  }
  return (
    <li
      className="flex items-center gap-5 rounded-[1.75rem] border-2 bg-card p-5 shadow-xl shadow-black/10 ring-1 ring-transparent dark:ring-white/20 motion-safe:animate-in motion-safe:slide-in-from-top-4"
      style={{ borderColor: color }}
    >
      <span
        className="flex h-16 w-16 shrink-0 items-center justify-center rounded-full text-2xl font-bold text-white ring-2 ring-white/0 dark:ring-white/40 motion-safe:animate-pulse"
        style={{ backgroundColor: color }}
        aria-hidden
      >
        {reminder.personInitials ?? <BellRing className="h-8 w-8" />}
      </span>
      <div className="min-w-0 flex-1">
        <p className="text-lg font-bold uppercase tracking-[0.12em] text-muted-foreground">
          {reminderTimeLabel(reminder.time)}{reminder.personName ? ` · ${reminder.personName}` : ""}
        </p>
        <p className="text-3xl font-bold leading-tight">{reminder.title}</p>
        {error && <p role="alert" className="mt-2 rounded-xl bg-destructive/10 px-3 py-1.5 text-xl font-bold text-destructive dark:bg-destructive/25 dark:text-red-200">{error}</p>}
      </div>
      <button
        type="button"
        disabled={saving}
        onClick={() => void markDone()}
        aria-label={`${reminder.title} is done`}
        className="flex min-h-20 shrink-0 items-center gap-2 rounded-full bg-emerald-600 px-7 text-2xl font-bold text-white shadow-md shadow-emerald-600/30 active:bg-emerald-700"
      >
        {saving ? <Loader2 className="h-7 w-7 animate-spin" /> : <Check className="h-7 w-7" />}
        Done
      </button>
    </li>
  );
}

/** Reminders whose time has come, pinned above whatever tab is showing. */
export function ReminderAlerts({ reminders, onDone }: { reminders: KioskReminder[]; onDone: (id: string) => Promise<string | null> }) {
  if (reminders.length === 0) return null;
  return (
    <ul className="mx-6 mb-3 space-y-3" aria-live="polite" aria-label="Reminders">
      {reminders.map((reminder, index) => (
        <ReminderCard key={reminder.id} reminder={reminder} onDone={onDone} compact={index >= MAX_FULL_CARDS} />
      ))}
    </ul>
  );
}
