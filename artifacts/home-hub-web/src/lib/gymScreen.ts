// The gym screen's rules that aren't drawing (components/kiosk/KioskGymScreen.tsx):
// what a workout's data looks like, how an exercise reads, which tab a
// workout is on (Workout or Run) and which tab is open, how a tab's workouts
// share the screen side by side, when the screen rests and which tab a tap
// wakes it to. Pure, for test/kiosk-gym.test.mjs.
//
// The workouts are whatever Harper (or the app) dated today for the screen's
// people, in the server's order: by their time of day when they have one,
// then as they were added. The screen keeps no times, sets or schedule of
// its own (AJ, 2026-12-23).

import { GYM_IDLE_MS, gymIdleAt } from "./gymHours.ts";
import type { GymSection } from "./gymSections.ts";

/**
 * Weights on the parents' workout (each person's chip and its number pad) are put away for now (owner, 2026-12-29:
 * "We aren't logging weights in the app right now"). The routes and what was logged stay; true brings it all back.
 */
export const GYM_WEIGHTS_SHOWN: boolean = false;

export interface GymPerson { id: string; name: string; color: string | null }
export interface GymExercise {
  id: string; name: string;
  sets: number | null; reps: number | null; weightLbs: number | null; durationSeconds: number | null;
  notes: string | null;
  /**
   * What each person taking part lifts on this exercise (migration 0156, routes/kioskWorkoutWeights.ts): today's if
   * entered, else the last one they used (quieter), in pounds. Absent before 0156 or for an exercise with no weight
   * (duration only, or marked bodyweight).
   */
  weights?: GymWeight[];
  /** Which part of the workout it's in, and whether its reps or time are for each side (lib/gymChecks.ts sectioned fills in what's missing). */
  section?: GymSection;
  perSide?: boolean;
}
/** A part of a workout and when it was checked off (null: it isn't). */
export interface GymSectionState { section: GymSection; checkedAt: string | null }
/** One person's weight on an exercise: today's, and the last one before today. */
export interface GymWeight { memberId: string; today: number | null; last: number | null }
export interface GymWorkout {
  id: string; title: string;
  /** "HH:MM", when Harper or the app gave it a time of day. */
  scheduledTime: string | null;
  /** Planned (can be checked off here); a logged workout is already done. */
  planned: boolean; done: boolean;
  durationMinutes: number | null;
  participants: GymPerson[];
  exercises: GymExercise[];
  /** Its parts in order. The last one's check is the workout's own done. */
  sections?: GymSectionState[];
}
export interface GymToday { date: string; people: GymPerson[]; workouts: GymWorkout[] }

/** The look the kitchen wall screen has (Settings → Wall screen): background, theme, clock font, light and dark. */
/**
 * The weather now on the gym screen's resting screen (GET /api/kiosk/gym/weather, the server's gymWeatherView): only
 * what it shows, never the place.
 */
export interface GymWeather {
  temperatureF: number;
  code: number;
  isDay: boolean;
  highF: number | null;
  lowF: number | null;
}

/** The answer of GET /api/kiosk/gym/weather, checked: a reading, else null. */
export function gymWeatherOf(body: unknown): GymWeather | null {
  const weather = body && typeof body === "object" ? (body as { weather?: unknown }).weather : null;
  if (!weather || typeof weather !== "object") return null;
  const w = weather as Record<string, unknown>;
  const num = (value: unknown) => (typeof value === "number" && Number.isFinite(value) ? value : null);
  const temperatureF = num(w.temperatureF), code = num(w.code);
  if (temperatureF === null || code === null) return null;
  return { temperatureF, code, isDay: w.isDay === true, highF: num(w.highF), lowF: num(w.lowF) };
}

export interface GymLook {
  background: string | null;
  photoVersion: string | null;
  theme: string | null;
  clockFont: string | null;
  display: { themeMode: "auto" | "light" | "dark" | "custom"; darkFrom: string | null; darkUntil: string | null } | null;
}

export type GymTab = "workouts" | "music";

