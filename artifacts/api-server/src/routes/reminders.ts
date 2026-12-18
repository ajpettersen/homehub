import { Router, type Response } from "express";
import { db, familyMembersTable, kioskRemindersTable, type KioskReminder } from "@workspace/db";
import { and, asc, eq, gt, gte, isNull, or } from "drizzle-orm";
import { addMaintenanceDays, dateInMaintenanceTimeZone } from "../lib/maintenanceDates";
import { getApprovedHouseholdScope, requireApprovedLinkedAdult } from "../middlewares/requireApprovedHousehold";
import { MAX_REMINDERS, parseReminderInput, type ReminderInput } from "../lib/reminders";
import { clearReminderWho, reminderWhoSources, type VoiceAskerSource } from "../lib/voiceAskerMarks";

// Reminders the wall screen says out loud. Anyone in the household can see
// them; only a linked parent can change them.
const router = Router();

function toJson(reminder: KioskReminder, whoSource?: VoiceAskerSource) {
  return {
    id: String(reminder.id),
    title: reminder.title,
    familyMemberId: reminder.familyMemberId === null ? null : String(reminder.familyMemberId),
    time: reminder.time,
    days: reminder.days,
    onDate: reminder.onDate,
    enabled: reminder.enabled,
    // "screen": a kid added it at the wall screen; "voice": said to the wall screen.
    source: reminder.source,
    // A voice reminder's person: "said" (named), "voice" (Homie guessed whose voice), "answer" (answered "Who's it for?").
    ...(whoSource && reminder.familyMemberId !== null ? { whoSource } : {}),
  };
}

async function memberIsInHousehold(memberId: number | null, householdId: number): Promise<boolean> {
  if (memberId === null) return true;
  const [member] = await db.select({ id: familyMembersTable.id }).from(familyMembersTable)
    .where(and(eq(familyMembersTable.id, memberId), eq(familyMembersTable.householdId, householdId)));
  return !!member;
}

/**
 * Reminders that still count toward MAX_REMINDERS: repeating ones, and
 * one-off ones that haven't passed. A one-off from last week never goes off
 * again, so it shouldn't stop anyone adding a new one. `today` defaults to
 * yesterday in UTC, which is never later than the household's own today.
 */
export function countLiveReminders(
  householdId: number,
  today = addMaintenanceDays(dateInMaintenanceTimeZone("UTC"), -1),
  ex: Pick<typeof db, "$count"> = db,
): Promise<number> {
  return ex.$count(kioskRemindersTable, and(
    eq(kioskRemindersTable.householdId, householdId),
    or(gt(kioskRemindersTable.days, 0), isNull(kioskRemindersTable.onDate), gte(kioskRemindersTable.onDate, today)),
  ));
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
    // Only voice reminders can carry a mark (migration 0135; none before it).
    const sources = await reminderWhoSources(scope.householdId, rows.filter(row => row.source === "voice").map(row => row.id));
    res.json(rows.map(row => toJson(row, sources.get(row.id))));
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
    const existing = await countLiveReminders(scope.householdId);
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
    // A parent picked the person now: it's no longer a guess or an answer.
    if (updated.familyMemberId !== current.familyMemberId) await clearReminderWho(scope.householdId, id);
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
