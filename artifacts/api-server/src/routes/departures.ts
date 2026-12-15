import { Router, type Response } from "express";
import { db, familyMembersTable, kioskCountdownsTable, kioskDeparturesTable, type KioskCountdown, type KioskDeparture } from "@workspace/db";
import { and, asc, eq, gte, inArray, lt } from "drizzle-orm";
import { addMaintenanceDays, dateInMaintenanceTimeZone, resolveMaintenanceTimeZone } from "../lib/maintenanceDates";
import { getApprovedHouseholdScope, requireApprovedLinkedAdult } from "../middlewares/requireApprovedHousehold";
import {
  MAX_COUNTDOWNS, MAX_DEPARTURES, dayBit, departureTimeOn, followsSchool, parseCountdownInput, parseDepartureInput, parseSchoolTodayChange, pruneExceptions,
  schoolTodayExceptions, schoolTodayState, type CountdownInput, type DepartureInput,
} from "../lib/departures";
import { getSchoolCalendarSettings } from "../lib/schoolCalendars";

// School-run departures and countdowns for the wall screen (Settings →
// Wall Screen). Anyone in the household can see them; only a linked parent
// can change them. The wall screen only reads them, through /api/kiosk/summary.
const router = Router();

function departureJson(row: KioskDeparture) {
  return {
    id: String(row.id), name: row.name, time: row.time, days: row.days, exceptions: row.exceptions ?? [],
    windowMinutes: row.windowMinutes, announce: row.announce, memberIds: row.memberIds ?? [], enabled: row.enabled,
  };
}

/** Only the household's own family members (others are dropped). */
async function ownMembers(householdId: number, ids: number[]): Promise<number[]> {
  if (ids.length === 0) return [];
  const rows = await db.select({ id: familyMembersTable.id }).from(familyMembersTable)
    .where(and(eq(familyMembersTable.householdId, householdId), inArray(familyMembersTable.id, ids)));
  const own = new Set(rows.map(row => row.id));
  return ids.filter(id => own.has(id));
}

function countdownJson(row: KioskCountdown) {
  return { id: String(row.id), name: row.name, onDate: row.onDate, emoji: row.emoji };
}

function badRequest(res: Response, error: string) {
  res.status(400).json({ error });
}

function todayFrom(value: unknown): string | null {
  const timeZone = resolveMaintenanceTimeZone(value);
  return timeZone ? dateInMaintenanceTimeZone(timeZone) : null;
}

function parseId(value: unknown): number | null {
  const id = Number(value);
  return Number.isInteger(id) && id > 0 ? id : null;
}

router.get("/departures", async (req, res) => {
  try {
    const scope = getApprovedHouseholdScope(res);
    const rows = await db.select().from(kioskDeparturesTable)
      .where(eq(kioskDeparturesTable.householdId, scope.householdId))
      .orderBy(asc(kioskDeparturesTable.time), asc(kioskDeparturesTable.id));
    res.json(rows.map(departureJson));
  } catch (err) {
    req.log.error({ code: (err as { code?: string })?.code ?? (err as Error)?.name }, "Failed to list departures");
    res.status(500).json({ error: "Internal server error" });
  }
});

router.post("/departures", async (req, res) => {
  try {
    const scope = requireApprovedLinkedAdult(res);
    if (!scope) return;
    const today = todayFrom(req.body?.timezone);
    if (!today) return badRequest(res, "Invalid timezone");
    const parsed = parseDepartureInput(req.body, null);
    if (!parsed.ok) return badRequest(res, parsed.error);
    const count = await db.$count(kioskDeparturesTable, eq(kioskDeparturesTable.householdId, scope.householdId));
    if (count >= MAX_DEPARTURES) return badRequest(res, `You can have up to ${MAX_DEPARTURES} departures.`);
    const [created] = await db.insert(kioskDeparturesTable)
      .values({
        ...parsed.value, exceptions: pruneExceptions(parsed.value.exceptions, today),
        memberIds: await ownMembers(scope.householdId, parsed.value.memberIds), householdId: scope.householdId,
      })
      .returning();
    res.status(201).json(departureJson(created));
  } catch (err) {
    req.log.error({ code: (err as { code?: string })?.code ?? (err as Error)?.name }, "Failed to create departure");
    res.status(500).json({ error: "Internal server error" });
  }
});