/** Ten minutes untouched, outside the morning hours: the workouts lock again (with a PIN) and the screen rests. Same as the server's GYM_UNLOCK_MS. */
export const GYM_REST_AFTER_MS = GYM_IDLE_MS;
/** A touch tells the server "still here" at most this often (and once more after the last touch). */
export const STILL_HERE_EVERY_MS = 20_000;

// ── A tab per kind (AJ, 2026-12-24: "tabs to switch between workout and run", and "for workout tab it should
//    show all 4 each day, not each kid seperately otherwise they will be clicking a bunch") ──

/** What a workout is, for which tab it's on: a run, or anything else (strength, bike, mobility…). */
export type GymWorkoutKind = "run" | "workout";

/** Words that make a title or an exercise a run. Whole words only: "runner's stretch" isn't one. */
const RUN_WORDS = new Set(["run", "runs", "running", "jog", "jogs", "jogging", "treadmill", "mile", "miles", "5k", "10k", "marathon", "sprint", "sprints", "strides", "fartlek"]);
/** Words that make a title something other than a run, even beside a run word ("run + strength", "bike sprints"). */
const NOT_RUN_WORDS = new Set([
  "strength", "lift", "lifts", "lifting", "weights", "squat", "squats", "deadlift", "deadlifts", "bench", "press", "upper", "lower", "legs", "arms", "core", "push", "pull",
  "bike", "biking", "ride", "cycling", "spin", "row", "rowing", "rower", "swim", "swimming", "yoga", "pilates", "mobility", "stretch", "stretching",
]);
/** An exercise around a run that isn't running: the walks and the warm-up and cool-down. */
const EASY_WORDS = new Set(["walk", "walks", "walking", "warm", "warmup", "cool", "cooldown"]);

const wordsOf = (text: string) => text.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);

/**
 * A run or a workout, by a fixed word rule, never AI: a title with a run word ("Easy run", "Tempo 5K",
 * "Treadmill intervals") and none of strength, other cardio or mobility is a run, and a title with only those is
 * a workout. Anything else goes by its exercises: a run when some are running ("Easy run, 3 miles", "Strides")
 * and those plus the walks, warm-up and cool-down outnumber the rest.
 */
export function workoutKind(workout: Pick<GymWorkout, "title" | "exercises">): GymWorkoutKind {
  const title = wordsOf(workout.title);
  const runTitle = title.some(word => RUN_WORDS.has(word));
  const otherTitle = title.some(word => NOT_RUN_WORDS.has(word));
  if (runTitle !== otherTitle) return runTitle ? "run" : "workout";
  let running = 0, easy = 0, other = 0;
  for (const exercise of workout.exercises) {
    const words = wordsOf(exercise.name);
    if (words.some(word => EASY_WORDS.has(word))) easy += 1;
    else if (words.some(word => RUN_WORDS.has(word))) running += 1;
    else other += 1;
  }
  return running > 0 && running + easy > other ? "run" : "workout";
}

/** The kinds' tabs, always in this order; each only on a day with a workout of its kind. */
export const GYM_KINDS: readonly GymWorkoutKind[] = ["workout", "run"];
export const GYM_KIND_LABEL: Record<GymWorkoutKind, string> = { workout: "Workout", run: "Run" };

type Kinded = Pick<GymWorkout, "title" | "exercises">;

/** Today's kinds, in tab order. */
export function kindsToday(workouts: Kinded[]): GymWorkoutKind[] {
  const found = new Set(workouts.map(workoutKind));
  return GYM_KINDS.filter(kind => found.has(kind));
}

/** A kind's workouts, in the server's order: its tab's cards, side by side. */
export function workoutsOfKind<T extends Kinded>(workouts: T[], kind: GymWorkoutKind): T[] {
  return workouts.filter(workout => workoutKind(workout) === kind);
}

/** The tab the workouts open to: the kind of the first workout not done yet, in the server's order, else the first's. */
export function defaultKind(workouts: Array<Kinded & Pick<GymWorkout, "done">>): GymWorkoutKind | null {
  const first = workouts.find(workout => !workout.done) ?? workouts[0];
  return first ? workoutKind(first) : null;
}

