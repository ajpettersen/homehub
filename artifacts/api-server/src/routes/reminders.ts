import { Router, type Response } from "express";
import { db, familyMembersTable, kioskRemindersTable, type KioskReminder } from "@workspace/db";
import { and, asc, eq, gt, gte, isNull, or } from "drizzle-orm";
import { addMaintenanceDays, dateInMaintenanceTimeZone, resolveMaintenanceTimeZone } from "../lib/maintenanceDates";
import { getApprovedHouseholdScope, requireApprovedLinkedAdult } from "../middlewares/requireApprovedHousehold";
import { MAX_REMINDERS, parseReminderInput, rotationDaysOf, type ReminderInput } from "../lib/reminders";
import { ROTATION_NOT_READY, RotationRemindersNeedMigration, loadReminderRotations, reminderRotationIn, rotationRemindersReady, saveReminderRotation } from "../lib/reminderRotations";
import { sqlState } from "../lib/dbErrors";
import { rotationKnown } from "../lib/schoolRotation";
import { clearReminderWho, reminderWhoSources, type VoiceAskerSource } from "../lib/voiceAskerMarks";

// Reminders the wall screen says out loud. Anyone in the household can see
// them; only a linked parent can change them. A reminder repeats on weekdays
// (`days`), on school rotation days (`rotationDays`, migration 0141,
// lib/reminderRotations.ts) or happens once (`onDate`): exactly one.
const router = Router();

function toJson(reminder: KioskReminder, rotationMask: number, whoSource?: VoiceAskerSource) {
  return {
    id: String(reminder.id),
    title: reminder.title,
    familyMemberId: reminder.familyMemberId === null ? null : String(reminder.familyMemberId),
    time: reminder.time,
    days: reminder.days,
    onDate: reminder.onDate,
    // School rotation days it repeats on ([3] = every Day 3), or null.
    rotationDays: rotationMask > 0 ? rotationDaysOf(rotationMask) : null,
    enabled: reminder.enabled,
    // "screen": a kid added it at the wall screen; "voice": said to the wall screen.
    source: reminder.source,
    // A voice reminder's person: "said" (named), "voice" (Homie guessed whose voice), "answer" (answered "Who's it for?").
    ...(whoSource && reminder.familyMemberId !== null ? { whoSource } : {}),
  };
}

async function memberIsInHousehold(memberId: number | null, householdId: number, ex: Pick<typeof db, "select"> = db): Promise<boolean> {
  if (memberId === null) return true;
  const [member] = await ex.select({ id: familyMembersTable.id }).from(familyMembersTable)
    .where(and(eq(familyMembersTable.id, memberId), eq(familyMembersTable.householdId, householdId)));
  return !!member;
}

/**
 * Reminders that still count toward MAX_REMINDERS: repeating ones (weekdays
 * or rotation days, whose on_date is null), and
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

function notReady(res: Response) {
  res.status(503).json({ code: "not_ready", error: ROTATION_NOT_READY });
}

/** What a failed save logs: the error's name and SQLSTATE only (Drizzle's message carries the values, the title included). */
function errorFacts(err: unknown) {
  return { errName: (err as Error)?.name, code: sqlState(err) };
}

/** The columns kiosk_reminders stores (rotation days go in their own table). */
function rowValues(value: ReminderInput) {
  const { rotationDays: _rotationDays, ...row } = value;
  return row;
}

router.get("/reminders", async (req, res) => {
  try {
    const scope = getApprovedHouseholdScope(res);
    const [rows, rotations] = await Promise.all([
      db.select().from(kioskRemindersTable)
        .where(eq(kioskRemindersTable.householdId, scope.householdId))
        .orderBy(asc(kioskRemindersTable.time), asc(kioskRemindersTable.id)),
      // Empty before migration 0141.
      loadReminderRotations(scope.householdId),
    ]);
    // Only voice reminders can carry a mark (migration 0135; none before it).
    const sources = await reminderWhoSources(scope.householdId, rows.filter(row => row.source === "voice").map(row => row.id));
    res.json(rows.map(row => toJson(row, rotations.get(row.id) ?? 0, sources.get(row.id))));
  } catch (err) {
    req.log.error(errorFacts(err), "Failed to list reminders");
    res.status(500).json({ error: "Internal server error" });
  }
});

/**
 * GET /api/reminders/rotation-days?timezone= — for the reminder form: whether rotation-day reminders can be
 * saved yet (migration 0141), whether HomeHub knows the school's rotation day (a calendar's "Day N" events or a
 * parent's "today is Day N"), and how many Days to offer. Nothing about which day it is. Parents only, like the
 * form that asks.
 */
