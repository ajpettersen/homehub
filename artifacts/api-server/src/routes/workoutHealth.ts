// Workouts → Health and each adult's own "mark your workout" reminder
// setting. Signed-in app only: never under /api/kiosk, never voice. The
// agent key acts as the owner here, like his own sign-in (lib/agentAuth.ts,
// since 2026-12-15). Every answer is about the signed-in parent only.
import { Router } from "express";
import { db, familyMembersTable } from "@workspace/db";
import { and, eq } from "drizzle-orm";
import { requireApprovedLinkedAdult } from "../middlewares/requireApprovedHousehold";
import { loadWorkoutHealth, needsMigration, readReminderSetting, saveReminderSetting } from "../lib/workoutReminders";
import { REMIND_AT_PATTERN } from "../lib/workoutReminderRules";

const router = Router();

/** The signed-in adult's own parent record, or null (workouts are parents only). */
async function ownParent(res: any): Promise<{ householdId: number; memberId: number } | null> {
  const scope = requireApprovedLinkedAdult(res);
  if (!scope) return null;
  const [member] = await db.select({ id: familyMembersTable.id }).from(familyMembersTable).where(and(
    eq(familyMembersTable.id, scope.linkedFamilyMemberId!),
    eq(familyMembersTable.householdId, scope.householdId),
    eq(familyMembersTable.role, "parent"),
  )).limit(1);
  if (!member) {
    res.status(403).json({ error: "Workouts are for parents' own accounts" });
    return null;
  }
  return { householdId: scope.householdId, memberId: member.id };
}

router.get("/workout-health", async (req, res): Promise<void> => {
  try {
    const me = await ownParent(res);
    if (!me) return;
    res.set("Cache-Control", "no-store");
    res.json(await loadWorkoutHealth(me.householdId, me.memberId));
  } catch (err) {
    req.log.error({ errName: (err as Error)?.name }, "Failed to load workout health");
    res.status(500).json({ error: "Internal server error" });
  }
});

router.get("/workout-reminder", async (req, res): Promise<void> => {
  try {
    const me = await ownParent(res);
    if (!me) return;
    res.json(await readReminderSetting(me.householdId, me.memberId));
  } catch (err) {
    req.log.error({ errName: (err as Error)?.name }, "Failed to read the workout reminder");
    res.status(500).json({ error: "Internal server error" });
  }
});

router.put("/workout-reminder", async (req, res): Promise<void> => {
  const body = req.body as { enabled?: unknown; remindAt?: unknown } | null;
  if (!body || typeof body.enabled !== "boolean" || typeof body.remindAt !== "string" || !REMIND_AT_PATTERN.test(body.remindAt)) {
    res.status(400).json({ error: "enabled must be true or false, and remindAt a time from 05:00 to 22:59" });
    return;
  }
  try {
    const me = await ownParent(res);
    if (!me) return;
    res.json(await saveReminderSetting(me.householdId, me.memberId, { enabled: body.enabled, remindAt: body.remindAt }));
  } catch (err) {
    if (needsMigration(err)) {
      res.status(503).json({ error: "Workout reminders aren't switched on on this server yet. Try again after the next update." });
      return;
    }
    req.log.error({ errName: (err as Error)?.name }, "Failed to save the workout reminder");
    res.status(500).json({ error: "Internal server error" });
  }
});

export default router;
