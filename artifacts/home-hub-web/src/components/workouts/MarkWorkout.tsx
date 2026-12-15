import { useState } from "react";
import { addDays, format } from "date-fns";
import { ArrowRight, Check, X } from "lucide-react";

export type WorkoutAnswer = "done" | "skipped" | "pushed";

/** The days a workout can be pushed to: today through two weeks ahead (matches the server's PUSH_MAX_DAYS). */
export function pushDays(today: string, currentDate: string | null): string[] {
  const start = new Date(`${today}T12:00:00`);
  return Array.from({ length: 15 }, (_, offset) => format(addDays(start, offset), "yyyy-MM-dd"))
    .filter(date => date !== currentDate);
}

export function dayLabel(date: string, today: string): string {
  if (date === today) return "Today";
  if (date === format(addDays(new Date(`${today}T12:00:00`), 1), "yyyy-MM-dd")) return "Tomorrow";
  return format(new Date(`${date}T12:00:00`), "EEE d");
}

function inSentence(label: string): string {
  return label === "Today" || label === "Tomorrow" ? label.toLowerCase() : label;
}

/** A row of day chips for "Pushed": tomorrow is picked unless it's the day it's already on. */
export function PushDayPicker({
  today,
  currentDate,
  busy,
  onPick,
  onCancel,
}: {
  today: string;
  currentDate: string | null;
  busy: boolean;
  onPick: (date: string) => void;
  onCancel: () => void;
}) {
  const days = pushDays(today, currentDate);
  const [picked, setPicked] = useState(days.find(date => date > today) ?? days[0]);
  return (
    <div className="rounded-2xl border border-border bg-muted/30 p-3" data-testid="push-day-picker">
      <p className="text-sm font-bold text-foreground">Move it to</p>
      <div className="mt-2 flex flex-wrap gap-1.5" role="radiogroup" aria-label="Day to move it to">
        {days.map(date => {
          const active = date === picked;
          return (
            <button
              key={date}
              type="button"
              role="radio"
              aria-checked={active}
              data-testid={`push-day-${date}`}
              onClick={() => setPicked(date)}
              className={`min-h-11 rounded-full border px-3 text-sm sm:min-h-10 font-bold transition-colors ${
                active ? "border-transparent bg-primary text-primary-foreground" : "border-border bg-card text-foreground hover:bg-muted"
              }`}
            >
              {dayLabel(date, today)}
            </button>
          );
        })}
      </div>
      <div className="mt-3 flex flex-wrap justify-end gap-2">
        <button type="button" onClick={onCancel} className="min-h-10 rounded-xl px-3 text-sm font-bold text-muted-foreground hover:text-foreground">Cancel</button>
        <button
          type="button"
          data-testid="button-push-confirm"
          disabled={busy || !picked}
          onClick={() => picked && onPick(picked)}
          className="min-h-10 rounded-xl bg-foreground px-4 text-sm font-bold text-background disabled:opacity-50"
        >
          {busy ? "Moving…" : `Move to ${picked ? inSentence(dayLabel(picked, today)) : "…"}`}
        </button>
      </div>
    </div>
  );
}

/** Done, Skipped or Pushed: the same three answers the reminder's buttons give. */
export function MarkWorkoutButtons({
  today,
  currentDate,
  busy,
  onAnswer,
}: {
  today: string;
  currentDate: string | null;
  busy: boolean;
  onAnswer: (answer: WorkoutAnswer, date?: string) => void;
}) {
  const [picking, setPicking] = useState(false);
  if (picking) {
    return (
      <PushDayPicker
        today={today}
        currentDate={currentDate}
        busy={busy}
        onCancel={() => setPicking(false)}
        onPick={date => onAnswer("pushed", date)}
      />
    );
  }
  const base = "flex min-h-12 flex-1 items-center justify-center gap-2 rounded-xl px-3 text-sm font-bold transition-colors disabled:opacity-50";
  return (
    <div className="flex flex-col gap-2 sm:flex-row" data-testid="mark-workout-buttons">
      <button type="button" data-testid="button-mark-done" disabled={busy} onClick={() => onAnswer("done")} className={`${base} bg-primary text-primary-foreground hover:bg-primary/90`}>
        <Check className="h-4 w-4" strokeWidth={3} />Done
      </button>
      <button type="button" data-testid="button-mark-skipped" disabled={busy} onClick={() => onAnswer("skipped")} className={`${base} border border-border bg-card text-foreground hover:bg-muted`}>
        <X className="h-4 w-4" />Skipped
      </button>
      <button type="button" data-testid="button-mark-pushed" disabled={busy} onClick={() => setPicking(true)} className={`${base} border border-border bg-card text-foreground hover:bg-muted`}>
        <ArrowRight className="h-4 w-4" />Pushed
      </button>
    </div>
  );
}