router.patch("/departures/:id", async (req, res) => {
  try {
    const scope = requireApprovedLinkedAdult(res);
    if (!scope) return;
    const id = parseId(req.params.id);
    const today = todayFrom(req.body?.timezone);
    if (!id || !today) return badRequest(res, "Invalid request");
    const where = and(eq(kioskDeparturesTable.id, id), eq(kioskDeparturesTable.householdId, scope.householdId));
    const [current] = await db.select().from(kioskDeparturesTable).where(where);
    if (!current) {
      res.status(404).json({ error: "That departure is gone." });
      return;
    }
    const currentInput: DepartureInput = {
      name: current.name, time: current.time, days: current.days, exceptions: current.exceptions ?? [],
      windowMinutes: current.windowMinutes, announce: current.announce, memberIds: current.memberIds ?? [], enabled: current.enabled,
    };
    const parsed = parseDepartureInput(req.body, currentInput);
    if (!parsed.ok) return badRequest(res, parsed.error);
    const [updated] = await db.update(kioskDeparturesTable)
      .set({
        ...parsed.value, exceptions: pruneExceptions(parsed.value.exceptions, today),
        memberIds: await ownMembers(scope.householdId, parsed.value.memberIds),
      })
      .where(where).returning();
    res.json(departureJson(updated));
  } catch (err) {
    req.log.error({ code: (err as { code?: string })?.code ?? (err as Error)?.name }, "Failed to update departure");
    res.status(500).json({ error: "Internal server error" });
  }
});

// "No school today" / "Late start" in one tap (Calendar → Leaving): writes
// today's special date on every departure that follows the school calendar,
// so the wall screen's bus countdown and School morning view follow it. Marked
// `quick`, so "Back to normal" removes only these, never a date a parent typed.
function schoolRules(householdId: number) {
  return getSchoolCalendarSettings(householdId).catch(() => ({ departureRules: {} as Record<string, boolean> }));
}

async function schoolRunDepartures(householdId: number) {
  const [rows, school] = await Promise.all([
    db.select().from(kioskDeparturesTable).where(eq(kioskDeparturesTable.householdId, householdId))
      .orderBy(asc(kioskDeparturesTable.time), asc(kioskDeparturesTable.id)),
    schoolRules(householdId),
  ]);
  return rows.filter(row => followsSchool(row, school.departureRules));
}

function schoolTodayJson(rows: KioskDeparture[], today: string) {
  return {
    today,
    state: schoolTodayState(rows.map(row => ({ ...row, exceptions: row.exceptions ?? [] })), today),
    // What each one does today, after the one tap (null: it doesn't run today).
    departures: rows.filter(row => row.enabled && (row.days & dayBit(today)) !== 0).map(row => ({
      id: String(row.id), name: row.name, time: row.time, today: departureTimeOn({ ...row, exceptions: row.exceptions ?? [] }, today),
    })),
  };
}

router.get("/departures/school-today", async (req, res) => {
  try {
    const scope = getApprovedHouseholdScope(res);
    const today = todayFrom(req.query.timezone);
    if (!today) return badRequest(res, "Invalid timezone");
    res.json(schoolTodayJson(await schoolRunDepartures(scope.householdId), today));
  } catch (err) {
    req.log.error({ code: (err as { code?: string })?.code ?? (err as Error)?.name }, "Failed to read today's school run");
    res.status(500).json({ error: "Internal server error" });
  }
});

router.post("/departures/school-today", async (req, res) => {
  try {
    const scope = requireApprovedLinkedAdult(res);
    if (!scope) return;
    const today = todayFrom(req.body?.timezone);
    if (!today) return badRequest(res, "Invalid timezone");
    const change = parseSchoolTodayChange(req.body);
    if (!change) return badRequest(res, "Pick no school, a late start or back to normal.");
    const school = await schoolRules(scope.householdId);
    // One transaction with the household's departures locked, so two parents
    // tapping at once (or an edit in the list) can't overwrite each other.
    const { changed, kept } = await db.transaction(async tx => {
      const rows = (await tx.select().from(kioskDeparturesTable)
        .where(eq(kioskDeparturesTable.householdId, scope.householdId))
        .orderBy(asc(kioskDeparturesTable.id)).for("update"))
        .filter(row => followsSchool(row, school.departureRules));
      let changed = 0;
      let kept = 0;
      for (const row of rows) {
        const exceptions = schoolTodayExceptions({ ...row, exceptions: row.exceptions ?? [] }, today, change);
        if (exceptions === null) {
          if ((row.exceptions ?? []).some(item => item.date === today && !item.quick)) kept++;
          continue;
        }
        await tx.update(kioskDeparturesTable).set({ exceptions: pruneExceptions(exceptions, today) })
          .where(and(eq(kioskDeparturesTable.id, row.id), eq(kioskDeparturesTable.householdId, scope.householdId)));
        changed++;
      }
      return { changed, kept };
    });
    res.json({ ...schoolTodayJson(await schoolRunDepartures(scope.householdId), today), changed, kept });
  } catch (err) {
    req.log.error({ code: (err as { code?: string })?.code ?? (err as Error)?.name }, "Failed to change today's school run");
    res.status(500).json({ error: "Internal server error" });
  }
});

