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

import { CARD_ACROSS_PX, GYM_KINDS, cardsGeometry, shownKind, type GymWorkoutKind } from "./gymScreen.ts";

/** What an exercise keeps score of (Kids → Routines → Keep score, migration 0155): the highest number, the fastest time
 * or the longest time ("plank as long as you can"). */
export type ScoreKind = "highest" | "fastest" | "longest";

/**
 * One exercise: a routine step's words and picture (components/kiosk/routineIcons.ts), and `score` when a parent
 * switched "Keep score" on for it: its kind and the kid's best so far (null before the first).
 */
export interface GymKidExercise {
  id: string; text: string; icon: string; score?: { kind: ScoreKind; best: number | null };
  /** Once at the end (owner, 2026-12-29): not part of the sets; it shows after the last one, and finishing it pays the stars. */
  atEnd?: boolean;
}

/** A kid's workout today, as GET /api/kiosk/gym/kids sends it (first names only, no ids of people). */
export interface GymKidWorkout {
  id: string;
  kidName: string;
  kidColor: string | null;
  name: string;
  /** Stars for finishing every set. */
  points: number;
  sets: number;
  /** Sets done today: 0 up to `sets` (all once finished; all and not finished: the game at the end is left). */
  setsDone: number;
  finished: boolean;
  exercises: GymKidExercise[];
  /** Whether it ends in a game, on a copy whose list leaves it out (cardWorkout). */
  endGame?: boolean;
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

// ── The game once at the end ──
/** Whether the workout ends in a game (or any exercise) done once. */
export const hasEndGame = (workout: Pick<GymKidWorkout, "exercises" | "endGame">): boolean => workout.endGame ?? workout.exercises.some(exercise => exercise.atEnd);
/** Every set done and the game left to play. */
export const atEndGame = (workout: Pick<GymKidWorkout, "exercises" | "endGame" | "sets" | "setsDone" | "finished">): boolean =>
  !workout.finished && hasEndGame(workout) && setsDoneOf(workout) >= Math.max(1, Math.floor(workout.sets) || 1);
/** The game's place after the sets: what the server calls its "set". */
export const endGameSet = (workout: Pick<GymKidWorkout, "sets">): number => Math.max(1, Math.floor(workout.sets) || 1) + 1;
/** What there is to do now: the sets' exercises, then only the game, and all of it once finished (a score can still be beaten). */
export function exercisesNow(workout: GymKidWorkout): GymKidExercise[] {
  if (workout.finished) return workout.exercises;
  const game = atEndGame(workout);
  return workout.exercises.filter(exercise => !!exercise.atEnd === game);
}
/** The workout as its card draws it: what there is to do now. */
export const cardWorkout = (workout: GymKidWorkout): GymKidWorkout => (hasEndGame(workout) ? { ...workout, endGame: true, exercises: exercisesNow(workout) } : workout);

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

/** What tapping Set `set` (or the game after them) asks the server: the next set done, the last one done taken back, or nothing (any other). */
export function setTap(workout: Pick<GymKidWorkout, "sets" | "setsDone" | "finished" | "exercises" | "endGame">, set: number): { done: boolean } | null {
  if (set === endGameSet(workout)) return atEndGame(workout) ? { done: true } : null;
  const look = setLooks(workout)[set - 1];
  return look === "next" ? { done: true } : look === "undo" ? { done: false } : null;
}

/** The card while the server answers a tap: one more set done, or one fewer. Finishing waits for the server. */
export function afterTap<T extends GymKidWorkout>(workout: T, done: boolean): T {
  const sets = Math.max(1, Math.floor(workout.sets) || 1);
  const now = setsDoneOf(workout);
  if (workout.finished) return workout;
  // What finishes it (the last set, or the game after it) shows done only once the server says so (and has paid).
  const next = done ? Math.min(hasEndGame(workout) ? sets : sets - 1, now + 1) : Math.max(0, now - 1);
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
  const total = sets + (hasEndGame(workout) ? 1 : 0);
  const answer = (done: number, justFinished = false) => ({
    ok: true as const, sets, setsDone: Math.min(done, sets), finished: done >= total, justFinished, pointsEarned: justFinished ? Math.max(0, workout.points) : 0,
  });
  if (workout.finished) return done ? answer(total) : { ok: false, problem: "", reload: true };
  if (set < 1 || set > total) return { ok: false, problem: "", reload: true };
  if (done ? set <= now : set > now) return answer(now);
  if (set !== (done ? now + 1 : now)) return { ok: false, problem: "", reload: true };
  const next = done ? now + 1 : now - 1;
  return answer(next, next >= total);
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


// ── The kids' cards on the Workout tab (components/kiosk/KioskGymWorkouts.tsx, KioskGymScreen.tsx) ──
// A kid's workout is always on Workout, beside the parents' strength workouts, and open while the parents' are
// locked. These are the tabs' rules with the kids counted; the parents' own stay in lib/gymScreen.ts.

/** Today's kinds, in tab order, with the kids': Workout as soon as one kid has a workout today. */
export function kindsWithKids(kinds: GymWorkoutKind[], kids: number): GymWorkoutKind[] {
  if (kids <= 0 || kinds.includes("workout")) return kinds;
  return GYM_KINDS.filter(kind => kind === "workout" || kinds.includes(kind));
}

/**
 * The tab on screen with the kids' cards: with a kid's workout today, Workout unless Run is picked (and has a
 * parent's run), as the resting clock's tap does (lib/gymScreen.ts wakeTab); else the parents' rule (shownKind: the
 * one picked while it has a workout, else the first not done yet).
 */
export function shownKindWithKids(workouts: Parameters<typeof shownKind>[0], kids: number, picked: GymWorkoutKind | null): GymWorkoutKind | null {
  if (kids > 0) return picked === "run" && shownKind(workouts, "run") === "run" ? "run" : "workout";
  return shownKind(workouts, picked);
}

/**
 * Counting how many cards go across: a kid's this narrow, two set buttons side by side (a parent's is
 * CARD_ACROSS_PX). Two parents and four kids fit across the 853 px tablet.
 */
export const KID_CARD_ACROSS_PX = 120;

/**
 * How a tab's cards go across `width` px, in order (`kid`: which are kids' cards): all of them at once when they fit
 * at their narrowest, else groups of as many as fit beside a pager `pagerPx` wide. Each entry is a group's size.
 */
export function cardGroupSizes(kid: boolean[], width: number, pagerPx: number): number[] {
  if (kid.length === 0) return [];
  const gap = cardsGeometry(2).cardGap;
  const fitFrom = (from: number, room: number) => {
    let used = -gap;
    let count = 0;
    for (let at = from; at < kid.length; at++) {
      used += gap + (kid[at] ? KID_CARD_ACROSS_PX : CARD_ACROSS_PX);
      if (used > room) break;
      count += 1;
    }
    return Math.max(1, count);
  };
  if (fitFrom(0, width) >= kid.length) return [kid.length];
  const room = Math.max(0, width - pagerPx);
  const sizes: number[] = [];
  for (let at = 0; at < kid.length; at += sizes[sizes.length - 1]) sizes.push(fitFrom(at, room));
  return sizes;
}

/** A row of cards is never stacked shorter than this, px (portrait: the parents' over the kids'). */
export const STACK_ROW_MIN_PX = 320;
/** Between the two rows, px. */
export const STACK_ROW_GAP_PX = 8;

/**
 * On a tall screen (portrait), the parents' cards in one row over the kids' in another, rather than a pager: when
 * they don't all go across, but each row does and both are at least STACK_ROW_MIN_PX tall. The first kid's card's
 * place (the kids' come after the parents'), else null.
 */
export function kidsRowAt(kid: boolean[], width: number, height: number): number | null {
  const first = kid.indexOf(true);
  if (first <= 0 || height < 2 * STACK_ROW_MIN_PX + STACK_ROW_GAP_PX) return null;
  if (cardGroupSizes(kid, width, 0).length === 1) return null;
  const fits = (part: boolean[]) => cardGroupSizes(part, width, 0).length === 1;
  return fits(kid.slice(0, first)) && fits(kid.slice(first)) ? first : null;
}


// ── Personal bests (AJ, 2026-12-24: "Build personal bests"; routes/kioskGymKids.ts, migration 0155) ──────────
// An exercise that keeps score shows a chip on its row (a trophy and "42" or "0:38", or "+ Score" before the first);
// tapping it opens the number pad (components/kiosk/KioskGymNumberPad.tsx). A beaten best is "New best!" in the
// congratulations' style; any other score still saves, with the best to beat. No stars, ever, and nothing said.

/** A highest score: 0–9999. A fastest one: whole seconds, 0:01–59:59 (the server checks the same). */
export const SCORE_HIGHEST_MAX = 9999;
export const SCORE_FASTEST_MAX = 59 * 60 + 59;

/** A score as the card shows it: "42", or a time "0:38" / "12:05". */
export function scoreText(kind: ScoreKind, value: number): string {
  if (kind === "highest") return String(Math.round(value));
  const seconds = Math.max(0, Math.round(value));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

/** The chip's words, beside its trophy or plus: "42", "0:38", or "Score" before the first. */
export function scoreChipText(score: NonNullable<GymKidExercise["score"]>): string {
  return score.best === null ? "Score" : scoreText(score.kind, score.best);
}

/** A finger's height for a row that keeps score, px. */
export const SCORE_ROW_PX = 44;
/**
 * How tall the rows that keep score are drawn (at least), px, from the height a column has left: up to a finger's,
 * the same for all of them, never so tall that the column no longer fits. Null: as they were measured. Worked out
 * after the type is chosen, so it never makes the words smaller.
 */
export function scoreRowMinPx(heights: number[], scored: boolean[], room: number): number | null {
  for (let px = SCORE_ROW_PX; px > 0; px--) {
    if (!heights.some((height, i) => scored[i] && height < px)) return null;
    if (heights.reduce((sum, height, i) => sum + (scored[i] ? Math.max(height, px) : height), 0) <= room) return px;
  }
  return null;
}

/**
 * The digits typed on the pad as a score, or null when it isn't one yet. A number is the digits (at most 4). A time
 * fills from the right like a microwave: "38" is 0:38, "138" is 1:38, "1205" is 12:05 (at most 4 digits, seconds
 * under 60, at least 0:01).
 */
export function padValue(kind: ScoreKind, digits: string): number | null {
  if (!/^\d{1,4}$/.test(digits)) return null;
  if (kind === "highest") {
    const value = Number(digits);
    return value <= SCORE_HIGHEST_MAX ? value : null;
  }
  const padded = digits.padStart(4, "0");
  const minutes = Number(padded.slice(0, 2));
  const seconds = Number(padded.slice(2));
  if (seconds > 59) return null;
  const value = minutes * 60 + seconds;
  return value >= 1 && value <= SCORE_FASTEST_MAX ? value : null;
}

/** The pad's display for the digits typed: "42", or a time "1:38" (with "0:00" before any digit). */
export function padDisplay(kind: ScoreKind, digits: string): string {
  if (kind === "highest") return digits || "0";
  const padded = digits.padStart(3, "0");
  return `${Number(padded.slice(0, -2))}:${padded.slice(-2)}`;
}

/** Whether a score beats the best (the first always does; a tie never). The server's rule. */
export function beatsBest(kind: ScoreKind, value: number, best: number | null): boolean {
  return best === null || (kind === "fastest" ? value < best : value > best);
}

/** What the server said to a score (POST /api/kiosk/gym/kids/:id/exercises/:step/score). */
export type ScoreAnswer =
  | { ok: true; scoreId: string; kind: ScoreKind; value: number; previousBest: number | null; best: number; newBest: boolean }
  | { ok: false; problem: string; reload: boolean };

export function scoreAnswerOf(status: number, body: unknown): ScoreAnswer {
  const reply = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
  const number = (value: unknown) => (typeof value === "number" && Number.isFinite(value) ? value : null);
  if (status >= 200 && status < 300 && reply.ok === true && typeof reply.scoreId === "string" && (reply.kind === "highest" || reply.kind === "fastest" || reply.kind === "longest")
    && number(reply.value) !== null && number(reply.best) !== null) {
    return {
      ok: true, scoreId: reply.scoreId, kind: reply.kind, value: number(reply.value)!, previousBest: number(reply.previousBest),
      best: number(reply.best)!, newBest: reply.newBest === true,
    };
  }
  if (status === 404) return { ok: false, problem: "That exercise doesn't keep score today.", reload: true };
  if (status === 429) return { ok: false, problem: "That's a lot of scores. Try again in a bit.", reload: false };
  if (status === 400) return { ok: false, problem: "That number won't fit. Try again.", reload: false };
  if (status === 503) return { ok: false, problem: "Personal bests aren't switched on yet.", reload: false };
  return { ok: false, problem: "Couldn't save that. Try again.", reload: false };
}

/** The signed-in preview's answer, worked out here (it sends nothing anywhere). */
export function scoreAnswerHere(kind: ScoreKind, value: number, best: number | null, id: string): ScoreAnswer {
  const newBest = beatsBest(kind, value, best);
  return { ok: true, scoreId: id, kind, value, previousBest: best, best: newBest ? value : best!, newBest };
}

/** The kids' workouts with one exercise's best changed (after a save or an Undo). */
export function withBest<T extends GymKidWorkout>(workouts: T[], workoutId: string, exerciseId: string, best: number | null): T[] {
  return workouts.map(workout => workout.id !== workoutId ? workout : {
    ...workout,
    exercises: workout.exercises.map(exercise => exercise.id === exerciseId && exercise.score ? { ...exercise, score: { ...exercise.score, best } } : exercise),
  });
}

/** What the pad says under the number: "Best to beat: 6", "Time to beat: 0:38 (faster wins)", or "(longer wins)". */
export function bestToBeatLine(kind: ScoreKind, best: number): string {
  if (kind === "highest") return `Best to beat: ${scoreText(kind, best)}`;
  return `Time to beat: ${scoreText(kind, best)} (${kind === "fastest" ? "faster" : "longer"} wins)`;
}

/** The friendly line after a score that didn't beat the best (or a first one). */
export function scoreSavedLine(answer: Extract<ScoreAnswer, { ok: true }>, kidName: string): string {
  const name = kidName.trim().split(/\s+/)[0] || "";
  const value = scoreText(answer.kind, answer.value);
  if (answer.previousBest === null) return `${name ? `${name}'s` : "A"} first score: ${value}. Now beat it!`;
  if (answer.newBest) return `New best: ${value}!`;
  return `Saved ${value}. Nice try! The best to beat is ${scoreText(answer.kind, answer.best)}.`;
}

// "New best!": the congratulations (KioskGymCongrats) listens here too.
export interface KidBest {
  name: string;
  kidColor: string | null;
  /** The exercise's words. */
  exercise: string;
  /** "42" or "0:38". */
  value: string;
}
type BestListener = (best: KidBest) => void;
const bestListeners = new Set<BestListener>();

export function announceKidBest(best: KidBest): void {
  for (const listener of [...bestListeners]) {
    try { listener(best); } catch { /* one listener's trouble never stops the others */ }
  }
}

export function onKidBest(listener: BestListener): () => void {
  bestListeners.add(listener);
  return () => { bestListeners.delete(listener); };
}
