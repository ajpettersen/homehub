// Workouts → Health: the numbers, worked out from HomeHub's own workout rows
// only (no Apple Health or any other source). Pure, so it's tested without a
// database (test:workout-health). Weeks are Monday-based like the rest of
// Workouts; "today" is the household's local day.

export type WorkoutType = "strength" | "cardio" | "mobility" | "other";

export interface HealthExercise {
  muscleGroups: string[];
  sets: number | null;
  reps: number | null;
  weightLbs: number | null;
  durationSeconds: number | null;
}

export interface HealthWorkout {
  id: number;
  /** COALESCE(scheduled_date, workout_date): the day it's on. */
  date: string;
  status: string;
  /** It was on the plan (has a scheduled date), not only logged. */
  planned: boolean;
  together: boolean;
  title: string;
  durationMinutes: number | null;
  exercises: HealthExercise[];
}

export interface HealthMove {
  workoutId: number;
  fromDate: string;
}

export interface TypeTotals {
  type: WorkoutType;
  sessions: number;
  minutes: number;
  sets: number;
  volumeLbs: number;
}

export interface PeriodTotals {
  done: number;
  skipped: number;
  moved: number;
  /** Planned for a day already gone and never marked. */
  missed: number;
  /** Planned for today or later, still to do. */
  toDo: number;
  together: number;
  minutes: number;
  byType: TypeTotals[];
}

export interface TrendWeek {
  weekStart: string;
  done: number;
  skipped: number;
  minutes: number;
}

export interface WorkoutHealth {
  today: string;
  weekStart: string;
  monthStart: string;
  week: PeriodTotals;
  month: PeriodTotals;
  streaks: { weeks: number; bestWeeks: number; doneInARow: number };
  trend: TrendWeek[];
  hasData: boolean;
}

export const TREND_WEEKS = 12;

export function addDays(date: string, days: number): string {
  const value = new Date(`${date}T12:00:00Z`);
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
}

export function mondayOf(date: string): string {
  const day = new Date(`${date}T12:00:00Z`).getUTCDay();
  return addDays(date, -((day + 6) % 7));
}

/** The first day loaded: far enough back for the trend and for this month. */
export function healthRangeStart(today: string): string {
  const trendStart = addDays(mondayOf(today), -7 * (TREND_WEEKS - 1));
  const monthStart = `${today.slice(0, 7)}-01`;
  return trendStart < monthStart ? trendStart : monthStart;
}

const CARDIO_WORDS = /\b(run|runs|running|jog|jogging|bike|biking|cycle|cycling|spin|swim|swimming|row|rowing|walk|walking|hike|hiking|cardio|hiit|elliptical|stairs|ski|skiing|skate|skating)\b/i;
const MOBILITY_WORDS = /\b(yoga|stretch|stretching|mobility|pilates|foam roll|recovery)\b/i;

/** Strength, cardio, mobility or other: by its exercises, else by its title. */
export function workoutType(workout: Pick<HealthWorkout, "title" | "exercises">): WorkoutType {
  if (workout.exercises.length > 0) {
    let cardio = 0;
    let mobility = 0;
    let strength = 0;
    for (const exercise of workout.exercises) {
      if (exercise.muscleGroups.includes("cardio")) cardio += 1;
      else if (exercise.muscleGroups.includes("mobility")) mobility += 1;
      else strength += 1;
    }
    if (cardio > strength && cardio >= mobility) return "cardio";
    if (mobility > strength && mobility > cardio) return "mobility";
    return "strength";
  }
  if (CARDIO_WORDS.test(workout.title)) return "cardio";
  if (MOBILITY_WORDS.test(workout.title)) return "mobility";
  return "other";
}

/** Minutes for a done workout: its own length, else its timed exercises. */
export function workoutMinutes(workout: Pick<HealthWorkout, "durationMinutes" | "exercises">): number {
  if (workout.durationMinutes && workout.durationMinutes > 0) return workout.durationMinutes;
  const seconds = workout.exercises.reduce(
    (sum, exercise) => sum + (exercise.durationSeconds ?? 0) * Math.max(1, exercise.sets ?? 1),
    0,
  );
  return Math.round(seconds / 60);
}

function exerciseVolume(exercise: HealthExercise): { sets: number; volumeLbs: number } {
  const sets = exercise.sets ?? 0;
  const volumeLbs = sets * (exercise.reps ?? 0) * (exercise.weightLbs ?? 0);
  return { sets, volumeLbs };
}

const TYPE_ORDER: WorkoutType[] = ["strength", "cardio", "mobility", "other"];

