import { Router, type Request, type Response } from "express";
import { db, familyMembersTable } from "@workspace/db";
import { and, eq } from "drizzle-orm";
import { requireApprovedLinkedAdult } from "../middlewares/requireApprovedHousehold";
import { localToday, resolveMaintenanceTimeZone } from "../lib/maintenanceDates";
import {
  HomeSetupInputError,
  HomeSetupNeedsMigration,
  addHomeSetup,
  addOtherPlace,
  previewHomeSetup,
  readHomeSetup,
  saveAnswers,
} from "../lib/homeSetup";

// Quick setup for home maintenance and kids' chores (/home-setup). Parents
// only: an approved adult account linked to a parent record, the same rule
// as setting a chore's points. Never under /api/kiosk.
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

/** The household's "today", from the browser's time zone (a bad one is refused). */
function today(req: Request, res: Response): string | null {
  const zone = req.method === "GET" ? req.query.timezone : req.body?.timezone;
  if (!resolveMaintenanceTimeZone(zone)) {
    res.status(400).json({ error: "Invalid timezone" });
    return null;
  }
  return localToday(zone);
}

function fail(req: Request, res: Response, err: unknown, what: string) {
  if (err instanceof HomeSetupInputError) {
    res.status(400).json({ error: err.message });
    return;
  }
  if (err instanceof HomeSetupNeedsMigration) {
    res.status(503).json({ error: "Quick setup isn't switched on yet. Try again after the next update." });
    return;
  }
  // Name and code only: a database error's message holds the values it tried to save.
  req.log.error({ err: { name: (err as Error)?.name, code: (err as { code?: unknown })?.code } }, what);
  res.status(500).json({ error: "Internal server error" });
}

router.get("/home-setup", async (req, res) => {
  try {
    const scope = await requireParent(res);
    if (!scope) return;
    const day = today(req, res);
    if (!day) return;
    res.setHeader("Cache-Control", "no-store");
    res.json(await readHomeSetup(scope, day));
  } catch (err) {
    fail(req, res, err, "Failed to read quick setup");
  }
});

router.put("/home-setup/answers", async (req, res) => {
  try {
    const scope = await requireParent(res);
    if (!scope) return;
    const day = today(req, res);
    if (!day) return;
    res.json({ answers: await saveAnswers(scope, scope.clerkId, req.body ?? {}, day) });
  } catch (err) {
    fail(req, res, err, "Failed to save quick setup answers");
  }
});

// The proposed list for some answers. Reads only; saves nothing.
router.post("/home-setup/preview", async (req, res) => {
  try {
    const scope = await requireParent(res);
    if (!scope) return;
    const day = today(req, res);
    if (!day) return;
    res.setHeader("Cache-Control", "no-store");
    res.json(await previewHomeSetup(scope, req.body ?? {}, day));
  } catch (err) {
    fail(req, res, err, "Failed to build the quick setup list");
  }
});

// "Another place to look after": reuses the household's cabin or makes one.
router.post("/home-setup/place", async (req, res) => {
  try {
    const scope = await requireParent(res);
    if (!scope) return;
    const place = await addOtherPlace(scope, req.body ?? {});
    if (place.created) req.log.info({ propertyId: place.id }, "Quick setup added a place");
    res.status(place.created ? 201 : 200).json(place);
  } catch (err) {
    fail(req, res, err, "Failed to add a place");
  }
});

router.post("/home-setup/add", async (req, res) => {
  try {
    const scope = await requireParent(res);
    if (!scope) return;
    const day = today(req, res);
    if (!day) return;
    const result = await addHomeSetup(scope, scope.clerkId, req.body ?? {}, day);
    req.log.info({ added: result.added, skipped: result.skipped.length, repeated: result.repeated }, "Quick setup added");
    res.json(result);
  } catch (err) {
    fail(req, res, err, "Failed to add the quick setup list");
  }
});

export default router;
