import { Router, type Response } from "express";
import { db, familyMembersTable, householdStoresTable } from "@workspace/db";
import { and, eq } from "drizzle-orm";
import { requireApprovedLinkedAdult } from "../middlewares/requireApprovedHousehold";
import { currentSessionHash } from "../lib/userSessions";
import { rememberStore } from "../lib/groceryStoreMemory";
import {
  KitchenSetupNeedsMigration,
  completeSetup,
  readSetupStatus,
  recordPrompt,
  saveHouseholdAnswers,
  savePersonalAnswers,
  sessionStartedAt,
  stopPrompts,
  usualItems,
} from "../lib/kitchenSetup";

// Meal & shopping setup questions. Parents only: an approved adult account
// linked to a parent record (not cleaners, not a kid's login).
const router = Router();

async function requireParent(res: Response) {
  const scope = requireApprovedLinkedAdult(res);
  if (!scope) return null;
  const [member] = await db.select({ role: familyMembersTable.role }).from(familyMembersTable).where(and(
    eq(familyMembersTable.id, scope.linkedFamilyMemberId!),
    eq(familyMembersTable.householdId, scope.householdId),
  )).limit(1);
  if (member?.role !== "parent") {
    res.status(403).json({ error: "Only parents set this up" });
    return null;
  }
  return scope;
}

function fail(res: Response, err: unknown, log: (err: unknown) => void) {
  if (err instanceof KitchenSetupNeedsMigration) {
    res.status(503).json({ error: "Setup isn't switched on yet. Try again after the next update." });
    return;
  }
  log(err);
  res.status(500).json({ error: "Internal server error" });
}

router.get("/kitchen-setup", async (req, res) => {
  try {
    const scope = await requireParent(res);
    if (!scope) return;
    const status = await readSetupStatus({
      clerkId: scope.clerkId,
      householdId: scope.householdId,
      sessionStarted: await sessionStartedAt(currentSessionHash(req)),
    });
    res.setHeader("Cache-Control", "no-store");
    res.json(status);
  } catch (err) {
    fail(res, err, e => req.log.error({ err: e }, "Failed to read kitchen setup"));
  }
});

// The card was shown (or "Not now" was pressed): one of the three prompts.
router.post("/kitchen-setup/prompted", async (req, res) => {
  try {
    const scope = await requireParent(res);
    if (!scope) return;
    res.json(await recordPrompt(scope.clerkId, await sessionStartedAt(currentSessionHash(req))));
  } catch (err) {
    fail(res, err, e => req.log.error({ err: e }, "Failed to count a kitchen setup prompt"));
  }
});

router.post("/kitchen-setup/never", async (req, res) => {
  try {
    const scope = await requireParent(res);
    if (!scope) return;
    await stopPrompts(scope.clerkId);
    res.json({ ok: true });
  } catch (err) {
    fail(res, err, e => req.log.error({ err: e }, "Failed to stop kitchen setup prompts"));
  }
});

router.put("/kitchen-setup/household", async (req, res) => {
  try {
    const scope = await requireParent(res);
    if (!scope) return;
    const answers = await saveHouseholdAnswers({
      householdId: scope.householdId,
      clerkId: scope.clerkId,
      answers: req.body?.answers,
      finish: req.body?.finish === true,
    });
    res.json({ answers });
  } catch (err) {
    fail(res, err, e => req.log.error({ err: e }, "Failed to save household meal answers"));
  }
});

router.put("/kitchen-setup/me", async (req, res) => {
  try {
    const scope = await requireParent(res);
    if (!scope) return;
    const answers = await savePersonalAnswers({ householdId: scope.householdId, clerkId: scope.clerkId, answers: req.body?.answers });
    res.json({ answers });
  } catch (err) {
    fail(res, err, e => req.log.error({ err: e }, "Failed to save personal meal answers"));
  }
});

router.post("/kitchen-setup/complete", async (req, res) => {
  try {
    const scope = await requireParent(res);
    if (!scope) return;
    await completeSetup(scope.clerkId, req.body?.reviewedHousehold === true);
    res.json({ ok: true });
  } catch (err) {
    fail(res, err, e => req.log.error({ err: e }, "Failed to finish kitchen setup"));
  }
});

// "What do you buy where": the household's usual items, with remembered stores.
router.get("/kitchen-setup/items", async (req, res) => {
  try {
    const scope = await requireParent(res);
    if (!scope) return;
    res.json(await usualItems(scope.householdId, scope.propertyIds));
  } catch (err) {
    fail(res, err, e => req.log.error({ err: e }, "Failed to list usual grocery items"));
  }
});

router.post("/kitchen-setup/item-stores", async (req, res) => {
  try {
    const scope = await requireParent(res);
    if (!scope) return;
    const items = Array.isArray(req.body?.items) ? req.body.items.slice(0, 100) : null;
    if (!items) {
      res.status(400).json({ error: "items must be a list" });
      return;
    }
    const stores = await db.select({ id: householdStoresTable.id }).from(householdStoresTable)
      .where(eq(householdStoresTable.householdId, scope.householdId));
    const storeIds = new Set(stores.map(store => store.id));
    let saved = 0;
    for (const raw of items) {
      const name = typeof raw?.name === "string" ? raw.name.trim() : "";
      const storeId = Number(raw?.storeId);
      if (!name || name.length > 120 || !storeIds.has(storeId)) continue;
      await rememberStore(scope.householdId, name, storeId, raw?.category);
      saved += 1;
    }
    res.json({ saved });
  } catch (err) {
    fail(res, err, e => req.log.error({ err: e }, "Failed to remember item stores"));
  }
});

export default router;
