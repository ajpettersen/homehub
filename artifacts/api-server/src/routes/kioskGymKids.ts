import { Router } from "express";
import { db } from "@workspace/db";
import { getKioskScope, requireWorkoutScreen } from "../lib/kioskAccess";
import { allowGymSetTap, gymKidWorkouts, markGymSet, ROUTINE_SETS_MAX } from "../lib/kidRoutines";
import { allowScore, deleteScore, rememberScore, saveScore, takeUndo } from "../lib/kidExerciseScores";
import { recordActivity } from "../lib/householdActivity";
import { dateInMaintenanceTimeZone, resolveMaintenanceTimeZone } from "../lib/maintenanceDates";
import { snowOrColdToday } from "../lib/routineWeather";

// Kids' workouts on the gym screen (AJ, 2026-12-24: "Can we add kids workouts
// with stars to the little homie?"). A kid's gym workout is one of their
// routines a parent marked "Shows on: Gym screen" in Kids → Routines
// (lib/kidRoutines.ts, migration 0151): its steps are the exercises, done in
// sets. The whole power here: read today's, and mark a set done or take the
// last one back. Routines are set up only in the signed-in app.
//
// Behind requireWorkoutScreen only, never requireGymUnlocked: kids use the
// screen on their own, so these work while it's locked. The unlock PIN keeps
// guarding the parents' workouts and photos exactly as before; nothing here
// reads a workout, a parent or a photo. Kids show by first name and colour.
//
// Finishing the last set pays the routine's stars at once, once a day, with
// no parent's approval (AJ's choice, 2026-12-24, as the kitchen's routines
// do), through the kitchen routines' own payout. Set taps have their own
// allowance (allowGymSetTap, 300 an hour), apart from the kitchen's. The day is the screen's own, from
// `timezone`, like the kitchen's routines. Logs only error names: never a
// routine, exercise or kid's name.

const router = Router();

function screenDay(timezone: unknown): string | null {
  const zone = resolveMaintenanceTimeZone(timezone);
  return zone ? dateInMaintenanceTimeZone(zone) : null;
}

function idParam(value: unknown): number | null {
  const id = Number(value);
  return Number.isInteger(id) && id > 0 && id <= 2_147_483_647 ? id : null;
}

router.get("/kiosk/gym/kids", requireWorkoutScreen, async (req, res) => {
  try {
    const scope = getKioskScope(res);
    const day = screenDay(req.query.timezone);
    if (!day) {
      res.status(400).json({ error: "Invalid timezone" });
      return;
    }
    res.setHeader("Cache-Control", "no-store");
    res.json({ today: day, workouts: await gymKidWorkouts(db, scope.householdId, day, await snowOrColdToday(scope.householdId, day)) });
  } catch (err) {
    req.log.warn({ err: { name: (err as Error)?.name } }, "Gym screen kids' workouts failed");
    res.status(500).json({ error: "Internal server error" });
  }
});

// A set done (the next one) or taken back (the last one done). Body: { timezone, done }. A workout with a game once
// at the end (migration 0162) takes it as one more set after its last.
router.post("/kiosk/gym/kids/:id/sets/:set", requireWorkoutScreen, async (req, res) => {
  try {
    const scope = getKioskScope(res);
    const id = idParam(req.params.id);
    const set = Number(req.params.set);
    if (id === null || !Number.isInteger(set) || set < 1 || set > ROUTINE_SETS_MAX + 1) {
      res.status(400).json({ error: "Invalid set" });
      return;
    }
    const day = screenDay(req.body?.timezone);
    if (!day) {
      res.status(400).json({ error: "Invalid timezone" });
      return;
    }
    if (typeof req.body?.done !== "boolean") {
      res.status(400).json({ error: "Say done or not" });
      return;
    }
    if (!allowGymSetTap(scope.householdId)) {
      res.status(429).json({ error: "That's a lot of taps. Try again in a bit." });
      return;
    }
    const result = await markGymSet(db, { householdId: scope.householdId, routineId: id, set, day, done: req.body.done });
    if (result.kind === "invalid") {
      res.status(400).json({ error: "Invalid set" });
      return;
    }
    if (result.kind === "missing") {
      res.status(404).json({ error: "That workout is gone." });
      return;
    }
    if (result.kind === "order") {
      res.status(409).json({ code: "order", error: "Do the sets in order." });
      return;
    }
    if (result.kind === "finished") {
      res.status(409).json({ code: "finished", error: "Already finished today." });
      return;
    }
    if (result.justFinished) {
      // As the kid's own (any family account sees it, like a chore done); the stars are in their history.
      await recordActivity({
        householdId: scope.householdId,
        kind: "workout.kid_done",
        actor: { memberId: result.memberId, label: null },
        target: result.name,
        detail: "at the gym screen",
        groupKey: "gym",
      });
    }
    res.json({ ok: true, sets: result.sets, setsDone: result.setsDone, finished: result.finished, justFinished: result.justFinished, pointsEarned: result.pointsEarned });
  } catch (err) {
    req.log.error({ err: { name: (err as Error)?.name } }, "Failed to mark a gym set");
    res.status(500).json({ error: "Internal server error" });
  }
});

