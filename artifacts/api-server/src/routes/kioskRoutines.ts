import { Router } from "express";
import { db } from "@workspace/db";
import { getKioskScope, requireKioskPairing } from "../lib/kioskAccess";
import { allowStepMark, kioskRoutines, markRoutineStep } from "../lib/kidRoutines";
import { dateInMaintenanceTimeZone, resolveMaintenanceTimeZone } from "../lib/maintenanceDates";
import { snowOrColdToday } from "../lib/routineWeather";

// The wall screen's routines: read today's, and tick a step done or not done.
// That's the whole power: routines are set up only in the signed-in app.
// Finishing one can credit the parent-set points once per routine per local
// day (lib/kidRoutines.ts); no money moves. The day is the screen's own,
// from `timezone` like /api/kiosk/summary. Logs only error names.

const router = Router();

function screenDay(timezone: unknown): string | null {
  const zone = resolveMaintenanceTimeZone(timezone);
  return zone ? dateInMaintenanceTimeZone(zone) : null;
}

router.get("/kiosk/routines", requireKioskPairing, async (req, res) => {
  try {
    const scope = getKioskScope(res);
    const today = screenDay(req.query.timezone);
    if (!today) {
      res.status(400).json({ error: "Invalid timezone" });
      return;
    }
    res.setHeader("Cache-Control", "no-store");
    res.json({ today, routines: await kioskRoutines(db, scope.householdId, today, await snowOrColdToday(scope.householdId, today)) });
  } catch (err) {
    req.log.warn({ err: { name: (err as Error)?.name } }, "Kiosk routines failed");
    res.status(500).json({ error: "Internal server error" });
  }
});

router.post("/kiosk/routines/:id/steps/:stepId", requireKioskPairing, async (req, res) => {
  try {
    const scope = getKioskScope(res);
    const routineId = Number(req.params.id);
    const stepId = Number(req.params.stepId);
    if (!Number.isInteger(routineId) || routineId <= 0 || !Number.isInteger(stepId) || stepId <= 0) {
      res.status(400).json({ error: "Invalid id" });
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
    if (!allowStepMark(scope.householdId)) {
      res.status(429).json({ error: "That's a lot of taps. Try again in a bit." });
      return;
    }
    const result = await markRoutineStep(db, { householdId: scope.householdId, routineId, stepId, day, done: req.body.done, snowOrCold: await snowOrColdToday(scope.householdId, day) });
    if (result.kind === "missing") {
      res.status(404).json({ error: "That step is gone." });
      return;
    }
    if (result.kind === "notToday") {
      res.status(409).json({ error: "That routine isn't on today." });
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

export default router;