function emptyPeriod(): PeriodTotals {
  return { done: 0, skipped: 0, moved: 0, missed: 0, toDo: 0, together: 0, minutes: 0, byType: [] };
}

function totals(
  workouts: HealthWorkout[],
  moves: HealthMove[],
  from: string,
  to: string,
  today: string,
): PeriodTotals {
  const period = emptyPeriod();
  const types = new Map<WorkoutType, TypeTotals>();
  for (const workout of workouts) {
    if (workout.date < from || workout.date > to) continue;
    if (workout.status === "completed") {
      period.done += 1;
      if (workout.together) period.together += 1;
      const minutes = workoutMinutes(workout);
      period.minutes += minutes;
      const type = workoutType(workout);
      const row = types.get(type) ?? { type, sessions: 0, minutes: 0, sets: 0, volumeLbs: 0 };
      row.sessions += 1;
      row.minutes += minutes;
      for (const exercise of workout.exercises) {
        const volume = exerciseVolume(exercise);
        row.sets += volume.sets;
        row.volumeLbs += volume.volumeLbs;
      }
      types.set(type, row);
    } else if (workout.status === "skipped") {
      period.skipped += 1;
    } else if (workout.status === "scheduled") {
      if (workout.date < today) period.missed += 1;
      else period.toDo += 1;
    }
  }
  period.moved = moves.filter(move => move.fromDate >= from && move.fromDate <= to).length;
  period.byType = TYPE_ORDER.flatMap(type => {
    const row = types.get(type);
    return row ? [row] : [];
  });
  return period;
}

function weekStreaks(workouts: HealthWorkout[], today: string, rangeStart: string): { weeks: number; bestWeeks: number } {
  const activeWeeks = new Set(
    workouts.filter(workout => workout.status === "completed" && workout.date <= today).map(workout => mondayOf(workout.date)),
  );
  const thisWeek = mondayOf(today);
  // This week still counts as "in a row" until it's over.
  let cursor = activeWeeks.has(thisWeek) ? thisWeek : addDays(thisWeek, -7);
  let weeks = 0;
  while (cursor >= mondayOf(rangeStart) && activeWeeks.has(cursor)) {
    weeks += 1;
    cursor = addDays(cursor, -7);
  }
  let bestWeeks = 0;
  let run = 0;
  for (let week = mondayOf(rangeStart); week <= thisWeek; week = addDays(week, 7)) {
    run = activeWeeks.has(week) ? run + 1 : 0;
    bestWeeks = Math.max(bestWeeks, run);
  }
  return { weeks, bestWeeks };
}

/** Planned workouts done in a row, newest first; a skip or a missed day ends it, a move doesn't. */
function doneInARow(workouts: HealthWorkout[], today: string): number {
  const planned = workouts
    .filter(workout => workout.planned && workout.date <= today)
    .filter(workout => !(workout.status === "scheduled" && workout.date === today))
    .sort((a, b) => (a.date === b.date ? b.id - a.id : a.date < b.date ? 1 : -1));
  let count = 0;
  for (const workout of planned) {
    if (workout.status === "completed") count += 1;
    else if (workout.status === "skipped" || workout.status === "scheduled") break;
  }
  return count;
}

export function workoutHealth(input: {
  today: string;
  workouts: HealthWorkout[];
  moves: HealthMove[];
}): WorkoutHealth {
  const { today, workouts, moves } = input;
  const weekStart = mondayOf(today);
  const monthStart = `${today.slice(0, 7)}-01`;
  const nextMonth = new Date(`${monthStart}T12:00:00Z`);
  nextMonth.setUTCMonth(nextMonth.getUTCMonth() + 1);
  const monthEnd = addDays(nextMonth.toISOString().slice(0, 10), -1);
  const rangeStart = healthRangeStart(today);

  const trend: TrendWeek[] = [];
  for (let index = TREND_WEEKS - 1; index >= 0; index -= 1) {
    const start = addDays(weekStart, -7 * index);
    const period = totals(workouts, moves, start, addDays(start, 6), today);
    trend.push({ weekStart: start, done: period.done, skipped: period.skipped, minutes: period.minutes });
  }

  return {
    today,
    weekStart,
    monthStart,
    week: totals(workouts, moves, weekStart, addDays(weekStart, 6), today),
    month: totals(workouts, moves, monthStart, monthEnd, today),
    streaks: { ...weekStreaks(workouts, today, rangeStart), doneInARow: doneInARow(workouts, today) },
    trend,
    hasData: workouts.length > 0 || moves.length > 0,
  };
}
