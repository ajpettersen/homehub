import { Router, type Response } from "express";
import { db } from "@workspace/db";
import { getApprovedHouseholdScope, requireApprovedLinkedAdult } from "../middlewares/requireApprovedHousehold";
import {
  ONLY_END_GAMES, ROUTINES_MAX, ROUTINE_KIDS_MAX, copyRoutine, deleteRoutine, listRoutines, parseRoutineInput, saveRoutine, type SaveResult,
} from "../lib/kidRoutines";
import { deleteScore, listBests } from "../lib/kidExerciseScores";
import { householdZones } from "../lib/householdClock";
import { dateInMaintenanceTimeZone, resolveMaintenanceTimeZone } from "../lib/maintenanceDates";

/** The household's day: its own clock (Settings), else the browser's zone, else UTC. */
async function householdToday(householdId: number, fromBrowser: unknown): Promise<string> {
  const zone = (await householdZones([householdId])).get(householdId) ?? "UTC";
  return dateInMaintenanceTimeZone(zone !== "UTC" ? zone : resolveMaintenanceTimeZone(fromBrowser) ?? "UTC");
}

// Kids' routines in the app (Kids → Routines). The family can see them; only a
// linked parent (or the owner's assistant key, acting as him) can add, change,
// copy or delete one. A routine shows on the kitchen's wall screen, or on the
// gym screen as a kid's workout done in sets (`showsOn`, migration 0151). The
// screens have their own read-and-tick routes (routes/kioskRoutines.ts,
// routes/kioskGymKids.ts).
const router = Router();

const GYM_NOT_READY = "Gym workouts aren't switched on yet. Try again after HomeHub's next update.";

function sendSave(res: Response, result: SaveResult, created: boolean) {
  // A new routine for several kids: the first kid's, plus the others' as `copies`.
  if (result.kind === "ok") res.status(created ? 201 : 200).json(result.copies.length ? { ...result.routine, copies: result.copies } : result.routine);
  else if (result.kind === "noKid") res.status(400).json({ error: "Pick one of this household's kids." });
  else if (result.kind === "tooMany") res.status(400).json({ error: `You can have up to ${ROUTINES_MAX} routines.` });
  else if (result.kind === "needsMigration") res.status(503).json({ error: GYM_NOT_READY });
  else if (result.kind === "onlyEndGames") res.status(400).json({ error: ONLY_END_GAMES });
  else res.status(404).json({ error: "That routine is gone." });
}

function routineIdParam(value: unknown): number | null {
  const id = Number(value);
  return Number.isInteger(id) && id > 0 && id <= 2_147_483_647 ? id : null;
}

router.get("/routines", async (req, res) => {
  try {
    const scope = getApprovedHouseholdScope(res);
    if (scope.role !== "family") {
      res.json([]);
      return;
    }
    res.json(await listRoutines(db, scope.householdId));
  } catch (err) {
    req.log.error({ err: { name: (err as Error)?.name, code: (err as { code?: unknown })?.code } }, "Failed to list routines");
    res.status(500).json({ error: "Internal server error" });
  }
});

router.post("/routines", async (req, res) => {
  try {
    const scope = requireApprovedLinkedAdult(res);
    if (!scope) return;
    // A "Just today" gym workout is checked against the household's own day.
    const today = req.body?.date ? await householdToday(scope.householdId, req.body?.timezone) : undefined;
    const parsed = parseRoutineInput(req.body, { today });
    if (!parsed.ok) {
      res.status(400).json({ error: parsed.error });
      return;
    }
    sendSave(res, await saveRoutine(db, { householdId: scope.householdId, input: parsed.value, by: scope.clerkId }), true);
  } catch (err) {
    req.log.error({ err: { name: (err as Error)?.name, code: (err as { code?: unknown })?.code } }, "Failed to create routine");
    res.status(500).json({ error: "Internal server error" });
  }
});

