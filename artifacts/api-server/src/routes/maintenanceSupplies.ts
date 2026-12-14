// Maintenance → Supplies (lib/maintenanceSupplies.ts). Signed-in app only:
// nothing here is under /api/kiosk, and voice has no tool for it.
import { Router, type Response } from "express";
import { getApprovedHouseholdScope } from "../middlewares/requireApprovedHousehold";
import { recordForAccount } from "../lib/householdActivity";
import {
  SupplyError,
  SuppliesNeedMigration,
  addSupplyToShoppingList,
  cleanSupplyInput,
  createSupply,
  deleteSupply,
  dismissSuggestion,
  findVisibleSupply,
  loadSupplies,
  setTaskSupply,
  supplyJson,
  updateSupply,
} from "../lib/maintenanceSupplies";
import { db } from "@workspace/db";

const router = Router();

function fail(res: Response, req: { log: { error: (o: object, m: string) => void } }, err: unknown, what: string) {
  if (err instanceof SupplyError) {
    res.status(err.status).json({ error: err.message });
    return;
  }
  if (err instanceof SuppliesNeedMigration) {
    res.status(503).json({ error: "Supplies aren't switched on yet. Try again after the next update.", notReady: true });
    return;
  }
  // Name only: a database error's message can hold the values it tried to save.
  req.log.error({ err: (err as Error)?.name }, `Failed to ${what}`);
  res.status(500).json({ error: "Something went wrong. Try again." });
}

const idParam = (value: string) => {
  const id = Number(value);
  return Number.isInteger(id) && id > 0 ? id : null;
};

router.get("/maintenance-supplies", async (req, res) => {
  try {
    const scope = getApprovedHouseholdScope(res);
    res.json(await loadSupplies(scope));
  } catch (err) {
    if (err instanceof SuppliesNeedMigration) {
      res.json({ supplies: [], links: [], dismissedTaskIds: [], suggestions: [], canEdit: false, notReady: true });
      return;
    }
    fail(res, req, err, "load maintenance supplies");
  }
});

router.post("/maintenance-supplies", async (req, res) => {
  try {
    const scope = getApprovedHouseholdScope(res);
    const input = cleanSupplyInput(req.body, false);
    if (!input.ok) {
      res.status(400).json({ error: input.error });
      return;
    }
    const saved = await createSupply(scope, input.value);
    // Link it to a task in the same tap ("track supplies for this").
    const taskId = req.body?.taskId === undefined || req.body?.taskId === null ? null : idParam(String(req.body.taskId));
    let link = null;
    if (taskId !== null) {
      const uses = req.body?.uses === undefined ? 1 : Number(req.body.uses);
      link = await setTaskSupply(scope, taskId, saved.id, uses);
    }
    res.status(201).json({ supply: supplyJson(saved), link });
  } catch (err) {
    fail(res, req, err, "add a maintenance supply");
  }
});

router.patch("/maintenance-supplies/:id", async (req, res) => {
  try {
    const scope = getApprovedHouseholdScope(res);
    const id = idParam(req.params.id);
    if (id === null) {
      res.status(400).json({ error: "Invalid supply" });
      return;
    }
    const input = cleanSupplyInput(req.body, true);
    if (!input.ok) {
      res.status(400).json({ error: input.error });
      return;
    }
    const saved = await updateSupply(scope, id, input.value);
    res.json({ supply: supplyJson(saved) });
  } catch (err) {
    fail(res, req, err, "update a maintenance supply");
  }
});

router.delete("/maintenance-supplies/:id", async (req, res) => {
  try {
    const scope = getApprovedHouseholdScope(res);
    const id = idParam(req.params.id);
    if (id === null) {
      res.status(400).json({ error: "Invalid supply" });
      return;
    }
    await deleteSupply(scope, id);
    res.status(204).end();
  } catch (err) {
    fail(res, req, err, "delete a maintenance supply");
  }
});

/** "Add to shopping list" on a low supply. Never orders anything. */
router.post("/maintenance-supplies/:id/shopping-list", async (req, res) => {
  try {
    const scope = getApprovedHouseholdScope(res);
    const id = idParam(req.params.id);
    if (id === null) {
      res.status(400).json({ error: "Invalid supply" });
      return;
    }
    if (scope.role !== "family") throw new SupplyError("Only family accounts can change supplies.", 403);
    const supply = await findVisibleSupply(scope, id);
    if (!supply) throw new SupplyError("That supply isn't here any more.", 404);
    const propertyId = supply.propertyId ?? scope.propertyIds[0];
    const added = await db.transaction(tx => addSupplyToShoppingList(scope, supply, propertyId, tx));
    if (!added) throw new SupplyError("There's no shopping list to add it to.", 409);
    if (added.added) {
      await recordForAccount(scope, { kind: "grocery.added", target: added.itemName, detail: added.listName, groupKey: `list:${added.listId}` });
    }
    res.json({ shoppingList: added });
  } catch (err) {
    fail(res, req, err, "add a supply to the shopping list");
  }
});

/** Which supply a task uses: { supplyId, uses }, or { supplyId: null } to stop tracking. */
router.put("/maintenance-tasks/:id/supply", async (req, res) => {
  try {
    const scope = getApprovedHouseholdScope(res);
    const taskId = idParam(req.params.id);
    if (taskId === null) {
      res.status(400).json({ error: "Invalid task" });
      return;
    }
    const rawSupply = req.body?.supplyId;
    const supplyId = rawSupply === null || rawSupply === undefined || rawSupply === "" ? null : idParam(String(rawSupply));
    if (supplyId === null && rawSupply !== null && rawSupply !== undefined && rawSupply !== "") {
      res.status(400).json({ error: "Invalid supply" });
      return;
    }
    const uses = req.body?.uses === undefined ? 1 : Number(req.body.uses);
    res.json({ link: await setTaskSupply(scope, taskId, supplyId, uses) });
  } catch (err) {
    fail(res, req, err, "link a supply to a task");
  }
});

/** "No thanks" on the "track supplies for this" suggestion. */
router.post("/maintenance-tasks/:id/supply-suggestion/dismiss", async (req, res) => {
  try {
    const scope = getApprovedHouseholdScope(res);
    const taskId = idParam(req.params.id);
    if (taskId === null) {
      res.status(400).json({ error: "Invalid task" });
      return;
    }
    await dismissSuggestion(scope, taskId);
    res.status(204).end();
  } catch (err) {
    fail(res, req, err, "dismiss a supply suggestion");
  }
});

export default router;
