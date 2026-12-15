import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";

type ReminderSetting = { enabled: boolean; remindAt: string; available: boolean };

export const WORKOUT_REMINDER_KEY = ["workout-reminder"] as const;

/** 05:00 to 22:45 in 15-minute steps (the server takes any minute from 05:00 to 22:59). */
const TIMES = Array.from({ length: (23 - 5) * 4 }, (_, index) => {
  const minutes = 5 * 60 + index * 15;
  return `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
});

function timeLabel(value: string): string {
  const [hours, minutes] = value.split(":").map(Number);
  const suffix = hours >= 12 ? "PM" : "AM";
  return `${hours % 12 || 12}:${String(minutes).padStart(2, "0")} ${suffix}`;
}

export async function readWorkoutReminder(): Promise<ReminderSetting> {
  const response = await fetch("/api/workout-reminder", { credentials: "include", cache: "no-store" });
  if (!response.ok) throw new Error(String(response.status));
  return response.json();
}

/**
 * Your own "Mark your workout" reminder: off until you turn it on. One push
 * per planned workout of yours that isn't checked off by the time you pick.
 */
export function WorkoutReminderSetting() {
  const queryClient = useQueryClient();
  const query = useQuery({ queryKey: WORKOUT_REMINDER_KEY, queryFn: readWorkoutReminder, retry: false });
  const [draft, setDraft] = useState<ReminderSetting | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { if (query.data) setDraft(query.data); }, [query.data]);

  const save = async (next: { enabled: boolean; remindAt: string }) => {
    setSaving(true);
    setError(null);
    const before = draft;
    setDraft(current => current ? { ...current, ...next } : current);
    try {
      const response = await fetch("/api/workout-reminder", {
        method: "PUT",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(next),
      });
      if (!response.ok) {
        const body = await response.json().catch(() => ({}));
        throw new Error(typeof body?.error === "string" ? body.error : "Couldn't save that. Try again.");
      }
      queryClient.setQueryData(WORKOUT_REMINDER_KEY, await response.json());
    } catch (err) {
      setDraft(before);
      setError(err instanceof Error ? err.message : "Couldn't save that. Try again.");
    } finally {
      setSaving(false);
    }
  };

  // Workouts are parents' own; anyone else gets nothing here.
  if (query.isError) return null;
  if (!draft) return <div className="h-14 animate-pulse rounded-xl bg-muted" />;

  const timeOptions = TIMES.includes(draft.remindAt) ? TIMES : [...TIMES, draft.remindAt].sort();
  return (
    <div className="space-y-2" data-testid="workout-reminder-setting">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="text-sm font-bold text-foreground" id="workout-reminder-label">Remind me to mark my workouts</p>
          <p className="mt-0.5 text-xs leading-relaxed text-muted-foreground">
            One notification for each planned workout you haven't checked off by then, with Done, Skipped and Pushed.
          </p>
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={draft.enabled}
          aria-labelledby="workout-reminder-label"
          data-testid="switch-workout-reminder"
          disabled={saving || !draft.available}
          onClick={() => save({ enabled: !draft.enabled, remindAt: draft.remindAt })}
          className={`relative mt-0.5 inline-flex h-7 w-12 shrink-0 items-center rounded-full transition-colors disabled:opacity-50 ${draft.enabled ? "bg-primary" : "bg-muted-foreground/30"}`}
        >
          <span className={`inline-block h-5 w-5 rounded-full bg-background shadow transition-transform ${draft.enabled ? "translate-x-6" : "translate-x-1"}`} />
        </button>
      </div>
      {draft.enabled && (
        <label className="flex flex-wrap items-center gap-2 text-sm font-medium text-foreground">
          If not checked off by
          <select
            value={draft.remindAt}
            disabled={saving}
            data-testid="select-workout-reminder-time"
            onChange={event => save({ enabled: true, remindAt: event.target.value })}
            className="min-h-10 rounded-lg border border-border bg-background px-2 text-sm font-bold"
          >
            {timeOptions.map(value => <option key={value} value={value}>{timeLabel(value)}</option>)}
          </select>
          on the day it's planned
        </label>
      )}
      {!draft.available && <p className="text-xs text-muted-foreground">This switch turns on after the next server update.</p>}
      {draft.enabled && (
        <p className="text-xs text-muted-foreground">It only reaches phones and computers where notifications are on (Settings → Notifications → This phone).</p>
      )}
      {error && <p className="text-xs font-medium text-destructive" role="alert">{error}</p>}
    </div>
  );
}
