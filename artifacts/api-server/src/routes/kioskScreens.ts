import { Router, type Response } from "express";
import { and, eq, inArray } from "drizzle-orm";
import { db, familyMembersTable } from "@workspace/db";
import { getApprovedHouseholdScope } from "../middlewares/requireApprovedHousehold";
import {
  KIOSK_ROLES,
  KioskScreensNeedMigration,
  MAX_SCREEN_MEMBERS,
  SCREEN_NAME_MAX,
  deleteKioskScreen,
  listKioskScreens,
  updateKioskScreen,
} from "../lib/kioskScreens";
import { SCREEN_ID_PATTERN, type KioskRole } from "../lib/kioskAccess";

// Settings → Wall screen → Screens: a household admin names each paired
// screen, picks its role (home or workout) and, for a workout screen, whose
// workouts it shows; or removes it, which un-pairs it. Signed-in app only.

const router = Router();

function adminScope(res: Response) {
  const scope = getApprovedHouseholdScope(res);
  if (scope.role !== "family" || !scope.isAdmin) {
    res.status(403).json({ error: "Only a household admin can change the screens." });
    return null;
  }
  return scope;
}

function needsMigration(res: Response) {
  res.status(503).json({ code: "needs_migration", error: "Screens aren't switched on yet (migration 0106)." });
}

router.get("/household/kiosk-screens", async (req, res) => {
  const scope = adminScope(res);
  if (!scope) return;
  try {
    res.json({ screens: await listKioskScreens(scope.householdId) });
  } catch (err) {
    if (err instanceof KioskScreensNeedMigration) return needsMigration(res);
    req.log.error({ reason: err instanceof Error ? err.name : "unknown" }, "Failed to list screens");
    res.status(500).json({ error: "Internal server error" });
  }
});

router.patch("/household/kiosk-screens/:id", async (req, res) => {
  const scope = adminScope(res);
  if (!scope) return;
  const screenId = req.params.id;
  if (!SCREEN_ID_PATTERN.test(screenId)) {
    res.status(404).json({ error: "Screen not found." });
    return;
  }
  const body = req.body ?? {};
  const changes: { name?: string; role?: KioskRole; memberIds?: number[] } = {};
  if (body.name !== undefined) {
    const name = typeof body.name === "string" ? body.name.replace(/\s+/g, " ").trim() : "";
    if (!name || name.length > SCREEN_NAME_MAX) {
      res.status(400).json({ error: `Give the screen a name (up to ${SCREEN_NAME_MAX} characters).` });
      return;
    }
    changes.name = name;
  }
  if (body.role !== undefined) {
    if (!KIOSK_ROLES.includes(body.role)) {
      res.status(400).json({ error: "Pick Home or Workout." });
      return;
    }
    changes.role = body.role;
  }
  if (body.memberIds !== undefined) {
    const ids = Array.isArray(body.memberIds) ? body.memberIds.map(Number) : null;
    if (!ids || ids.length > MAX_SCREEN_MEMBERS || ids.some((id: number) => !Number.isInteger(id) || id <= 0 || id > 2_147_483_647) || new Set(ids).size !== ids.length) {
      res.status(400).json({ error: "Pick up to six people." });
      return;
    }
    if (ids.length) {
      // Only parents of this household: kids' and other households' ids are refused.
      const parents = await db.select({ id: familyMembersTable.id }).from(familyMembersTable)
        .where(and(eq(familyMembersTable.householdId, scope.householdId), eq(familyMembersTable.role, "parent"), inArray(familyMembersTable.id, ids)));
      if (parents.length !== ids.length) {
        res.status(400).json({ error: "A workout screen can only show parents' workouts." });
        return;
      }
    }
    changes.memberIds = ids;
  }
  if (!Object.keys(changes).length) {
    res.status(400).json({ error: "Nothing to change." });
    return;
  }
  try {
    if (!(await updateKioskScreen(scope.householdId, screenId, changes))) {
      res.status(404).json({ error: "Screen not found." });
      return;
    }
    res.json({ screens: await listKioskScreens(scope.householdId) });
  } catch (err) {
    if (err instanceof KioskScreensNeedMigration) return needsMigration(res);
    req.log.error({ reason: err instanceof Error ? err.name : "unknown" }, "Failed to change a screen");
    res.status(500).json({ error: "Internal server error" });
  }
});

router.delete("/household/kiosk-screens/:id", async (req, res) => {
  const scope = adminScope(res);
  if (!scope) return;
  const screenId = req.params.id;
  try {
    if (!SCREEN_ID_PATTERN.test(screenId) || !(await deleteKioskScreen(scope.householdId, screenId))) {
      res.status(404).json({ error: "Screen not found." });
      return;
    }
    res.json({ screens: await listKioskScreens(scope.householdId) });
  } catch (err) {
    if (err instanceof KioskScreensNeedMigration) return needsMigration(res);
    req.log.error({ reason: err instanceof Error ? err.name : "unknown" }, "Failed to remove a screen");
    res.status(500).json({ error: "Internal server error" });
  }
});

export default router;
