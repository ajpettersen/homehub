import { Router, type Response } from "express";
import { db, familyMembersTable, kioskRemindersTable, type KioskReminder } from "@workspace/db";
import { and, asc, eq } from "drizzle-orm";
import { getApprovedHouseholdScope, requireApprovedLinkedAdult } from "../middlewares/requireApprovedHousehold";
import { parseReminderInput, type ReminderInput } from "../lib/reminders";

// Reminders the wall screen says out loud. Anyone in the household can see
// them; only a linked parent can change them.
const router = Router();
const MAX_REMINDERS = 100;

function toJson(reminder: KioskReminder) {
  return {
    id: String(reminder.id),
    title: reminder.title,
    familyMemberId: reminder.familyMemberId === null ? null : String(reminder.familyMemberId),
    time: reminder.time,
    days: reminder.days,
    onDate: reminder.onDate,
    enabled: reminder.enabled,
  };
}

async function memberIsInHousehold(memberId: number | null, householdId: number): Promise<boolean> {
  if (memberId === null) return true;
  const [member] = await db.select({ id: familyMembersTable.id }).from(familyMembersTable)
    .where(and(eq(familyMembersTable.id, memberId), eq(familyMembersTable.householdId, householdId)));
  return !!member;
}

function badRequest(res: Response, error: string) {
  res.status(400).json({ error });
}

router.get("/reminders", async (req, res) => {
  try {
    const scope = getApprovedHouseholdScope(res);
    const rows = await db.select().from(kioskRemindersTable)
      .where(eq(kioskRemindersTable.householdId, scope.householdId))
      .orderBy(asc(kioskRemindersTable.time), asc(kioskRemindersTable.id));
    res.json(rows.map(toJson));
  } catch (err) {
    req.log.error({ err }, "Failed to list reminders");
    res.status(500).json({ error: "Internal server error" });
  }
});

router.post("/reminders", async (req, res) => {
  try {
    const scope = requireApprovedLinkedAdult(res);
    if (!scope) return;
    const parsed = parseReminderInput(req.body, null);
    if (!parsed.ok) return badRequest(res, parsed.error);
    if (!(await memberIsInHousehold(parsed.value.familyMemberId, scope.householdId))) {
      return badRequest(res, "That family member isn't in this household.");
    }
    const existing = await db.$count(kioskRemindersTable, eq(kioskRemindersTable.householdId, scope.householdId));
    if (existing >= MAX_REMINDERS) return badRequest(res, `You can have up to ${MAX_REMINDERS} reminders.`);
    const [created] = await db.insert(kioskRemindersTable)
      .values({ ...parsed.value, householdId: scope.householdId })
      .returning();
    res.status(201).json(toJson(created));
  } catch (err) {
    req.log.error({ err }, "Failed to create reminder");
    res.status(500).json({ error: "Internal server error" });
  }
});

router.patch("/reminders/:id", async (req, res) => {
  try {
    const scope = requireApprovedLinkedAdult(res);
    if (!scope) return;
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) return badRequest(res, "Invalid id");
    const [current] = await db.select().from(kioskRemindersTable)
      .where(and(eq(kioskRemindersTable.id, id), eq(kioskRemindersTable.householdId, scope.householdId)));
    if (!current) {
      res.status(404).json({ error: "That reminder is gone." });
      return;
    }
    const currentInput: ReminderInput = {
      title: current.title,
      familyMemberId: current.familyMemberId,
      time: current.time,
      days: current.days,
      onDate: current.onDate,
      enabled: current.enabled,
    };
    const parsed = parseReminderInput(req.body, currentInput);
    if (!parsed.ok) return badRequest(res, parsed.error);
    if (!(await memberIsInHousehold(parsed.value.familyMemberId, scope.householdId))) {
      return badRequest(res, "That family member isn't in this household.");
    }
    // A new time or schedule should be able to go off again today.
    const scheduleChanged = parsed.value.time !== current.time
      || parsed.value.days !== current.days
      || parsed.value.onDate !== current.onDate;
    const [updated] = await db.update(kioskRemindersTable)
      .set({ ...parsed.value, ...(scheduleChanged ? { lastDoneOn: null } : {}) })
      .where(and(eq(kioskRemindersTable.id, id), eq(kioskRemindersTable.householdId, scope.householdId)))
      .returning();
    res.json(toJson(updated));
  } catch (err) {
    req.log.error({ err }, "Failed to update reminder");
    res.status(500).json({ error: "Internal server error" });
  }
});

router.delete("/reminders/:id", async (req, res) => {
  try {
    const scope = requireApprovedLinkedAdult(res);
    if (!scope) return;
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) return badRequest(res, "Invalid id");
    await db.delete(kioskRemindersTable)
      .where(and(eq(kioskRemindersTable.id, id), eq(kioskRemindersTable.householdId, scope.householdId)));
    res.json({ ok: true });
  } catch (err) {
    req.log.error({ err }, "Failed to delete reminder");
    res.status(500).json({ error: "Internal server error" });
  }
});

export default router;
