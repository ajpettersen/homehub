// Checking off the parts of the parents' workout on the gym screen (owner,
// 2026-12-29): what the screen shows the moment a check is tapped, and how a
// tap that couldn't be saved is kept and tried again. (Before this, a Done the
// server refused or never got was dropped without a word.) Pure, for
// test/gym-sections.test.mjs; components/kiosk/useGymChecks.ts sends them.

import type { GymExercise, GymSectionState, GymToday, GymWorkout } from "./gymScreen.ts";
import { isGymSection, lastSection, perSideOf, sectionList, sectionsOf, type GymSection } from "./gymSections.ts";

export type SectionedGymExercise = GymExercise & { section: GymSection; perSide: boolean };
export type SectionedGymWorkout = Omit<GymWorkout, "exercises" | "sections"> & { exercises: SectionedGymExercise[]; sections: GymSectionState[] };

/** The workout with every exercise's part and side, and its parts in order: as the server says, else worked out the same way here. */
export function sectioned(workout: GymWorkout): SectionedGymWorkout {
  const guessed = sectionsOf(workout.exercises);
  const exercises = workout.exercises.map((exercise, index) => ({ ...exercise, section: exercise.section ?? guessed[index], perSide: perSideOf(exercise) }));
  const checked = new Map((workout.sections ?? []).map(state => [state.section, state.checkedAt]));
  return { ...workout, exercises, sections: sectionList(exercises).map(section => ({ section, checkedAt: checked.get(section) ?? null })) };
}

/** A run is one list with one check (it has no weights to split off): the workout with no parts. */
export const unsectioned = (workout: GymWorkout): SectionedGymWorkout => ({ ...sectioned(workout), sections: [] });

/** A check tapped here and not saved yet. `section` null: the whole workout (one with no exercises listed). */
export interface PendingCheck {
  workoutId: string;
  section: GymSection | null;
  done: boolean;
  /** When it was tapped: the server keeps this time however late it arrives. */
  at: string;
  /** Tries that failed. */
  tries: number;
  /** It was sent, so the server may have it although no answer came: said with every later try, after a reload too. */
  sent?: boolean;
  /** The server isn't ready to keep it (before migration 0162): kept here, and nothing said about it. */
  quiet?: boolean;
}
/** The day's checks still to save, by workout and part: a newer tap on the same one replaces the older. */
export interface PendingChecks { date: string; items: Record<string, PendingCheck> }

export const checkKey = (check: Pick<PendingCheck, "workoutId" | "section">) => `${check.workoutId}:${check.section ?? "all"}`;
export const noChecks = (date: string): PendingChecks => ({ date, items: {} });

/** What was kept in the browser, if it's for `date`; anything else (another day, or not ours) is dropped. */
export function storedChecks(raw: string | null, date: string): PendingChecks {
  try {
    const value = JSON.parse(raw ?? "null") as PendingChecks | null;
    if (!value || value.date !== date || typeof value.items !== "object") return noChecks(date);
    const items: PendingChecks["items"] = {};
    for (const item of Object.values(value.items)) {
      if (typeof item?.workoutId !== "string" || (item.section !== null && !isGymSection(item.section)) || typeof item.done !== "boolean" || typeof item.at !== "string") continue;
      items[checkKey(item)] = { workoutId: item.workoutId, section: item.section, done: item.done, at: item.at, tries: 0, ...(item.sent ? { sent: true } : {}), ...(item.quiet ? { quiet: true } : {}) };
    }
    return { date, items };
  } catch {
    return noChecks(date);
  }
}

/** Whether what was kept is from another day and holds a check that was never saved (one the server wasn't ready for doesn't count). */
export function leftUnsaved(raw: string | null, date: string): boolean {
  try {
    const value = JSON.parse(raw ?? "null") as PendingChecks | null;
    return !!value && value.date !== date && Object.values(value.items ?? {}).some(item => typeof item?.workoutId === "string" && !item.quiet);
  } catch {
    return false;
  }
}

/**
 * What a check is sent with: the tablet's time for it, how long ago that was, and whether it was sent before. The server
 * works out the real time from the age on its own clock. `since`: ms since the tap by a clock that can't be set
 * (performance.now), while this page has been open; the longer of the two, so a retry never looks newer than it is.
 */
export function tapFields(item: PendingCheck, now: number, since?: number): { at: string; ageMs: number; resend: boolean } {
  return { at: item.at, ageMs: Math.round(Math.max(now - Date.parse(item.at), since ?? -Infinity)), resend: item.sent === true };
}

/** A workout with one check made (or taken back): the last part's, or the whole workout's, is its done. */
export function withCheck<T extends GymWorkout>(workout: T, check: Pick<PendingCheck, "section" | "done" | "at">): T {
  const sections = sectioned(workout).sections.map(state => state.section !== check.section ? state
    : { ...state, checkedAt: check.done ? state.checkedAt ?? check.at : null });
  const finishes = check.section === null || check.section === lastSection(sections.map(state => state.section));
  return { ...workout, sections, ...(finishes ? { done: check.done } : {}) };
}

/** Today's workouts with the checks still to save shown as made. */
export function withPending(today: GymToday, pending: PendingChecks | null): GymToday {
  if (!pending || pending.date !== today.date) return today;
  const items = Object.values(pending.items);
  if (!items.length) return today;
  return { ...today, workouts: today.workouts.map(workout => items.filter(item => item.workoutId === workout.id).reduce(withCheck, workout)) };
}

/** What a refusal means: it can never be saved, wait for the PIN, keep it quietly, or try again. */
export function checkRefusal(status: number | null, code?: unknown): "drop" | "locked" | "quiet" | "again" {
  if (status === 400 || status === 404 || status === 409) return "drop";
  if (status === 423) return "locked";
  return status === 503 && code === "not_ready" ? "quiet" : "again";
}

/** How long to wait after `tries` failures: 2, 4, 8, 16, then every 30 seconds; every 5 minutes for a quiet one. */
export const retryAfterMs = (tries: number, quiet = false) => (quiet ? 5 * 60_000 : Math.min(30_000, 1_000 * 2 ** Math.max(1, tries)));

/** Whether to say something isn't saved yet: a try failed, and it isn't a quiet one. */
export const notSavedYet = (pending: PendingChecks | null) => Object.values(pending?.items ?? {}).some(item => item.tries > 0 && !item.quiet);