router.delete("/departures/:id", async (req, res) => {
  try {
    const scope = requireApprovedLinkedAdult(res);
    if (!scope) return;
    const id = parseId(req.params.id);
    if (!id) return badRequest(res, "Invalid id");
    await db.delete(kioskDeparturesTable)
      .where(and(eq(kioskDeparturesTable.id, id), eq(kioskDeparturesTable.householdId, scope.householdId)));
    res.json({ ok: true });
  } catch (err) {
    req.log.error({ code: (err as { code?: string })?.code ?? (err as Error)?.name }, "Failed to delete departure");
    res.status(500).json({ error: "Internal server error" });
  }
});

router.get("/countdowns", async (req, res) => {
  try {
    const scope = getApprovedHouseholdScope(res);
    const today = todayFrom(req.query.timezone);
    if (!today) return badRequest(res, "Invalid timezone");
    // Past ones aren't shown anywhere; they're cleared out the next time one is added.
    const rows = await db.select().from(kioskCountdownsTable)
      .where(and(eq(kioskCountdownsTable.householdId, scope.householdId), gte(kioskCountdownsTable.onDate, today)))
      .orderBy(asc(kioskCountdownsTable.onDate), asc(kioskCountdownsTable.id));
    res.json(rows.map(countdownJson));
  } catch (err) {
    req.log.error({ code: (err as { code?: string })?.code ?? (err as Error)?.name }, "Failed to list countdowns");
    res.status(500).json({ error: "Internal server error" });
  }
});

router.post("/countdowns", async (req, res) => {
  try {
    const scope = requireApprovedLinkedAdult(res);
    if (!scope) return;
    const today = todayFrom(req.body?.timezone);
    if (!today) return badRequest(res, "Invalid timezone");
    const parsed = parseCountdownInput(req.body, null, today);
    if (!parsed.ok) return badRequest(res, parsed.error);
    // Countdowns whose day has gone are cleared out first, so they never count
    // toward the limit (a day's grace for screens behind this time zone).
    await db.delete(kioskCountdownsTable).where(and(
      eq(kioskCountdownsTable.householdId, scope.householdId),
      lt(kioskCountdownsTable.onDate, addMaintenanceDays(today, -1)),
    ));
    const count = await db.$count(kioskCountdownsTable, eq(kioskCountdownsTable.householdId, scope.householdId));
    if (count >= MAX_COUNTDOWNS) return badRequest(res, `You can have up to ${MAX_COUNTDOWNS} countdowns.`);
    const [created] = await db.insert(kioskCountdownsTable).values({ ...parsed.value, householdId: scope.householdId }).returning();
    res.status(201).json(countdownJson(created));
  } catch (err) {
    req.log.error({ code: (err as { code?: string })?.code ?? (err as Error)?.name }, "Failed to create countdown");
    res.status(500).json({ error: "Internal server error" });
  }
});

router.patch("/countdowns/:id", async (req, res) => {
  try {
    const scope = requireApprovedLinkedAdult(res);
    if (!scope) return;
    const id = parseId(req.params.id);
    const today = todayFrom(req.body?.timezone);
    if (!id || !today) return badRequest(res, "Invalid request");
    const where = and(eq(kioskCountdownsTable.id, id), eq(kioskCountdownsTable.householdId, scope.householdId));
    const [current] = await db.select().from(kioskCountdownsTable).where(where);
    if (!current) {
      res.status(404).json({ error: "That countdown is gone." });
      return;
    }
    const currentInput: CountdownInput = { name: current.name, onDate: current.onDate, emoji: current.emoji };
    const parsed = parseCountdownInput(req.body, currentInput, today);
    if (!parsed.ok) return badRequest(res, parsed.error);
    const [updated] = await db.update(kioskCountdownsTable).set(parsed.value).where(where).returning();
    res.json(countdownJson(updated));
  } catch (err) {
    req.log.error({ code: (err as { code?: string })?.code ?? (err as Error)?.name }, "Failed to update countdown");
    res.status(500).json({ error: "Internal server error" });
  }
});

router.delete("/countdowns/:id", async (req, res) => {
  try {
    const scope = requireApprovedLinkedAdult(res);
    if (!scope) return;
    const id = parseId(req.params.id);
    if (!id) return badRequest(res, "Invalid id");
    await db.delete(kioskCountdownsTable)
      .where(and(eq(kioskCountdownsTable.id, id), eq(kioskCountdownsTable.householdId, scope.householdId)));
    res.json({ ok: true });
  } catch (err) {
    req.log.error({ code: (err as { code?: string })?.code ?? (err as Error)?.name }, "Failed to delete countdown");
    res.status(500).json({ error: "Internal server error" });
  }
});

export default router;
