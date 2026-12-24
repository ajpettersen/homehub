// The gym screen's rules that aren't drawing (components/kiosk/KioskGymScreen.tsx):
// what a workout's data looks like, how an exercise reads, when the screen
// rests and which tab a tap wakes it to. Pure, for test/kiosk-gym.test.mjs.
//
// The workouts are whatever Harper (or the app) dated today for the screen's
// people, in the server's order: by their time of day when they have one,
// then as they were added. The screen keeps no times, sets or schedule of
// its own (AJ, 2026-12-23).

export interface GymPerson { id: string; name: string; color: string | null }
export interface GymExercise {
  id: string; name: string;
  sets: number | null; reps: number | null; weightLbs: number | null; durationSeconds: number | null;
  notes: string | null;
}
export interface GymWorkout {
  id: string; title: string;
  /** "HH:MM", when Harper or the app gave it a time of day. */
  scheduledTime: string | null;
  /** Planned (can be checked off here); a logged workout is already done. */
  planned: boolean; done: boolean;
  durationMinutes: number | null;
  participants: GymPerson[];
  exercises: GymExercise[];
}
export interface GymToday { date: string; people: GymPerson[]; workouts: GymWorkout[] }

/** The look the kitchen wall screen has (Settings → Wall screen): background, theme, clock font, light and dark. */
export interface GymLook {
  background: string | null;
  photoVersion: string | null;
  theme: string | null;
  clockFont: string | null;
  display: { themeMode: "auto" | "light" | "dark" | "custom"; darkFrom: string | null; darkUntil: string | null } | null;
}

export type GymTab = "workouts" | "music";

/** Ten minutes untouched: the workouts lock again (with a PIN) and the screen rests. Same as the server's GYM_UNLOCK_MS. */
export const GYM_REST_AFTER_MS = 10 * 60_000;
/** A touch tells the server "still here" at most this often (and once more after the last touch). */
export const STILL_HERE_EVERY_MS = 20_000;

/** A workout card narrower than this is too tight for a second one beside it. */
const CARD_MIN_WIDTH = 340;
/** Cards side by side, at most. */
const MAX_COLUMNS = 3;
/** A portrait screen stacks cards when each still gets this much height. */
const CARD_MIN_HEIGHT = 300;
/** The space between workout cards, px. */
export const CARD_GAP = 16;

/** How many workout cards go across and down, for `count` workouts in a box this size (more page). */
export function cardGrid(count: number, width: number, height: number): { cols: number; rows: number } {
  if (count <= 0 || width <= 0) return { cols: 1, rows: 1 };
  const across = Math.max(1, Math.min(MAX_COLUMNS, count, Math.floor((width + CARD_GAP) / (CARD_MIN_WIDTH + CARD_GAP))));
  // A tall screen with room to spare stacks the next card under the first rather than paging.
  const down = height > width && count > across
    ? Math.max(1, Math.min(Math.ceil(count / across), Math.floor((height + CARD_GAP) / (CARD_MIN_HEIGHT + CARD_GAP))))
    : 1;
  return { cols: across, rows: down };
}

/** "3 × 10", "135 lb", "0:45": the parts of an exercise's line, in that order; nothing for what's unset. */
export function exerciseParts(exercise: Pick<GymExercise, "sets" | "reps" | "weightLbs" | "durationSeconds">): string[] {
  const parts: string[] = [];
  const sets = positive(exercise.sets), reps = positive(exercise.reps);
  if (sets && reps) parts.push(`${sets} × ${reps}`);
  else if (sets) parts.push(`${sets} ${sets === 1 ? "set" : "sets"}`);
  else if (reps) parts.push(`${reps} reps`);
  const weight = positive(exercise.weightLbs);
  if (weight) parts.push(`${Number.isInteger(weight) ? weight : weight.toFixed(1)} lb`);
  const seconds = positive(exercise.durationSeconds);
  if (seconds) parts.push(durationText(seconds));
  return parts;
}

function positive(value: number | null | undefined): number | null {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : null;
}

