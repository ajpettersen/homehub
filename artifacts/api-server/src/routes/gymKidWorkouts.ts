import { Router, type Response } from "express";
import { db } from "@workspace/db";
import { getApprovedHouseholdScope, requireApprovedLinkedAdult } from "../middlewares/requireApprovedHousehold";
import { cleanExternalId, EXTERNAL_ID_RULE } from "../lib/agentSync";
import { ROUTINE_KIDS_MAX, ROUTINES_MAX } from "../lib/kidRoutines";
import {
  createGymWorkout, deleteGymWorkout, deleteGymWorkoutsByExternalId, getGymWorkout, GymApiNeedsMigration, listGymWorkouts,
  parseGymWorkout, putGymWorkoutByExternalId, replaceGymWorkout, type WriteResult,
} from "../lib/gymKidWorkoutsApi";
import { gymKidProgress } from "../lib/gymKidProgress";
import { parseProgressRange } from "../lib/gymProgressRange";
import { dateInMaintenanceTimeZone } from "../lib/maintenanceDates";
import { workoutTimezone } from "../lib/workoutReminders";

// Kids' gym workouts (Kids → Routines, "Shows on: Gym screen") for the owner's
// assistant and parents (lib/gymKidWorkoutsApi.ts). The family can read them;
// only a linked parent, or the owner's API key acting as him, can write. Gym
// workouts only: the kitchen's routines stay with /routines. Logs carry an
// error's name and code only, never names, titles or exercises.
const router = Router();

const NOT_READY = "Kids' gym workouts from the API aren't switched on yet (migration 0154). Try again after HomeHub's next update.";

function failed(req: { log: { error: (obj: unknown, msg: string) => void } }, res: Response, err: unknown, what: string) {
  if (err instanceof GymApiNeedsMigration) {
    res.status(503).json({ error: NOT_READY });
    return;
  }
  req.log.error({ err: { name: (err as Error)?.name, code: (err as { code?: unknown })?.code } }, what);
  res.status(500).json({ error: "Internal server error" });
}

function idParam(value: unknown): number | null {
  const id = Number(value);
  return Number.isInteger(id) && id > 0 && id <= 2_147_483_647 ? id : null;
}

function sendWrite(res: Response, result: WriteResult, single: boolean) {
  if (result.kind === "ok") {
    const status = result.created ? 201 : 200;
    res.status(status).json(single ? result.workouts[0] : { changed: result.changed, workouts: result.workouts });
  } else if (result.kind === "noKid") res.status(400).json({ error: "memberIds must be this household's kids (role \"child\" in GET /api/family-members)" });
  else if (result.kind === "tooMany") res.status(400).json({ error: `The household can have up to ${ROUTINES_MAX} routines (one-day workouts that are over don't count).` });
  else if (result.kind === "taken") res.status(409).json({ error: "That externalId is already used here. PUT /api/gym-kid-workouts/by-external-id/{externalId} changes it." });
  else if (result.kind === "needsScores") res.status(503).json({ error: "Keep score isn't switched on yet (migration 0155). Leave keepScore out, or try again after HomeHub's next update." });
  else if (result.kind === "needsEndGames") res.status(503).json({ error: "Once at the end isn't switched on yet (migration 0162). Leave onceAtEnd out, or try again after HomeHub's next update." });
  else if (result.kind === "onlyEndGames") res.status(400).json({ error: "At least one exercise has to stay in the sets. One left out of onceAtEnd keeps the setting it had: send onceAtEnd false for it." });
  else if (result.kind === "oneKid") res.status(400).json({ error: "This is one kid's workout: send one memberId. PUT …/by-external-id/{externalId} changes a workout for several." });
  else res.status(404).json({ error: "That workout is gone." });
}

router.get("/gym-kid-workouts", async (req, res) => {
  try {
    const scope = getApprovedHouseholdScope(res);
    if (scope.role !== "family") {
      res.json([]);
      return;
    }
    const externalId = req.query.externalId === undefined ? undefined : cleanExternalId(req.query.externalId);
    if (externalId === false || externalId === null) {
      res.status(400).json({ error: EXTERNAL_ID_RULE });
      return;
    }
    res.json(await listGymWorkouts(db, scope.householdId, { externalId, includePast: req.query.includePast === "1" || req.query.includePast === "true" }));
  } catch (err) {
    failed(req, res, err, "Failed to list kids' gym workouts");
  }
});

router.post("/gym-kid-workouts", async (req, res) => {
  try {
    const scope = requireApprovedLinkedAdult(res);
    if (!scope) return;
    const parsed = parseGymWorkout(req.body);
    if (!parsed.ok) {
      res.status(400).json({ error: parsed.error });
      return;
    }
    const result = await createGymWorkout(db, { householdId: scope.householdId, input: parsed.value, by: scope.clerkId });
    if (result.kind === "ok") res.status(201).json({ changed: true, workouts: result.workouts });
    else sendWrite(res, result, false);
  } catch (err) {
    failed(req, res, err, "Failed to add a kids' gym workout");
  }
});

