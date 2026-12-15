import { Router, type Response } from "express";
import { db, propertiesTable, rentalCalendarsTable, rentalStaysTable } from "@workspace/db";
import { and, count, eq, inArray, sql } from "drizzle-orm";
import {
  getApprovedHouseholdScope,
  isApprovedLinkedAdultScope,
} from "../middlewares/requireApprovedHousehold";
import type { PropertyAuthorizationScope } from "../lib/propertyAuthorization";
import { normalizeCalendarUrl } from "../lib/kioskFeeds";
import { resolveMaintenanceTimeZone, dateInMaintenanceTimeZone } from "../lib/maintenanceDates";
import { cleanChecklist, cleanShortText, validTime } from "../lib/rentalCalendar";
import {
  MANUAL_SYNC_EVERY_MS, MAX_CALENDARS_PER_PROPERTY, applyStays, calendarStatus, propertyTurnovers, rentalSettings,
  saveRentalSettings, sealRentalLink, sourceHostOf, syncRentalCalendar, tryRentalLink, upcomingCleanings,
} from "../lib/rentalTurnovers";

// Rental turnovers (Properties → a cabin's guest stays and cleanings,
// Settings → Connections → Rental calendars). Signed-in app only: nothing
// here is reachable from the wall screen, and the calendar link never leaves
// the server once saved. The one exception, approved by the owner: the wall
// screen's voice can read reserved stays' dates and whether the turnover
// cleaning is done (`cabin_stays` in lib/voiceHouseholdReads.ts), nothing else.
//
// Family accounts see stays and cleanings. Parents (household admins and
// adults linked to a parent record) connect calendars, change the settings
// and mark cleanings done. A cleaner account sees only its assigned
// property's cleanings (dates, same-day, next arrival, the checklist) and
// marks them done: never the calendars, the stay list or anything else.

const router = Router();

function isParent(scope: PropertyAuthorizationScope): boolean {
  return scope.role === "family" && (scope.isAdmin || isApprovedLinkedAdultScope(scope));
}

function parentScope(res: Response): PropertyAuthorizationScope | null {
  const scope = getApprovedHouseholdScope(res);
  if (!isParent(scope)) {
    res.status(403).json({ error: "Only a parent can change rental calendars and cleanings." });
    return null;
  }
  return scope;
}

/** Who may mark a cleaning done and tick its checklist: parents, and the cleaner. */
function cleaningScope(res: Response): PropertyAuthorizationScope | null {
  const scope = getApprovedHouseholdScope(res);
  if (!isParent(scope) && scope.role !== "cleaner") {
    res.status(403).json({ error: "Only a parent or the cleaner can mark cleanings." });
    return null;
  }
  return scope;
}

function propertyIdIn(scope: PropertyAuthorizationScope, value: unknown): number | null {
  const id = Number(value);
  return Number.isInteger(id) && scope.propertyIds.includes(id) ? id : null;
}

function timeZoneOf(value: unknown): string {
  return resolveMaintenanceTimeZone(value) ?? "UTC";
}

/** Before migration 0097 is applied the tables don't exist: say so instead of failing. */
function notReady(err: unknown): boolean {
  return (err as { code?: string })?.code === "42P01";
}

function fail(res: Response, err: unknown, what: string, log: (obj: object, msg: string) => void): void {
  if (notReady(err)) {
    res.status(503).json({ error: "Rental calendars aren't switched on yet.", notReady: true });
    return;
  }
  // The error's name only: a database error's message holds the values it tried to save.
  log({ reason: (err as Error)?.name ?? "unknown" }, what);
  res.status(500).json({ error: "Internal server error" });
}

// Adding a link reads it right away, which reaches out to the internet:
// limited per household and for the server.
const ADD_WINDOW_MS = 10 * 60_000;
const ADDS_PER_HOUSEHOLD = 10;
const ADDS_PER_SERVER = 60;
const addTimes = new Map<number, number[]>();
let serverAddTimes: number[] = [];
function allowAdd(householdId: number, now = Date.now()): boolean {
  const recent = (addTimes.get(householdId) ?? []).filter(at => at > now - ADD_WINDOW_MS);
  serverAddTimes = serverAddTimes.filter(at => at > now - ADD_WINDOW_MS);
  if (recent.length >= ADDS_PER_HOUSEHOLD || serverAddTimes.length >= ADDS_PER_SERVER) return false;
  recent.push(now);
  serverAddTimes.push(now);
  addTimes.set(householdId, recent);
  return true;
}

