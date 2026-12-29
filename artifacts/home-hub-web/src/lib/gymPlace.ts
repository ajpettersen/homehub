// The gym screen picking up a new version by itself (GET /api/kiosk/gym/lock's
// `buildId`; the kitchen's rule is lib/kioskVersionReload.ts), and where it was
// then, so it comes back to the same tab, part and resting screen. Pure, for
// test/gym-version-reload.test.mjs; pages/WorkoutScreen.tsx reloads.

import { GYM_IDLE_MS, gymStaysAwake } from "./gymHours.ts";
import { isGymSection, type GymSection } from "./gymSections.ts";
import type { GymWorkoutKind } from "./gymScreen.ts";
import { shouldReloadForBuild } from "./kioskVersionReload.ts";

/** What the gym screen shows, kept up to date by its components; nothing is drawn from it. */
export interface GymPlace {
  tab: "workouts" | "music";
  kind: GymWorkoutKind | null;
  /** The parents' workout and part somebody picked; null: whatever is next. */
  picked: { workoutId: string; section: GymSection | null } | null;
  resting: boolean;
  lastTouch: number;
}
export const gymPlace: GymPlace = { tab: "workouts", kind: null, picked: null, resting: false, lastTouch: Date.now() };

/** A celebration, its characters and its spoken line are over this long after it was called for. */
export const CHEER_MS = 60_000;

/**
 * Whether to reload for a newer version now: nobody touched the screen for 2 minutes (10 between 6 and 10 AM Central,
 * when somebody may be mid-workout without touching it), no pad or keypad is up, no check is waiting to be saved, no
 * kid is being cheered, and it didn't reload in the last 10 minutes.
 */
export function gymReloadDue(input: {
  running: string | null; latest: string | null | undefined; now: number; lastTouch: number; lastReloadAt: number | null;
  padUp: boolean; unsaved: boolean; cheeredAt: number | null;
}): boolean {
  if (input.unsaved || (input.cheeredAt !== null && input.now - input.cheeredAt < CHEER_MS)) return false;
  if (gymStaysAwake(input.now) && input.now - input.lastTouch < GYM_IDLE_MS) return false;
  return shouldReloadForBuild({
    running: input.running, latest: input.latest, now: input.now, lastUsed: input.lastTouch, lastReloadAt: input.lastReloadAt,
    // Never the kitchen's "waited long enough for 30 quiet seconds": a set takes longer than that.
    outSince: null,
    busy: { timerRinging: false, talking: false, cameraOpen: false, pinPadOpen: input.padUp, cooking: false, popupUp: false },
  });
}

/** Kept for the reload only: an older one is another visit's. */
export const PLACE_KEY = "homehub.gym.placeForReload";
const PLACE_MS = 2 * 60_000;

export const placeText = (place: GymPlace, now: number) => JSON.stringify({ ...place, at: now });

/** The place kept by a reload just now; null for anything else. */
export function placeFrom(raw: string | null, now: number): GymPlace | null {
  try {
    const value = JSON.parse(raw ?? "null") as (Partial<GymPlace> & { at?: unknown }) | null;
    if (!value || typeof value.at !== "number" || value.at > now || now - value.at > PLACE_MS) return null;
    const { picked } = value;
    return {
      tab: value.tab === "music" ? "music" : "workouts",
      kind: value.kind === "run" || value.kind === "workout" ? value.kind : null,
      picked: picked && typeof picked.workoutId === "string" && (picked.section === null || isGymSection(picked.section)) ? { workoutId: picked.workoutId, section: picked.section } : null,
      resting: value.resting === true,
      lastTouch: typeof value.lastTouch === "number" && value.lastTouch <= now ? value.lastTouch : now,
    };
  } catch {
    return null;
  }
}