router.get("/gym-kid-workouts/by-external-id/:externalId", async (req, res) => {
  try {
    const scope = getApprovedHouseholdScope(res);
    const externalId = cleanExternalId(req.params.externalId);
    if (typeof externalId !== "string") {
      res.status(400).json({ error: EXTERNAL_ID_RULE });
      return;
    }
    const workouts = scope.role === "family" ? await listGymWorkouts(db, scope.householdId, { externalId, includePast: true }) : [];
    if (!workouts.length) {
      res.status(404).json({ error: "No workout has that externalId." });
      return;
    }
    res.json({ externalId, workouts });
  } catch (err) {
    failed(req, res, err, "Failed to find a kids' gym workout");
  }
});

router.put("/gym-kid-workouts/by-external-id/:externalId", async (req, res) => {
  try {
    const scope = requireApprovedLinkedAdult(res);
    if (!scope) return;
    const externalId = cleanExternalId(req.params.externalId);
    if (typeof externalId !== "string") {
      res.status(400).json({ error: EXTERNAL_ID_RULE });
      return;
    }
    const parsed = parseGymWorkout(req.body);
    if (!parsed.ok) {
      res.status(400).json({ error: parsed.error });
      return;
    }
    const result = await putGymWorkoutByExternalId(db, { householdId: scope.householdId, externalId, input: parsed.value, by: scope.clerkId });
    if (result.kind === "ok") res.status(result.created ? 201 : 200).json({ externalId, changed: result.changed, workouts: result.workouts });
    else sendWrite(res, result, false);
  } catch (err) {
    failed(req, res, err, "Failed to save a kids' gym workout by external id");
  }
});

router.delete("/gym-kid-workouts/by-external-id/:externalId", async (req, res) => {
  try {
    const scope = requireApprovedLinkedAdult(res);
    if (!scope) return;
    const externalId = cleanExternalId(req.params.externalId);
    if (typeof externalId !== "string") {
      res.status(400).json({ error: EXTERNAL_ID_RULE });
      return;
    }
    const deleted = await deleteGymWorkoutsByExternalId(db, scope.householdId, externalId);
    if (!deleted) {
      res.status(404).json({ error: "No workout has that externalId." });
      return;
    }
    res.status(204).end();
  } catch (err) {
    failed(req, res, err, "Failed to delete a kids' gym workout by external id");
  }
});

// Which workouts the kids started or finished, their stars, scores and bests, by date (parents and the owner's key).
router.get("/gym-kid-workouts/progress", async (req, res) => {
  try {
    const scope = requireApprovedLinkedAdult(res);
    if (!scope) return;
    const range = parseProgressRange(req.query, dateInMaintenanceTimeZone(await workoutTimezone(scope.householdId)));
    if (!range.ok) {
      res.status(400).json({ error: range.error });
      return;
    }
    const progress = await gymKidProgress(db, scope.householdId, range.value);
    if (!progress) {
      res.status(503).json({ error: "Kids' progress isn't switched on yet (migration 0162). Try again after HomeHub's next update." });
      return;
    }
    res.setHeader("Cache-Control", "no-store");
    res.json(progress);
  } catch (err) {
    failed(req, res, err, "Failed to read the kids' gym progress");
  }
});

router.get("/gym-kid-workouts/:id", async (req, res) => {
  try {
    const scope = getApprovedHouseholdScope(res);
    const id = idParam(req.params.id);
    if (id === null) {
      res.status(400).json({ error: "Invalid id" });
      return;
    }
    const workout = scope.role === "family" ? await getGymWorkout(db, scope.householdId, id) : null;
    if (!workout) {
      res.status(404).json({ error: "That workout is gone." });
      return;
    }
    res.json(workout);
  } catch (err) {
    failed(req, res, err, "Failed to read a kids' gym workout");
  }
});

router.put("/gym-kid-workouts/:id", async (req, res) => {
  try {
    const scope = requireApprovedLinkedAdult(res);
    if (!scope) return;
    const id = idParam(req.params.id);
    if (id === null) {
      res.status(400).json({ error: "Invalid id" });
      return;
    }
    const parsed = parseGymWorkout(req.body);
    if (!parsed.ok) {
      res.status(400).json({ error: parsed.error });
      return;
    }
    if (parsed.value.memberIds.length > ROUTINE_KIDS_MAX) {
      res.status(400).json({ error: `memberIds: up to ${ROUTINE_KIDS_MAX} kids` });
      return;
    }
    sendWrite(res, await replaceGymWorkout(db, { householdId: scope.householdId, id, input: parsed.value }), true);
  } catch (err) {
    failed(req, res, err, "Failed to replace a kids' gym workout");
  }
});

router.delete("/gym-kid-workouts/:id", async (req, res) => {
  try {
    const scope = requireApprovedLinkedAdult(res);
    if (!scope) return;
    const id = idParam(req.params.id);
    if (id === null) {
      res.status(400).json({ error: "Invalid id" });
      return;
    }
    if (!(await deleteGymWorkout(db, scope.householdId, id))) {
      res.status(404).json({ error: "That workout is gone." });
      return;
    }
    res.status(204).end();
  } catch (err) {
    failed(req, res, err, "Failed to delete a kids' gym workout");
  }
});

export default router;
