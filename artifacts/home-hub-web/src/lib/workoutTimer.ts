// The gym screen's interval / rest timer. Pure: the page keeps the state (in
// localStorage, like the wall screen's timers) and asks this what it shows and
// what Next, Back, Start and Pause do. Times are wall-clock ms, so a reload or
// a sleeping tablet carries on where it was.

export interface TimerExercise {
  sets: number | null;
  durationSeconds: number | null;
}

export type Phase = "work" | "rest" | "finished";

export interface TimerState {
  exercise: number;
  /** 0-based set within the exercise. */
  set: number;
  phase: Phase;
  /** When the clock was last started, or null while paused. */
  runningSince: number | null;
  /** Time on the clock before runningSince (ms). */
  banked: number;
  restSeconds: number;
  /** "exercise:set" for every set finished. */
  done: string[];
}

export const REST_DEFAULT = 60;
export const REST_MIN = 15;
export const REST_MAX = 300;

export function startState(restSeconds = REST_DEFAULT): TimerState {
  return { exercise: 0, set: 0, phase: "work", runningSince: null, banked: 0, restSeconds, done: [] };
}

export function setsOf(exercise: TimerExercise | undefined): number {
  return Math.max(1, Math.min(20, exercise?.sets ?? 1));
}

/** Time on the clock so far in this phase (ms). */
export function elapsed(state: TimerState, now: number): number {
  return state.banked + (state.runningSince === null ? 0 : Math.max(0, now - state.runningSince));
}

/** What the big clock shows: a countdown for rest and timed sets, else counting up. */
export function clock(state: TimerState, exercises: TimerExercise[], now: number): { seconds: number; countingDown: boolean } {
  const ms = elapsed(state, now);
  const target = phaseLength(state, exercises);
  if (target === null) return { seconds: Math.floor(ms / 1000), countingDown: false };
  return { seconds: Math.max(0, Math.ceil((target * 1000 - ms) / 1000)), countingDown: true };
}

/** Seconds this phase lasts, or null when it runs until Next is tapped. */
export function phaseLength(state: TimerState, exercises: TimerExercise[]): number | null {
  if (state.phase === "rest") return state.restSeconds;
  if (state.phase === "work") return exercises[state.exercise]?.durationSeconds || null;
  return null;
}

function isLastSet(state: TimerState, exercises: TimerExercise[]): boolean {
  return state.exercise >= exercises.length - 1 && state.set >= setsOf(exercises[state.exercise]) - 1;
}

/** The set after this one: the next set of this exercise, else the next exercise's first. */
function following(state: TimerState, exercises: TimerExercise[]): { exercise: number; set: number } {
  if (state.set < setsOf(exercises[state.exercise]) - 1) return { exercise: state.exercise, set: state.set + 1 };
  return { exercise: state.exercise + 1, set: 0 };
}

/**
 * Next: a set finished → rest (or finished after the last); rest → the next
 * set, already running. `keepRunning` starts the new phase's clock.
 */
export function next(state: TimerState, exercises: TimerExercise[], now: number): TimerState {
  if (!exercises.length || state.phase === "finished") return state;
  if (state.phase === "work") {
    const key = `${state.exercise}:${state.set}`;
    const done = state.done.includes(key) ? state.done : [...state.done, key];
    if (isLastSet(state, exercises)) return { ...state, done, phase: "finished", runningSince: null, banked: 0 };
    return { ...state, done, phase: "rest", runningSince: now, banked: 0 };
  }
  const to = following(state, exercises);
  return { ...state, ...to, phase: "work", runningSince: now, banked: 0 };
}

/** Back: to the start of this set, or (when already there) the set before it. */
export function back(state: TimerState, exercises: TimerExercise[], now: number): TimerState {
  if (!exercises.length) return state;
  if (state.phase === "finished") {
    const exercise = exercises.length - 1;
    return { ...state, exercise, set: setsOf(exercises[exercise]) - 1, phase: "work", runningSince: null, banked: 0, done: state.done.slice(0, -1) };
  }
  if (state.phase === "rest") {
    return { ...state, phase: "work", runningSince: null, banked: 0, done: state.done.filter(key => key !== `${state.exercise}:${state.set}`) };
  }
  if (elapsed(state, now) > 3000 || (state.exercise === 0 && state.set === 0)) return { ...state, runningSince: null, banked: 0 };
  const previous = state.set > 0
    ? { exercise: state.exercise, set: state.set - 1 }
    : { exercise: state.exercise - 1, set: setsOf(exercises[state.exercise - 1]) - 1 };
  return { ...state, ...previous, phase: "work", runningSince: null, banked: 0, done: state.done.filter(key => key !== `${previous.exercise}:${previous.set}`) };
}

/** Jump straight to an exercise (a tap on the list). */
/** Go to an exercise (paused), at its first set not yet done. */
export function jumpTo(state: TimerState, exercise: number, setCount = 1): TimerState {
  let set = 0;
  while (set < setCount - 1 && state.done.includes(`${exercise}:${set}`)) set += 1;
  return { ...state, exercise, set, phase: "work", runningSince: null, banked: 0 };
}

export function start(state: TimerState, now: number): TimerState {
  return state.runningSince !== null || state.phase === "finished" ? state : { ...state, runningSince: now };
}

export function pause(state: TimerState, now: number): TimerState {
  return state.runningSince === null ? state : { ...state, banked: elapsed(state, now), runningSince: null };
}

export function changeRest(state: TimerState, by: number): TimerState {
  return { ...state, restSeconds: Math.max(REST_MIN, Math.min(REST_MAX, state.restSeconds + by)) };
}

/**
 * Called every tick: a countdown that ran out moves on by itself (a timed set
 * to rest, rest to the next set). Returns the same state when nothing is due.
 */
export function tick(state: TimerState, exercises: TimerExercise[], now: number): TimerState {
  if (state.runningSince === null) return state;
  const target = phaseLength(state, exercises);
  if (target === null || elapsed(state, now) < target * 1000) return state;
  const endedAt = state.runningSince + (target * 1000 - state.banked);
  return next(state, exercises, Math.min(now, endedAt));
}

/** Whether a saved state still fits the workout (the plan may have changed). */
export function validState(value: unknown, exercises: TimerExercise[]): value is TimerState {
  const state = value as TimerState | null;
  return !!state && typeof state === "object"
    && Number.isInteger(state.exercise) && state.exercise >= 0 && state.exercise < Math.max(1, exercises.length)
    && Number.isInteger(state.set) && state.set >= 0 && state.set < setsOf(exercises[state.exercise])
    && (state.phase === "work" || state.phase === "rest" || state.phase === "finished")
    && (state.runningSince === null || typeof state.runningSince === "number")
    && typeof state.banked === "number" && typeof state.restSeconds === "number" && Array.isArray(state.done);
}

export function formatClock(seconds: number): string {
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return `${m}:${String(s).padStart(2, "0")}`;
}