// ── Seeing stays and cleanings ──────────────────────────────────────────────

router.get("/rentals/properties/:propertyId", async (req, res) => {
  try {
    // A cleaner's scope holds only their assigned property.
    const scope = getApprovedHouseholdScope(res);
    const propertyId = propertyIdIn(scope, req.params.propertyId);
    if (!propertyId) {
      res.status(404).json({ error: "Property not found" });
      return;
    }
    const turnovers = await propertyTurnovers(propertyId, timeZoneOf(req.query.timezone));
    if (scope.role === "cleaner") {
      // Cleanings only: no calendar names, sources or problems, no stay list.
      res.json({ ...turnovers, calendars: [], stays: [], canManage: false, canClean: true });
      return;
    }
    res.json({ ...turnovers, canManage: isParent(scope), canClean: isParent(scope) });
  } catch (err) {
    fail(res, err, "Failed to read rental turnovers", req.log.error.bind(req.log));
  }
});

/** Home's line: each property's next cleaning within a week. */
router.get("/rentals/upcoming", async (req, res) => {
  try {
    // A cleaner's scope holds only their assigned property.
    const scope = getApprovedHouseholdScope(res);
    res.json({ cleanings: await upcomingCleanings(scope.householdId, scope.propertyIds, timeZoneOf(req.query.timezone)) });
  } catch (err) {
    if (notReady(err)) {
      res.json({ cleanings: [] });
      return;
    }
    fail(res, err, "Failed to read upcoming rental cleanings", req.log.error.bind(req.log));
  }
});

// ── Settings ────────────────────────────────────────────────────────────────

router.get("/rentals/settings", async (req, res) => {
  try {
    const scope = parentScope(res);
    if (!scope) return;
    if (scope.propertyIds.length === 0) {
      res.json({ properties: [] });
      return;
    }
    const [properties, calendars] = await Promise.all([
      db.select({ id: propertiesTable.id, name: propertiesTable.name, type: propertiesTable.type })
        .from(propertiesTable).where(inArray(propertiesTable.id, scope.propertyIds)).orderBy(propertiesTable.id),
      db.select().from(rentalCalendarsTable).where(and(
        eq(rentalCalendarsTable.householdId, scope.householdId),
        inArray(rentalCalendarsTable.propertyId, scope.propertyIds),
      )).orderBy(rentalCalendarsTable.id),
    ]);
    const result = [];
    for (const property of properties) {
      const settings = await rentalSettings(property.id);
      result.push({
        propertyId: String(property.id),
        name: property.name,
        type: property.type,
        checkInTime: settings.checkInTime,
        checkOutTime: settings.checkOutTime,
        checklist: settings.checklist,
        // Status only. The link itself is never sent back.
        calendars: calendars.filter(calendar => calendar.propertyId === property.id).map(calendarStatus),
      });
    }
    res.json({ properties: result });
  } catch (err) {
    fail(res, err, "Failed to read rental settings", req.log.error.bind(req.log));
  }
});

router.put("/rentals/properties/:propertyId/settings", async (req, res) => {
  try {
    const scope = parentScope(res);
    if (!scope) return;
    const propertyId = propertyIdIn(scope, req.params.propertyId);
    if (!propertyId) {
      res.status(404).json({ error: "Property not found" });
      return;
    }
    const body = (req.body ?? {}) as Record<string, unknown>;
    if (body.checkInTime !== undefined && !validTime(body.checkInTime)) {
      res.status(400).json({ error: "Check-in time should look like 16:00." });
      return;
    }
    if (body.checkOutTime !== undefined && !validTime(body.checkOutTime)) {
      res.status(400).json({ error: "Checkout time should look like 11:00." });
      return;
    }
    const checklist = body.checklist === undefined ? undefined : cleanChecklist(body.checklist);
    if (checklist === null) {
      res.status(400).json({ error: "The checklist should be a list of short items." });
      return;
    }
    const timeZone = body.timezone === undefined ? undefined : resolveMaintenanceTimeZone(body.timezone);
    await saveRentalSettings(scope.householdId, propertyId, {
      checkInTime: body.checkInTime as string | undefined,
      checkOutTime: body.checkOutTime as string | undefined,
      checklist,
      ...(timeZone && { timeZone }),
    });
    res.json({ ok: true });
  } catch (err) {
    fail(res, err, "Failed to save rental settings", req.log.error.bind(req.log));
  }
});