// ── Personal bests (migration 0155) ────────────────────────────────────────────
// A kid types a score for an exercise that keeps one (a parent switched "Keep score" on in Kids → Routines):
// its highest number, or its fastest or longest time in whole seconds. The server checks the exercise is in this household's gym
// workout on today, for a kid, and keeps score; the household is always the screen's. No stars, ever (a kid could
// type their way to them), no Activity item, no speech. Undo takes back only the score this same screen saved in
// the last 15 s. Never logs a score, a name or an exercise.

/** Who a screen is for its Undo: its id (a gym screen always has one). */
function screenKey(res: Parameters<typeof getKioskScope>[0]): string {
  const scope = getKioskScope(res);
  return scope.screen?.id ?? `household-${scope.householdId}`;
}

// Body: { timezone, value } (a whole number; seconds for a time).
router.post("/kiosk/gym/kids/:id/exercises/:step/score", requireWorkoutScreen, async (req, res) => {
  try {
    const scope = getKioskScope(res);
    const id = idParam(req.params.id);
    const step = idParam(req.params.step);
    if (id === null || step === null) {
      res.status(400).json({ error: "Invalid exercise" });
      return;
    }
    const day = screenDay(req.body?.timezone);
    if (!day) {
      res.status(400).json({ error: "Invalid timezone" });
      return;
    }
    if (typeof req.body?.value !== "number") {
      res.status(400).json({ error: "Type a number" });
      return;
    }
    if (!allowScore(scope.householdId)) {
      res.status(429).json({ error: "That's a lot of scores. Try again in a bit." });
      return;
    }
    const result = await saveScore(db, { householdId: scope.householdId, routineId: id, stepId: step, day, value: req.body.value });
    if (result.kind === "missing") {
      res.status(404).json({ error: "That exercise doesn't keep score today." });
      return;
    }
    if (result.kind === "invalid") {
      res.status(400).json({ error: "That number won't fit. Try again." });
      return;
    }
    if (result.kind === "needsMigration") {
      res.status(503).json({ error: "Personal bests aren't switched on yet." });
      return;
    }
    rememberScore(result.scoreId, screenKey(res), scope.householdId);
    res.json({
      ok: true, scoreId: String(result.scoreId), kind: result.scoreKind, value: result.value,
      previousBest: result.previousBest, best: result.best, newBest: result.newBest,
    });
  } catch (err) {
    req.log.error({ err: { name: (err as Error)?.name } }, "Failed to save a gym score");
    res.status(500).json({ error: "Internal server error" });
  }
});

// Undo: the score this screen just saved, within 15 s, once.
router.post("/kiosk/gym/kids/scores/:id/undo", requireWorkoutScreen, async (req, res) => {
  try {
    const scope = getKioskScope(res);
    const id = idParam(req.params.id);
    if (id === null) {
      res.status(400).json({ error: "Invalid score" });
      return;
    }
    if (!takeUndo(id, screenKey(res), scope.householdId)) {
      res.status(409).json({ error: "It's too late to undo that. A parent can fix it in the app." });
      return;
    }
    const result = await deleteScore(db, scope.householdId, id);
    if (result.kind === "missing") {
      res.status(404).json({ error: "That score is gone." });
      return;
    }
    res.json({ ok: true, kind: result.scoreKind, best: result.best });
  } catch (err) {
    req.log.error({ err: { name: (err as Error)?.name } }, "Failed to undo a gym score");
    res.status(500).json({ error: "Internal server error" });
  }
});

export default router;
