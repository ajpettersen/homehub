// The kids' workouts on the gym screen (AJ, 2026-12-24: "Can we add kids
// workouts with stars to the little homie?"), the parts that aren't drawing.
// A kid's gym workout is one of their routines a parent put on the gym screen
// (Kids → Routines → Shows on: Gym screen): its steps are the exercises,
// listed once, and the kid does them in sets, tapping Set 1, Set 2, Set 3 in
// turn. The last set pays the routine's stars at once, once a day, with no
// parent's approval (AJ's choice, 2026-12-24). The server decides all of that
// (/api/kiosk/gym/kids, routes/kioskGymKids.ts); this only says which set a
// tap means, what the card shows meanwhile, and tells whoever listens that a
// kid finished. Pure, for test/kiosk-gym-kids.test.mjs.

/** One exercise: a routine step's words and picture (components/kiosk/routineIcons.ts). */
export interface GymKidExercise { id: string; text: string; icon: string }

/** A kid's workout today, as GET /api/kiosk/gym/kids sends it (first names only, no ids of people). */
export interface GymKidWorkout {
  id: string;
  kidName: string;
  kidColor: string | null;
  name: string;
  /** Stars for finishing every set. */
  points: number;
  sets: number;
  /** Sets done today: 0 up to `sets` (all once finished). */
  setsDone: number;
  finished: boolean;
  exercises: GymKidExercise[];
}

export interface GymKidsToday { today: string; workouts: GymKidWorkout[] }

/** What a set's button is: done (and not the last one), the last one done (a tap takes it back), the next to do, or one after that. */
export type SetLook = "done" | "undo" | "next" | "later";

/** Sets done as a card shows them: whole numbers from 0 to `sets`, all of them once finished. */
export function setsDoneOf(workout: Pick<GymKidWorkout, "sets" | "setsDone" | "finished">): number {
  const sets = Math.max(1, Math.floor(workout.sets) || 1);
  if (workout.finished) return sets;
  return Math.max(0, Math.min(sets, Math.floor(workout.setsDone) || 0));
}

/** Each set's button, Set 1 first. A finished workout's are all done: nothing to take back at the screen. */
export function setLooks(workout: Pick<GymKidWorkout, "sets" | "setsDone" | "finished">): SetLook[] {
  const sets = Math.max(1, Math.floor(workout.sets) || 1);
  const done = setsDoneOf(workout);
  return Array.from({ length: sets }, (_, index) => {
    const set = index + 1;
    if (set <= done) return set === done && !workout.finished ? "undo" : "done";
    return set === done + 1 ? "next" : "later";
  });
}

/** What tapping Set `set` asks the server: the next set done, the last one done taken back, or nothing (any other). */
export function setTap(workout: Pick<GymKidWorkout, "sets" | "setsDone" | "finished">, set: number): { done: boolean } | null {
  const look = setLooks(workout)[set - 1];
  return look === "next" ? { done: true } : look === "undo" ? { done: false } : null;
}

/** The card while the server answers a tap: one more set done, or one fewer. Finishing waits for the server. */
export function afterTap<T extends GymKidWorkout>(workout: T, done: boolean): T {
  const sets = Math.max(1, Math.floor(workout.sets) || 1);
  const now = setsDoneOf(workout);
  if (workout.finished) return workout;
  // The last set shows done only once the server says the workout is finished (and has paid).
  const next = done ? Math.min(sets - 1, now + 1) : Math.max(0, now - 1);
  return next === now ? workout : { ...workout, setsDone: next };
}

/** What the server said to a set's tap (POST /api/kiosk/gym/kids/:id/sets/:set). */
export type SetAnswer =
  | { ok: true; sets: number; setsDone: number; finished: boolean; justFinished: boolean; pointsEarned: number }
  | { ok: false; problem: string; reload: boolean };

/**
 * A set's answer from the response: the new count, or a problem in a kid's words. "Do the sets in order",
 * "already finished" and a workout that's gone mean the card was out of date: `reload` (no message for the
 * first two; the card is simply redrawn as it is).
 */