router.put("/routines/:id", async (req, res) => {
  try {
    const scope = requireApprovedLinkedAdult(res);
    if (!scope) return;
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: "Invalid id" });
      return;
    }
    const parsed = parseRoutineInput(req.body);
    if (!parsed.ok) {
      res.status(400).json({ error: parsed.error });
      return;
    }
    if (parsed.value.memberIds.length > 1) {
      res.status(400).json({ error: "Change one kid's routine at a time. Use Copy to for the others." });
      return;
    }
    sendSave(res, await saveRoutine(db, { householdId: scope.householdId, id, input: parsed.value, by: scope.clerkId }), false);
  } catch (err) {
    req.log.error({ err: { name: (err as Error)?.name, code: (err as { code?: unknown })?.code } }, "Failed to update routine");
    res.status(500).json({ error: "Internal server error" });
  }
});

// "Copy to…": the same routine for other kids, one routine each (each then its own). Skips the
// routine's own kid and a kid who already has one with the same name in the same place.
// Body: { memberIds: [..] }. Answers what was made and who was skipped.
router.post("/routines/:id/copy", async (req, res) => {
  try {
    const scope = requireApprovedLinkedAdult(res);
    if (!scope) return;
    const id = routineIdParam(req.params.id);
    if (id === null) {
      res.status(400).json({ error: "Invalid id" });
      return;
    }
    const raw = req.body?.memberIds;
    const memberIds = Array.isArray(raw) ? [...new Set(raw.map(Number))] : [];
    if (!memberIds.length || memberIds.length > ROUTINE_KIDS_MAX || !memberIds.every(member => routineIdParam(member) !== null)) {
      res.status(400).json({ error: `Pick 1 to ${ROUTINE_KIDS_MAX} kids.` });
      return;
    }
    const result = await copyRoutine(db, { householdId: scope.householdId, id, memberIds, by: scope.clerkId });
    if (result.kind === "ok") res.status(result.made.length ? 201 : 200).json({ made: result.made, skipped: result.skipped });
    else if (result.kind === "noKid") res.status(400).json({ error: "Pick this household's kids." });
    else if (result.kind === "tooMany") res.status(400).json({ error: `You can have up to ${ROUTINES_MAX} routines.` });
    else res.status(404).json({ error: "That routine is gone." });
  } catch (err) {
    req.log.error({ err: { name: (err as Error)?.name, code: (err as { code?: unknown })?.code } }, "Failed to copy a routine");
    res.status(500).json({ error: "Internal server error" });
  }
});

router.delete("/routines/:id", async (req, res) => {
  try {
    const scope = requireApprovedLinkedAdult(res);
    if (!scope) return;
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: "Invalid id" });
      return;
    }
    if (!(await deleteRoutine(db, scope.householdId, id))) {
      res.status(404).json({ error: "That routine is gone." });
      return;
    }
    res.status(204).end();
  } catch (err) {
    req.log.error({ err: { name: (err as Error)?.name, code: (err as { code?: unknown })?.code } }, "Failed to delete routine");
    res.status(500).json({ error: "Internal server error" });
  }
});

// Personal bests at the gym (migration 0155): each kid's bests with their latest scores, and deleting a wrong one
// (the best is then worked out again from what's left). Parents only (linked adults; the owner's assistant key acts
// as him). Before 0155 the list is empty. Never logs a score, a name or an exercise.
router.get("/routines/bests", async (req, res) => {
  try {
    const scope = requireApprovedLinkedAdult(res);
    if (!scope) return;
    res.setHeader("Cache-Control", "no-store");
    res.json({ kids: await listBests(db, scope.householdId) });
  } catch (err) {
    req.log.error({ err: { name: (err as Error)?.name, code: (err as { code?: unknown })?.code } }, "Failed to list personal bests");
    res.status(500).json({ error: "Internal server error" });
  }
});

router.delete("/routines/bests/scores/:id", async (req, res) => {
  try {
    const scope = requireApprovedLinkedAdult(res);
    if (!scope) return;
    const id = routineIdParam(req.params.id);
    if (id === null) {
      res.status(400).json({ error: "Invalid score" });
      return;
    }
    const result = await deleteScore(db, scope.householdId, id);
    if (result.kind === "missing") {
      res.status(404).json({ error: "That score is gone." });
      return;
    }
    res.json({ ok: true, best: result.best });
  } catch (err) {
    req.log.error({ err: { name: (err as Error)?.name, code: (err as { code?: unknown })?.code } }, "Failed to delete a score");
    res.status(500).json({ error: "Internal server error" });
  }
});

export default router;