/**
 * The tab on screen: the one picked while today still has a workout of its kind, else the default (nothing
 * picked, or Harper took the run away). The screen keeps the one shown picked, so checking off the last
 * workout on it doesn't move the screen to the other tab.
 */
export function shownKind(workouts: Array<Kinded & Pick<GymWorkout, "done">>, picked: GymWorkoutKind | null): GymWorkoutKind | null {
  return picked && workouts.some(workout => workoutKind(workout) === picked) ? picked : defaultKind(workouts);
}

/** A tab in the gym screen's bar (Lock is a button after them). */
export type GymPlaceId = GymTab | GymWorkoutKind;
export interface GymPlace { id: GymPlaceId; label: string }

/**
 * The tab bar, left to right, built only here: a tab per kind of workout today ("Workout", "Run"), or the one
 * "Workouts" while they're locked, loading or there are none; then Music. A new tab is one more entry here.
 */
export function gymBarPlaces(kinds: GymWorkoutKind[]): GymPlace[] {
  const workouts: GymPlace[] = kinds.length > 0 ? kinds.map(kind => ({ id: kind, label: GYM_KIND_LABEL[kind] })) : [{ id: "workouts", label: "Workouts" }];
  return [...workouts, { id: "music", label: "Music" }];
}

/** The tab that's lit: Music, else the kind on screen, else the one Workouts tab. */
export function gymActivePlace(tab: GymTab, kinds: GymWorkoutKind[], shown: GymWorkoutKind | null): GymPlaceId {
  if (tab !== "workouts") return tab;
  return shown && kinds.includes(shown) ? shown : "workouts";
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

/**
 * An exercise's line as drawn: its parts joined by " · ", each number kept with its unit ("20 lb", never "20" at
 * the end of one line and "lb" on the next, "3 × 10" together), and a line never starting with the dot.
 */
export function exerciseLine(parts: string[]): string {
  return parts.map(part => part.replace(/(\d) /g, "$1\u00a0").replace(/× /g, "×\u00a0")).join("\u00a0· ");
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
 * Where a tap on the resting screen goes (2026-12-24, with the kids' workouts): the Workout tab whenever anyone has
 * a workout on it today, else Run, else Music. `kinds` are today's tabs that can open: the parents' only once their
 * workouts are open (no PIN, or unlocked: a locked screen can't know about them), and Workout whenever a kid has a
 * workout today (theirs are open while locked; lib/gymKids.ts kindsWithKids).
 */
export function wakeTab(kinds: GymWorkoutKind[]): { tab: GymTab; kind: GymWorkoutKind | null } {
  if (kinds.includes("workout")) return { tab: "workouts", kind: "workout" };
  if (kinds.includes("run")) return { tab: "workouts", kind: "run" };
  return { tab: "music", kind: null };
}

/** Whether the screen should be resting: ten minutes since the last touch, and never from 6 to 10 AM Central (lib/gymHours.ts). */
export function restDue(lastTouch: number, now: number): boolean {
  return now >= gymIdleAt(lastTouch);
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
  sections?: GymSectionState[];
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
      ...(exercise.section ? { section: exercise.section } : {}), ...(typeof exercise.perSide === "boolean" ? { perSide: exercise.perSide } : {}),
    })),
    ...(workout.sections ? { sections: workout.sections } : {}),
  };
}

/** Today on this device's calendar, "YYYY-MM-DD" (the gym screen sends its own time zone the same way). */
export function localDate(now = new Date()): string {
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
}

// ── Weights on the parents' shared card (AJ, 2026-12-24: "add in the weight we are choosing for the exercise") ──
// They share one workout but lift their own weights: a weight belongs to a person and an exercise's words, never to
// the workout. The row shows each person's ("A 50 · E 25", in their colour), today's or else their last (quieter);
// "+ lb" before anyone has one. Always optional: Done works exactly as before.

/** Pounds, in halves: 0–999.5. */
export const WEIGHT_MAX_LBS = 999.5;