export function setAnswerOf(status: number, body: unknown): SetAnswer {
  const reply = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
  if (status >= 200 && status < 300 && reply.ok === true) {
    const number = (value: unknown, fallback: number) => (typeof value === "number" && Number.isFinite(value) ? value : fallback);
    return {
      ok: true,
      sets: number(reply.sets, 1),
      setsDone: number(reply.setsDone, 0),
      finished: reply.finished === true,
      justFinished: reply.justFinished === true,
      pointsEarned: Math.max(0, number(reply.pointsEarned, 0)),
    };
  }
  if (status === 409) return { ok: false, problem: "", reload: true };
  if (status === 404) return { ok: false, problem: "That workout isn't on today anymore.", reload: true };
  if (status === 429) return { ok: false, problem: "That's a lot of taps. Try again in a bit.", reload: false };
  return { ok: false, problem: "Couldn't save that. Try again.", reload: false };
}

/**
 * What the server would answer a tap, worked out here: for the signed-in preview, which sends nothing anywhere (the
 * server's markGymSet rules: in order, the last one done comes back, finished stays finished, the last set pays).
 */
export function answerHere(workout: GymKidWorkout, set: number, done: boolean): SetAnswer {
  const sets = Math.max(1, Math.floor(workout.sets) || 1);
  const now = setsDoneOf(workout);
  const answer = (setsDone: number, justFinished = false) => ({
    ok: true as const, sets, setsDone, finished: setsDone >= sets, justFinished, pointsEarned: justFinished ? Math.max(0, workout.points) : 0,
  });
  if (workout.finished) return done ? answer(sets) : { ok: false, problem: "", reload: true };
  if (set < 1 || set > sets) return { ok: false, problem: "", reload: true };
  if (done ? set <= now : set > now) return answer(now);
  if (set !== (done ? now + 1 : now)) return { ok: false, problem: "", reload: true };
  const next = done ? now + 1 : now - 1;
  return answer(next, next >= sets);
}

/** The workout once the server answered: its count and finished as the server has them. */
export function withAnswer<T extends GymKidWorkout>(workout: T, answer: Extract<SetAnswer, { ok: true }>): T {
  return { ...workout, sets: answer.sets, setsDone: answer.setsDone, finished: answer.finished };
}

// ── A kid finished: the one moment everything else hangs on ─────────────────
// The congratulations (components/kiosk/KioskGymCongrats.tsx) listens here, and so can anything else that
// wants the moment (a spoken "Great job, Holden!" later), without touching the cards or the celebration.

export interface KidFinished {
  /** The kid's first name. */
  name: string;
  kidColor: string | null;
  /** Stars it paid (0 when the routine is worth none). */
  stars: number;
  /** The workout's name. */
  workout: string;
  /** Where on the screen it happened (the last set's button), for the stars to fly from. */
  from: { x: number; y: number } | null;
}

type FinishListener = (finish: KidFinished) => void;
const finishListeners = new Set<FinishListener>();

/** Says a kid just finished today's gym workout (the server's `justFinished`: the stars are paid). */
export function announceKidFinished(finish: KidFinished): void {
  for (const listener of [...finishListeners]) {
    try { listener(finish); } catch { /* one listener's trouble never stops the others */ }
  }
}

/** Hears every kid who finishes; returns the way to stop. */
export function onKidFinished(listener: FinishListener): () => void {
  finishListeners.add(listener);
  return () => { finishListeners.delete(listener); };
}

/** How long "Great job!" stays unless tapped away. */
export const CONGRATS_MS = 3_500;
/** A congratulations waiting behind a PIN pad gives up after this long (it's about the moment). */
export const CONGRATS_WAIT_MS = 15_000;

/** "Great job, Holden!" */
export function congratsLine(name: string): string {
  const first = name.trim().split(/\s+/)[0] ?? "";
  return first ? `Great job, ${first}!` : "Great job!";
}

/** "+1 star", "+5 stars"; nothing for none. */
export function starsLine(stars: number): string | null {
  return stars > 0 ? `+${stars} ${stars === 1 ? "star" : "stars"}` : null;
}

/** "3 sets", "1 set". */
export function setsText(sets: number): string {
  return `${sets} ${sets === 1 ? "set" : "sets"}`;
}