router.get("/reminders/rotation-days", async (req, res) => {
  try {
    const scope = requireApprovedLinkedAdult(res);
    if (!scope) return;
    const timeZone = resolveMaintenanceTimeZone(req.query.timezone) ?? "UTC";
    const [ready, rotation] = await Promise.all([
      rotationRemindersReady(),
      rotationKnown(scope.householdId, timeZone, dateInMaintenanceTimeZone(timeZone)),
    ]);
    res.set("Cache-Control", "no-store");
    res.json({ ready, known: rotation.known, cycle: rotation.cycle });
  } catch (err) {
    req.log.error(errorFacts(err), "Failed to check rotation days for reminders");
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
    const rotationDays = parsed.value.rotationDays;
    // Before 0141 the reminder's own row couldn't even be saved without days or a date.
    if (rotationDays > 0 && !(await rotationRemindersReady())) return notReady(res);
    // A rotation reminder and its days are saved together, or not at all.
    const created = await db.transaction(async tx => {
      const [row] = await tx.insert(kioskRemindersTable)
        .values({ ...rowValues(parsed.value), householdId: scope.householdId })
        .returning();
      if (rotationDays > 0) await saveReminderRotation(tx, scope.householdId, row.id, rotationDays);
      return row;
    });
    res.status(201).json(toJson(created, rotationDays));
  } catch (err) {
    if (err instanceof RotationRemindersNeedMigration) return notReady(res);
    req.log.error(errorFacts(err), "Failed to create reminder");
    res.status(500).json({ error: "Internal server error" });
  }
});

router.patch("/reminders/:id", async (req, res) => {
  try {
    const scope = requireApprovedLinkedAdult(res);
    if (!scope) return;
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) return badRequest(res, "Invalid id");
    const householdId = scope.householdId;
    // One transaction holding the reminder's row lock, so two edits at once run
    // one after the other: each reads the reminder and its rotation days as the
    // last edit left them, and the rotation row always ends up matching.
    const outcome = await db.transaction(async tx => {
      const [current] = await tx.select().from(kioskRemindersTable)
        .where(and(eq(kioskRemindersTable.id, id), eq(kioskRemindersTable.householdId, householdId)))
        .for("update");
      if (!current) return { kind: "gone" } as const;
      // null before 0141: then nothing is a rotation reminder.
      const storedRotation = await reminderRotationIn(tx, householdId, id);
      const currentRotation = storedRotation ?? 0;
      const currentInput: ReminderInput = {
        title: current.title,
        familyMemberId: current.familyMemberId,
        time: current.time,
        days: current.days,
        onDate: current.onDate,
        rotationDays: currentRotation,
        enabled: current.enabled,
      };
      const parsed = parseReminderInput(req.body, currentInput);
      if (!parsed.ok) return { kind: "bad", error: parsed.error } as const;
      if (!(await memberIsInHousehold(parsed.value.familyMemberId, householdId, tx))) {
        return { kind: "bad", error: "That family member isn't in this household." } as const;
      }
      const rotationDays = parsed.value.rotationDays;
      if (rotationDays > 0 && storedRotation === null) return { kind: "not_ready" } as const;
      // A new time or schedule should be able to go off again today.
      const scheduleChanged = parsed.value.time !== current.time
        || parsed.value.days !== current.days
        || parsed.value.onDate !== current.onDate
        || rotationDays !== currentRotation;
      const [row] = await tx.update(kioskRemindersTable)
        .set({ ...rowValues(parsed.value), ...(scheduleChanged ? { lastDoneOn: null } : {}) })
        .where(and(eq(kioskRemindersTable.id, id), eq(kioskRemindersTable.householdId, householdId)))
        .returning();
      // Always written to match (a delete when it repeats some other way), never only when it changed.
      if (storedRotation !== null) await saveReminderRotation(tx, householdId, id, rotationDays);
      return { kind: "saved", row, rotationDays, memberBefore: current.familyMemberId } as const;
    });
    if (outcome.kind === "gone") {
      res.status(404).json({ error: "That reminder is gone." });
      return;
    }
    if (outcome.kind === "bad") return badRequest(res, outcome.error);
    if (outcome.kind === "not_ready") return notReady(res);
    const { row: updated, rotationDays, memberBefore } = outcome;
    // A parent picked the person now: it's no longer a guess or an answer.
    if (updated.familyMemberId !== memberBefore) await clearReminderWho(householdId, id);
    res.json(toJson(updated, rotationDays));
  } catch (err) {
    if (err instanceof RotationRemindersNeedMigration) return notReady(res);
    req.log.error(errorFacts(err), "Failed to update reminder");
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
    req.log.error(errorFacts(err), "Failed to delete reminder");
    res.status(500).json({ error: "Internal server error" });
  }
});

export default router;