router.post("/rentals/calendars", async (req, res) => {
  try {
    const scope = parentScope(res);
    if (!scope) return;
    const body = (req.body ?? {}) as Record<string, unknown>;
    const propertyId = propertyIdIn(scope, body.propertyId);
    if (!propertyId) {
      res.status(404).json({ error: "Property not found" });
      return;
    }
    const url = normalizeCalendarUrl(body.url);
    if (!url) {
      res.status(400).json({ error: "HomeHub can't use that link. It should be the listing's https calendar export link.", problem: "blocked" });
      return;
    }
    const label = cleanShortText(body.label, 40) ?? sourceHostOf(url);
    const [{ value: existing }] = await db.select({ value: count() }).from(rentalCalendarsTable)
      .where(eq(rentalCalendarsTable.propertyId, propertyId));
    if (existing >= MAX_CALENDARS_PER_PROPERTY) {
      res.status(400).json({ error: `A property can have up to ${MAX_CALENDARS_PER_PROPERTY} calendars.` });
      return;
    }
    if (!allowAdd(scope.householdId)) {
      res.status(429).json({ error: "That's a lot of tries. Wait a few minutes and try again." });
      return;
    }
    // The property's time zone: kept from before, else this browser's.
    const settings = await rentalSettings(propertyId);
    const requested = resolveMaintenanceTimeZone(body.timezone);
    const timeZone = settings.timeZone !== "UTC" ? settings.timeZone : requested ?? "UTC";
    if (timeZone !== settings.timeZone) await saveRentalSettings(scope.householdId, propertyId, { timeZone });

    // Read it once before saving, so a wrong link is caught now with the reason.
    const tried = await tryRentalLink(url, timeZone);
    if ("problem" in tried) {
      res.status(400).json({ error: "HomeHub couldn't read that calendar.", problem: tried.problem });
      return;
    }
    // Counted again under a per-property lock, so parallel adds can't pass the limit.
    const calendar = await db.transaction(async tx => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`rental-calendars:${propertyId}`}))`);
      const [{ value: now }] = await tx.select({ value: count() }).from(rentalCalendarsTable)
        .where(eq(rentalCalendarsTable.propertyId, propertyId));
      if (now >= MAX_CALENDARS_PER_PROPERTY) return null;
      const [row] = await tx.insert(rentalCalendarsTable).values({
        householdId: scope.householdId,
        propertyId,
        label,
        urlEncrypted: sealRentalLink({ householdId: scope.householdId, propertyId, url }),
        sourceHost: sourceHostOf(url),
        lastAttemptAt: new Date(),
        lastSyncedAt: new Date(),
      }).returning();
      return row;
    });
    if (!calendar) {
      res.status(400).json({ error: `A property can have up to ${MAX_CALENDARS_PER_PROPERTY} calendars.` });
      return;
    }
    await applyStays(calendar, tried.stays, dateInMaintenanceTimeZone(timeZone));
    res.status(201).json({
      calendar: calendarStatus(calendar),
      guestStays: tried.stays.filter(stay => stay.kind === "reserved").length,
    });
  } catch (err) {
    fail(res, err, "Failed to add rental calendar", req.log.error.bind(req.log));
  }
});

async function ownCalendar(scope: PropertyAuthorizationScope, value: unknown) {
  const id = Number(value);
  if (!Number.isInteger(id) || id <= 0) return null;
  const [calendar] = await db.select().from(rentalCalendarsTable).where(and(
    eq(rentalCalendarsTable.id, id),
    eq(rentalCalendarsTable.householdId, scope.householdId),
  )).limit(1);
  return calendar && scope.propertyIds.includes(calendar.propertyId) ? calendar : null;
}

router.delete("/rentals/calendars/:id", async (req, res) => {
  try {
    const scope = parentScope(res);
    if (!scope) return;
    const calendar = await ownCalendar(scope, req.params.id);
    if (!calendar) {
      res.status(404).json({ error: "Calendar not found" });
      return;
    }
    // Its stays and their cleanings go with it.
    await db.delete(rentalCalendarsTable).where(eq(rentalCalendarsTable.id, calendar.id));
    res.json({ ok: true });
  } catch (err) {
    fail(res, err, "Failed to remove rental calendar", req.log.error.bind(req.log));
  }
});

router.post("/rentals/calendars/:id/refresh", async (req, res) => {
  try {
    const scope = parentScope(res);
    if (!scope) return;
    const calendar = await ownCalendar(scope, req.params.id);
    if (!calendar) {
      res.status(404).json({ error: "Calendar not found" });
      return;
    }
    if (calendar.lastAttemptAt && Date.now() - calendar.lastAttemptAt.getTime() < MANUAL_SYNC_EVERY_MS) {
      res.status(429).json({ error: "Checked a moment ago. Try again in a couple of minutes." });
      return;
    }
    await syncRentalCalendar(calendar);
    const [fresh] = await db.select().from(rentalCalendarsTable).where(eq(rentalCalendarsTable.id, calendar.id)).limit(1);
    res.json({ calendar: fresh ? calendarStatus(fresh) : null });
  } catch (err) {
    fail(res, err, "Failed to refresh rental calendar", req.log.error.bind(req.log));
  }
});

// ── Cleanings ───────────────────────────────────────────────────────────────

async function ownStay(scope: PropertyAuthorizationScope, value: unknown) {
  const id = Number(value);
  if (!Number.isInteger(id) || id <= 0) return null;
  const [stay] = await db.select().from(rentalStaysTable).where(and(
    eq(rentalStaysTable.id, id),
    eq(rentalStaysTable.householdId, scope.householdId),
    eq(rentalStaysTable.kind, "reserved"),
  )).limit(1);
  return stay && scope.propertyIds.includes(stay.propertyId) ? stay : null;
}

router.post("/rentals/cleanings/:stayId/done", async (req, res) => {
  try {
    const scope = cleaningScope(res);
    if (!scope) return;
    const stay = await ownStay(scope, req.params.stayId);
    if (!stay) {
      res.status(404).json({ error: "Cleaning not found" });
      return;
    }
    const cleanedBy = cleanShortText((req.body as { cleanedBy?: unknown } | undefined)?.cleanedBy);
    await db.update(rentalStaysTable).set({ cleanedAt: sql`now()`, cleanedBy, updatedAt: sql`now()` })
      .where(eq(rentalStaysTable.id, stay.id));
    res.json({ ok: true });
  } catch (err) {
    fail(res, err, "Failed to mark rental cleaning done", req.log.error.bind(req.log));
  }
});

/** Undo a mistaken "done". */
router.delete("/rentals/cleanings/:stayId/done", async (req, res) => {
  try {
    const scope = cleaningScope(res);
    if (!scope) return;
    const stay = await ownStay(scope, req.params.stayId);
    if (!stay) {
      res.status(404).json({ error: "Cleaning not found" });
      return;
    }
    await db.update(rentalStaysTable).set({ cleanedAt: null, cleanedBy: null, updatedAt: sql`now()` })
      .where(eq(rentalStaysTable.id, stay.id));
    res.json({ ok: true });
  } catch (err) {
    fail(res, err, "Failed to undo rental cleaning", req.log.error.bind(req.log));
  }
});

router.put("/rentals/cleanings/:stayId/checklist", async (req, res) => {
  try {
    const scope = cleaningScope(res);
    if (!scope) return;
    const stay = await ownStay(scope, req.params.stayId);
    if (!stay) {
      res.status(404).json({ error: "Cleaning not found" });
      return;
    }
    const body = (req.body ?? {}) as { item?: unknown; done?: unknown };
    const settings = await rentalSettings(stay.propertyId);
    const item = typeof body.item === "string" ? settings.checklist.find(entry => entry === body.item) : undefined;
    if (!item || typeof body.done !== "boolean") {
      res.status(400).json({ error: "That isn't on this property's checklist." });
      return;
    }
    const done = body.done;
    // Locked, so two quick taps on different items can't undo each other.
    const next = await db.transaction(async tx => {
      const [row] = await tx.select({ checklistDone: rentalStaysTable.checklistDone }).from(rentalStaysTable)
        .where(eq(rentalStaysTable.id, stay.id)).for("update");
      const current = Array.isArray(row?.checklistDone) ? row.checklistDone : [];
      // Only items still on the checklist are kept.
      const list = settings.checklist.filter(entry => entry === item ? done : current.includes(entry));
      await tx.update(rentalStaysTable).set({ checklistDone: list, updatedAt: sql`now()` }).where(eq(rentalStaysTable.id, stay.id));
      return list;
    });
    res.json({ ok: true, checklistDone: next });
  } catch (err) {
    fail(res, err, "Failed to update rental checklist", req.log.error.bind(req.log));
  }
});

export default router;
