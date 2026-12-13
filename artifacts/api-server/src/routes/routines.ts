import { Router, type Response } from "express";
import { db } from "@workspace/db";
import { getApprovedHouseholdScope, requireApprovedLinkedAdult } from "../middlewares/requireApprovedHousehold";
import { ROUTINES_MAX, deleteRoutine, listRoutines, parseRoutineInput, saveRoutine, type SaveResult } from "../lib/kidRoutines";

// Kids' routines in the app (Settings → Kids' routines). The family can see
// them; only a linked parent can add, change or delete one. The wall screen
// has its own read-and-tick routes (routes/kioskRoutines.ts).
const router = Router();

function sendSave(res: Response, result: SaveResult, created: boolean) {
  if (result.kind === "ok") res.status(created ? 201 : 200).json(result.routine);
  else if (result.kind === "noKid") res.status(400).json({ error: "Pick one of this household's kids." });
  else if (result.kind === "tooMany") res.status(400).json({ error: `You can have up to ${ROUTINES_MAX} routines.` });
  else res.status(404).json({ error: "That routine is gone." });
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
    const parsed = parseRoutineInput(req.body);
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
    sendSave(res, await saveRoutine(db, { householdId: scope.householdId, id, input: parsed.value, by: scope.clerkId }), false);
  } catch (err) {
    req.log.error({ err: { name: (err as Error)?.name, code: (err as { code?: unknown })?.code } }, "Failed to update routine");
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

export default router;
