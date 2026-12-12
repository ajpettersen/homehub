// "Copy for Grok": the week's workouts as plain text to paste into another
// chat (the owner's Grok coach). Pure, so a node test can run it.

export type ExportExercise = {
  name: string;
  sets?: number | null;
  reps?: number | null;
  weightLbs?: number | null;
  durationSeconds?: number | null;
  notes?: string | null;
};

export type ExportWorkout = {
  id: string;
  title: string;
  workoutDate: string;
  scheduledDate: string | null;
  sessionStatus: string;
  sessionKind: string;
  durationMinutes?: number | null;
  notes?: string | null;
  participants: { id: string; name: string }[];
  exercises?: ExportExercise[] | null;
};

const DAY_NAMES = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function addDays(date: string, days: number) {
  const d = new Date(`${date}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

function dayLabel(date: string) {
  const d = new Date(`${date}T12:00:00Z`);
  return `${DAY_NAMES[d.getUTCDay()]} ${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}`;
}

function oneLine(text: string, max = 300) {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

function statusLabel(workout: ExportWorkout, today: string | null) {
  const planned = workout.scheduledDate !== null || workout.sessionKind === "weekly_plan";
  switch (workout.sessionStatus) {
    case "completed": return planned ? "done" : "logged";
    case "skipped": return "skipped";
    case "missed": return "missed";
    case "cancelled": return "cancelled";
    default: {
      const date = workout.scheduledDate ?? workout.workoutDate;
      return today && date < today ? "planned, not checked off" : "planned";
    }
  }
}

function exerciseLine(ex: ExportExercise) {
  const parts: string[] = [];
  if (ex.sets && ex.reps) parts.push(`${ex.sets} × ${ex.reps}`);
  else if (ex.sets) parts.push(`${ex.sets} sets`);
  else if (ex.reps) parts.push(`${ex.reps} reps`);
  if (ex.weightLbs) parts.push(`@ ${ex.weightLbs} lb`);
  if (ex.durationSeconds) {
    const s = ex.durationSeconds;
    parts.push(s >= 60 ? `${Math.floor(s / 60)} min${s % 60 ? ` ${s % 60} s` : ""}` : `${s} s`);
  }
  const detail = parts.length ? `: ${parts.join(" ")}` : "";
  const note = ex.notes?.trim() ? ` (${oneLine(ex.notes, 120)})` : "";
  return `    - ${oneLine(ex.name, 120)}${detail}${note}`;
}

export function workoutWeekText({ weekStart, today, workouts, people }: {
  weekStart: string;
  today: string | null;
  workouts: ExportWorkout[];
  people: string[];
}) {
  const weekEnd = addDays(weekStart, 6);
  const lines: string[] = [
    `My workouts from HomeHub, ${dayLabel(weekStart)} – ${dayLabel(weekEnd)}, ${weekEnd.slice(0, 4)}`,
  ];
  if (people.length) lines.push(`People: ${people.join(", ")}`);
  lines.push("");

  const byDay = new Map<string, ExportWorkout[]>();
  for (const workout of workouts) {
    const date = workout.scheduledDate ?? workout.workoutDate;
    byDay.set(date, [...(byDay.get(date) ?? []), workout]);
  }

  let planned = 0;
  let done = 0;
  let extra = 0;
  for (let i = 0; i < 7; i++) {
    const date = addDays(weekStart, i);
    const dayWorkouts = byDay.get(date) ?? [];
    lines.push(`${dayLabel(date)}${today === date ? " (today)" : ""}`);
    if (!dayWorkouts.length) lines.push("  - Rest / nothing planned");
    for (const workout of dayWorkouts) {
      const status = statusLabel(workout, today);
      if (status === "logged") extra++;
      else if (status !== "cancelled") {
        planned++;
        if (status === "done") done++;
      }
      const who = workout.participants.map(p => p.name).join(" + ");
      const together = workout.participants.length > 1 ? ", together" : "";
      const minutes = workout.durationMinutes ? `, ${workout.durationMinutes} min` : "";
      lines.push(`  - [${status}] ${oneLine(workout.title, 160)} (${who || "no one"}${together}${minutes})`);
      if (workout.notes?.trim()) lines.push(`    Notes: ${oneLine(workout.notes)}`);
      for (const ex of workout.exercises ?? []) lines.push(exerciseLine(ex));
    }
  }

  lines.push("");
  const summary = planned
    ? `Done ${done} of ${planned} planned workouts`
    : "No planned workouts";
  lines.push(`${summary}${extra ? `, plus ${extra} extra logged` : ""}.`);
  return lines.join("\n");
}