/** "50", "22.5". */
export function weightText(lbs: number): string {
  return Number.isInteger(lbs) ? String(lbs) : lbs.toFixed(1);
}

/** Each person's short mark on a weight: the first letter of their first name, or two when two share it. */
export function weightInitials(people: GymPerson[]): Map<string, string> {
  const first = (person: GymPerson) => (person.name.trim().split(/\s+/)[0] ?? "").toUpperCase();
  const out = new Map<string, string>();
  for (const person of people) {
    const name = first(person);
    const clash = people.some(other => other.id !== person.id && first(other).slice(0, 1) === name.slice(0, 1));
    out.set(person.id, (clash ? name.slice(0, 2) : name.slice(0, 1)) || "?");
  }
  return out;
}

/** The pad's digits as pounds: whole numbers, or with ".5" (the pad's "½" key). Null when it isn't one. */
export function weightOf(digits: string, half: boolean): number | null {
  if (!/^\d{0,3}$/.test(digits) || (!digits && !half)) return null;
  const value = Number(digits || "0") + (half ? 0.5 : 0);
  return value <= WEIGHT_MAX_LBS ? value : null;
}

/** The weight pad: "50", "22.5" (½ adds or takes away the half), −5 / +5 from what's shown. */
export const WEIGHT_PAD = {
  maxDigits: 5,
  display: (digits: string) => (digits ? `${digits} lb` : "– lb"),
  value: (digits: string) => {
    const match = /^(\d{1,3})(\.5)?$/.exec(digits);
    return match ? weightOf(match[1], !!match[2]) : null;
  },
  press: (current: string, digit: string) => {
    const whole = current.replace(/\.5$/, "");
    const next = whole === "0" ? digit : whole + digit;
    return next.length <= 3 ? next + (current.endsWith(".5") ? ".5" : "") : current;
  },
  tools: [
    { label: "−5", aria: "5 pounds less", apply: (current: string) => weightDigits(Math.max(0, weightNumber(current) - 5)) },
    { label: "½", aria: "Add or take off half a pound", apply: (current: string) => (current.endsWith(".5") ? current.slice(0, -2) || "0" : `${current || "0"}.5`) },
    { label: "+5", aria: "5 pounds more", apply: (current: string) => weightDigits(Math.min(WEIGHT_MAX_LBS, weightNumber(current) + 5)) },
  ],
};
function weightNumber(digits: string): number { return Number(digits) || 0; }
/** A weight as the pad's digits. */
export function weightDigits(lbs: number): string { return weightText(lbs); }

/**
 * After the weight pad moves to the next person, Save is held this long (the owner's layout review, 2026-12-24):
 * the next person's last weight is already filled in and Save sits where the finger just was, so a double tap would
 * log last time's weight as today's. The pad shows Save inactive meanwhile.
 */
export const PAD_SETTLE_MS = 700;
/** Whether Save may take a tap yet, `openedAt` being when this person's pad appeared. */
export function padSaveReady(openedAt: number, now: number, settleMs = PAD_SETTLE_MS): boolean {
  return now - openedAt >= settleMs;
}

/**
 * A kid's best on one exercise from the scores still showing (Kids → Routines → Personal bests): a deleted score waits
 * behind Undo, and the "Highest 42" pill follows at once. The app's list carries every score of the exercise, so this
 * is the same best the server works out. Null when none is left (the row then goes).
 */
export function shownBest(kind: "highest" | "fastest" | "longest", scores: ReadonlyArray<{ id: string; value: number }>, hidden: ReadonlySet<string>): number | null {
  let best: number | null = null;
  for (const score of scores) {
    if (hidden.has(score.id)) continue;
    if (best === null || (kind === "fastest" ? score.value < best : score.value > best)) best = score.value;
  }
  return best;
}

/** The Undo line for logged weights removed together in the app: "Removed Emily's 25 lb", else "Removed 2 weights". */
export function weightRemovalLabel(items: ReadonlyArray<{ name: string; lbs: number }>): string {
  if (items.length === 1) return `Removed ${items[0].name}'s ${weightText(items[0].lbs)} lb`;
  return `Removed ${items.length} weights`;
}
