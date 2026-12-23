import { Router } from "express";
import { db } from "@workspace/db";
import { getKioskScope, requireKioskPairing } from "../lib/kioskAccess";
import { allowRoutineStart, allowStepMark, kioskRoutines, markRoutineStep, routineSetStart, startRoutine } from "../lib/kidRoutines";
import { dateInMaintenanceTimeZone, resolveMaintenanceTimeZone } from "../lib/maintenanceDates";
import { routineMoment } from "../lib/routineDay";
import { isMorningRoutine } from "../lib/routineWindowRules";
import { snowOrColdToday } from "../lib/routineWeather";

// The wall screen's routines: read today's, tick a step done or not done, and
// Start a morning routine on a day off. That's the whole power: routines are
// set up only in the signed-in app. Finishing one can credit the parent-set
// points once per routine per local day (lib/kidRoutines.ts); no money moves.
// The day is the screen's own, from `timezone` like /api/kiosk/summary.
// A morning routine's tick is taken only while it's open today
// (lib/routineWindowRules.ts): on a day off it opens with the first kid's Hatch
// wake-up or Start, never at its set time. After school and bedtime routines
// take ticks at any time, as before. Logs only error names.

const router = Router();

function screenZone(timezone: unknown): { zone: string; day: string } | null {
  const zone = resolveMaintenanceTimeZone(timezone);
  return zone ? { zone, day: dateInMaintenanceTimeZone(zone) } : null;
}

function routineId(value: unknown): number | null {
  const id = Number(value);
  return Number.isInteger(id) && id > 0 && id <= 2_147_483_647 ? id : null;
}

router.get("/kiosk/routines", requireKioskPairing, async (req, res) => {
  try {
    const scope = getKioskScope(res);
    const where = screenZone(req.query.timezone);
    if (!where) {
      res.status(400).json({ error: "Invalid timezone" });
      return;
    }
    res.setHeader("Cache-Control", "no-store");
    res.json({ today: where.day, routines: await kioskRoutines(db, scope.householdId, where.day, await snowOrColdToday(scope.householdId, where.day)) });
  } catch (err) {
    req.log.warn({ err: { name: (err as Error)?.name } }, "Kiosk routines failed");
    res.status(500).json({ error: "Internal server error" });
  }
});

router.post("/kiosk/routines/:id/steps/:stepId", requireKioskPairing, async (req, res) => {
  try {
    const scope = getKioskScope(res);
    const id = routineId(req.params.id);
    const stepId = routineId(req.params.stepId);
    if (id === null || stepId === null) {
      res.status(400).json({ error: "Invalid id" });
      return;
    }
    const where = screenZone(req.body?.timezone);
    if (!where) {
      res.status(400).json({ error: "Invalid timezone" });
      return;
    }
    if (typeof req.body?.done !== "boolean") {
      res.status(400).json({ error: "Say done or not" });
      return;
    }
    if (!allowStepMark(scope.householdId)) {
      res.status(429).json({ error: "That's a lot of taps. Try again in a bit." });
      return;
    }
    const startsAt = await routineSetStart(db, scope.householdId, id);
    if (!startsAt) {
      res.status(404).json({ error: "That step is gone." });
      return;
    }
    const [at, snowOrCold] = await Promise.all([
      routineMoment({ householdId: scope.householdId, timeZone: where.zone, today: where.day, claim: req.body?.schoolDay, morning: isMorningRoutine(startsAt) }),
      snowOrColdToday(scope.householdId, where.day),
    ]);
    const result = await markRoutineStep(db, { householdId: scope.householdId, routineId: id, stepId, day: where.day, done: req.body.done, snowOrCold, at });
    if (result.kind === "missing") {
      res.status(404).json({ error: "That step is gone." });
      return;
    }
    if (result.kind === "notToday") {
      res.status(409).json({ error: "That routine isn't on today." });
      return;
    }
    if (result.kind === "closed") {
      res.status(409).json({ error: "That routine isn't open right now." });
      return;
    }
    if (result.kind === "finished") {
      res.status(409).json({ error: "Already finished today." });
      return;
    }
    res.json({ ok: true, finished: result.finished, justFinished: result.justFinished, pointsEarned: result.pointsEarned });
  } catch (err) {
    req.log.error({ err: { name: (err as Error)?.name } }, "Failed to tick a routine step");
    res.status(500).json({ error: "Internal server error" });
  }
});

// Start (Kids → Routines, a day off): opens a morning routine now for every kid in it,
// for as long as its set window, never past noon. While that's open, tapping again
// answers with the same time; once it has closed, Start opens it again (the
// latest time is kept). Body: { timezone, schoolDay }.
router.post("/kiosk/routines/:id/start", requireKioskPairing, async (req, res) => {
  try {
    const scope = getKioskScope(res);
    const id = routineId(req.params.id);
    if (id === null) {
      res.status(400).json({ error: "Invalid id" });
      return;
    }
    const where = screenZone(req.body?.timezone);
    if (!where) {
      res.status(400).json({ error: "Invalid timezone" });
      return;
    }
    if (!allowRoutineStart(scope.householdId)) {
      res.status(429).json({ error: "That's a lot of taps. Try again in a bit." });
      return;
    }
    const at = await routineMoment({ householdId: scope.householdId, timeZone: where.zone, today: where.day, claim: req.body?.schoolDay, morning: true });
    const result = await startRoutine(db, { householdId: scope.householdId, routineId: id, day: where.day, at });
    switch (result.kind) {
      case "ok":
        req.log.info({ started: result.started }, "Wall screen started a routine");
        res.json({ ok: true, startedAt: result.startedAt });
        return;
      case "open":
        res.json({ ok: true, startedAt: null });
        return;
      case "missing":
        res.status(404).json({ error: "That routine is gone." });
        return;
      case "notToday":
        res.status(409).json({ error: "That routine isn't on today." });
        return;
      case "notMorning":
      case "schoolDay":
        res.status(409).json({ error: "That routine opens by itself." });
        return;
      case "tooEarly":
        res.status(409).json({ error: "It's too early to start it." });
        return;
      case "tooLate":
        res.status(409).json({ error: "It's too late to start it today." });
        return;
      case "needsMigration":
        res.status(503).json({ error: "Starting a routine isn't switched on yet." });
        return;
    }
  } catch (err) {
    req.log.error({ err: { name: (err as Error)?.name } }, "Failed to start a routine");
    res.status(500).json({ error: "Internal server error" });
  }
});

export default router;