/** 45 → "45 sec", 90 → "1:30", 600 → "10 min", 3900 → "1 h 5 min". */
export function durationText(seconds: number): string {
  const whole = Math.round(seconds);
  if (whole < 60) return `${whole} sec`;
  if (whole % 60 === 0 && whole < 3600) return `${whole / 60} min`;
  if (whole < 3600) return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, "0")}`;
  const hours = Math.floor(whole / 3600), minutes = Math.round((whole % 3600) / 60);
  return minutes ? `${hours} h ${minutes} min` : `${hours} h`;
}

/** "HH:MM" → "6:30 AM" in the screen's own words, else null. */
export function workoutTimeText(value: string | null | undefined, locale?: string): string | null {
  const match = typeof value === "string" ? /^([01]\d|2[0-3]):([0-5]\d)/.exec(value) : null;
  if (!match) return null;
  return new Date(2000, 0, 1, Number(match[1]), Number(match[2])).toLocaleTimeString(locale, { hour: "numeric", minute: "2-digit" });
}

/** "AJ", "AJ or Emily", "AJ, Emily or Sam": whose workouts the screen shows, for the rest-day line. */
export function peopleText(people: Array<Pick<GymPerson, "name">>, joiner = "or"): string {
  const names = people.map(person => person.name.trim().split(/\s+/)[0] ?? "").filter(Boolean);
  if (names.length <= 1) return names[0] ?? "";
  return `${names.slice(0, -1).join(", ")} ${joiner} ${names[names.length - 1]}`;
}

/**
 * The gym screen's music rooms as one name, the way the kitchen's Music tab names rooms played together
 * (roomsLabel in components/kiosk/KioskMusic.tsx; the server's placeLabel in lib/gymMusic.ts):
 * "Sport Court", "Sport Court and Sport Court 2", "Sport Court + 2 more". Null with none.
 */
export function gymRoomsLabel(names: string[]): string | null {
  const shown = names.filter(name => !!name);
  if (!shown.length) return null;
  if (shown.length <= 2) return shown.join(" and ");
  return `${shown[0]} + ${shown.length - 1} more`;
}

export const MUSIC_ROOMS_UNREACHABLE = "Couldn't reach Sonos just now. Try again in a minute.";

/**
 * What Settings → Screens says when the Sonos rooms to tick didn't come back
 * (GET /api/household/kiosk-screens/music-rooms; Sonos not connected or
 * needing a reconnect come back as a `problem`, not here). A refusal keeps the
 * server's own words; a server failure or no answer at all (`status` null) is
 * one plain sentence, never "Internal server error".
 */
export function musicRoomsFailure(status: number | null, error?: unknown): string {
  const refused = status !== null && status >= 400 && status < 500;
  return refused && typeof error === "string" && error.trim() ? error : MUSIC_ROOMS_UNREACHABLE;
}

/**
 * Where a tap on the resting screen goes: the workouts, when there's one today and they're open (no PIN,
 * or unlocked), else the music (AJ, 2026-12-23). A locked screen can't know about today's workouts.
 */
export function wakeTab(input: { locked: boolean; workoutsToday: number }): GymTab {
  return !input.locked && input.workoutsToday > 0 ? "workouts" : "music";
}

/** Whether the screen should be resting: ten minutes since the last touch. */
export function restDue(lastTouch: number, now: number): boolean {
  return now - lastTouch >= GYM_REST_AFTER_MS;
}

/**
 * When to tell the server about a touch: "now" when the last one went at least STILL_HERE_EVERY_MS ago,
 * else how long to wait before one more (so the last touch always reaches it, at most that late).
 */
export function stillHereWhen(lastSent: number, now: number): "now" | number {
  const since = now - lastSent;
  return since >= STILL_HERE_EVERY_MS ? "now" : STILL_HERE_EVERY_MS - since;
}

// ── The signed-in preview (pages/GymPreviewFrame.tsx) ──
// It draws the same screen from the app's own routes, so it takes today's workouts the way the server picks
// them for the gym screen (routes/kioskWorkout.ts, lib/gymWorkouts.ts): dated today (planned, else logged),
// not cancelled, with one of the screen's people, ordered by time of day and then as added, at most 12.

/** A workout as the app's routes send it (GET /api/workout-sessions; with exercises from GET /api/workouts/:id). */
export interface AppWorkout {
  id: string; title: string; participants: GymPerson[];
  workoutDate: string | null; scheduledDate: string | null; scheduledTime: string | null;
  sessionStatus: string; durationMinutes: number | null; createdAt: string;
  exercises?: GymExercise[];
}

/** "HH:MM" from a stored time ("06:15:00"), else null. The server's workoutClock. */
export function workoutClock(value: string | null | undefined): string | null {
  const match = typeof value === "string" ? /^([01]\d|2[0-3]):([0-5]\d)/.exec(value.trim()) : null;
  return match ? `${match[1]}:${match[2]}` : null;
}

/** By time of day where there is one, then those without as added. The server's workoutScreenOrder. */
export function workoutScreenOrder<T extends { id: string | number; createdAt: string | Date; scheduledTime: string | null }>(rows: T[]): T[] {
  const added = (row: T) => new Date(row.createdAt).getTime();
  return [...rows].sort((a, b) => {
    const at = workoutClock(a.scheduledTime), bt = workoutClock(b.scheduledTime);
    if (at && bt && at !== bt) return at < bt ? -1 : 1;
    if (!at !== !bt) return at ? -1 : 1;
    return added(a) - added(b) || Number(a.id) - Number(b.id);
  });
}

/** Today's workouts for these people, as the gym screen would get them. */
export function todaysWorkouts(workouts: AppWorkout[], peopleIds: string[], today: string): AppWorkout[] {
  const mine = workouts.filter(workout => (workout.scheduledDate ?? workout.workoutDate) === today
    && workout.sessionStatus !== "cancelled"
    && workout.participants.some(person => peopleIds.includes(String(person.id))));
  return workoutScreenOrder(mine).slice(0, 12);
}

/** One app workout in the gym screen's shape (what GET /api/kiosk/workout/today sends). */
export function gymWorkoutOf(workout: AppWorkout): GymWorkout {
  return {
    id: String(workout.id),
    title: workout.title,
    scheduledTime: workoutClock(workout.scheduledTime),
    planned: workout.scheduledDate !== null,
    done: workout.sessionStatus === "completed",
    durationMinutes: workout.durationMinutes,
    participants: workout.participants.map(person => ({ id: String(person.id), name: person.name, color: person.color })),
    exercises: (workout.exercises ?? []).map(exercise => ({
      id: String(exercise.id), name: exercise.name, sets: exercise.sets, reps: exercise.reps,
      weightLbs: exercise.weightLbs, durationSeconds: exercise.durationSeconds, notes: exercise.notes,
    })),
  };
}

/** Today on this device's calendar, "YYYY-MM-DD" (the gym screen sends its own time zone the same way). */
export function localDate(now = new Date()): string {
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
}
