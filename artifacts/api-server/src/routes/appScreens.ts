import { Router, type Request, type Response } from "express";
import { getApprovedHouseholdScope } from "../middlewares/requireApprovedHousehold";
import { getAppCalendar, seriesKeysForWhoKeys } from "../lib/calendarSortingService";
import { householdPeople, peopleAssigner } from "../lib/calendarPeopleService";
import { parseWhoChoice } from "../lib/calendarWho";
import type { PropertyAuthorizationScope } from "../lib/propertyAuthorization";
import { calendarsToShow, getKioskFeedConfig } from "../lib/kioskFeedSettings";
import { listLeagues, loadKioskFantasy } from "../lib/espnFantasyLeagues";
import { db, kioskDeparturesTable, mealPlansTable } from "@workspace/db";
import { and, eq, inArray } from "drizzle-orm";
import { addMaintenanceDays, dateInMaintenanceTimeZone, resolveMaintenanceTimeZone } from "../lib/maintenanceDates";
import { departureTimeWithSchool, followsSchool } from "../lib/departures";
import { loadSchoolCalendar } from "../lib/schoolCalendars";
import { schoolDayOn } from "../lib/schoolCalendar";

// The signed-in app's versions of the wall screen's Calendar tab and Kids → Teams,
// so the app offers what the screen does. Mounted after requireApprovedHousehold,
// for family accounts (not cleaners). They show what the wall screen shows,
// through the same server code, and change nothing, except who a calendar
// event is for (PUT /app/calendar/people), the same parent's choice Settings
// makes. The app never calls /api/kiosk/*.

const router = Router();

function familyScope(res: Response) {
  const scope = getApprovedHouseholdScope(res);
  if (scope.role !== "family") {
    res.status(403).json({ error: "Only family members can see this." });
    return null;
  }
  return scope;
}

/** Which of the optional pages this household has: Teams only once a parent picked fantasy teams. */
router.get("/app/features", async (req: Request, res: Response) => {
  const scope = familyScope(res);
  if (!scope) return;
  let teams = false;
  try {
    teams = (await listLeagues(scope.householdId)).some(league => league.picks.length > 0);
  } catch (err) {
    // Before migration 0052 runs the tables don't exist: no Teams page.
    req.log.warn({ errName: (err as Error)?.name, errCode: (err as { code?: string })?.code }, "Couldn't check fantasy leagues for the app");
  }
  res.set("Cache-Control", "no-store");
  res.json({ teams });
});

/**
 * Who may choose who a calendar event is for: a household admin, the same
 * rule as Settings' PUT /household/kiosk-calendar-people/:key.
 */
function canChooseEventPeople(scope: PropertyAuthorizationScope): boolean {
  return scope.role === "family" && scope.isAdmin;
}

/**
 * The household's calendars, as the wall screen's Calendar tab gets them
 * (this week from Monday and the next, work events left out when Settings
 * says "family events only"). Calendar addresses are never sent. For a
 * household admin each event also carries opaque `whoKeys` and
 * `peopleChosen`, and `who` lists the people to pick from (lib/calendarWho.ts).
 */
router.get("/app/calendar", async (req: Request, res: Response) => {
  const scope = familyScope(res);
  if (!scope) return;
  try {
    const feeds = await getKioskFeedConfig(scope.householdId);
    // A game schedule (Settings → "Game schedule") is only for the wall screen's game-time chant.
    const sources = calendarsToShow(feeds.calendars);
    res.set("Cache-Control", "no-store");
    if (sources.length === 0) {
      res.json({ configured: false, events: [], failedCalendars: [], pending: [] });
      return;
    }
    // ?range=months: the month view's longer window (this month and the next two), no new AI calls.
    const months = req.query.range === "months";
    const calendar = await getAppCalendar(scope.householdId, sources, months ? "months" : "screen", canChooseEventPeople(scope))
      .catch(() => ({ events: [], errors: sources.map(source => source.label), pending: [] as string[], who: undefined }));
    res.json({
      configured: true, events: calendar.events, failedCalendars: calendar.errors, pending: calendar.pending,
      ...(calendar.who ? { who: calendar.who } : {}),
    });
  } catch (err) {
    req.log.error({ err }, "Failed to load the calendar for the app");
    res.status(500).json({ error: "Internal server error" });
  }
});

/**
 * PUT /api/app/calendar/people {whoKeys, memberIds} — from the event details
 * sheet: who an event is for, kept as a parent's choice on every copy's series
 * (so it sticks through edits and wins over the AI, exactly like Settings).
 * memberIds: people of the household, [0] for the whole family, [] for
 * nobody in particular, or null to let HomeHub decide again.
 */
router.put("/app/calendar/people", async (req: Request, res: Response) => {
  const scope = familyScope(res);
  if (!scope) return;
  if (!canChooseEventPeople(scope)) {
    res.status(403).json({ error: "Only a household admin can change who an event is for." });
    return;
  }
  const choice = parseWhoChoice(req.body);
  if (!choice.ok) {
    res.status(400).json({ error: choice.error });
    return;
  }
  const { whoKeys, memberIds, family } = choice.value;
  try {
    if (memberIds && !family && memberIds.length > 0) {
      const people = new Set((await householdPeople(scope.householdId)).map(person => person.id));
      if (!memberIds.every(id => people.has(id))) {
        res.status(400).json({ error: "Someone you picked isn't in this household." });
        return;
      }
    }
    const feeds = await getKioskFeedConfig(scope.householdId);
    const seriesKeys = await seriesKeysForWhoKeys(scope.householdId, calendarsToShow(feeds.calendars), whoKeys);
    if (!seriesKeys) {
      res.status(404).json({ error: "That event isn't on the calendar anymore." });
      return;
    }
    // Every copy of the event gets the same choice, so it shows on the event wherever it's merged or not.
    for (const key of seriesKeys) await peopleAssigner.correct(scope.householdId, key, memberIds);
    res.json({ memberIds });
  } catch (err) {
    // Never the event, its title or the people: only what kind of failure.
    req.log.error({ code: (err as { code?: string; cause?: { code?: string } })?.cause?.code ?? (err as { code?: string })?.code ?? (err as Error)?.name },
      "Failed to save who a calendar event is for");
    res.status(500).json({ error: "Internal server error" });
  }
});

// Meal plan weeks start Monday everywhere (CLAUDE.md "Data model gotchas").
function mondayOf(dateOnly: string): string {
  const day = new Date(`${dateOnly}T00:00:00Z`).getUTCDay();
  return addMaintenanceDays(dateOnly, day === 0 ? -6 : 1 - day);
}

/**
 * Home's one line when no calendar is connected: tonight's dinner and today's
 * departures (the bus), the school calendar applied as on the wall screen.
 * Each part fails on its own to nothing.
 */
router.get("/app/today-line", async (req: Request, res: Response) => {
  const scope = familyScope(res);
  if (!scope) return;
  const timeZone = resolveMaintenanceTimeZone(req.query.timezone);
  if (!timeZone) {
    res.status(400).json({ error: "Invalid timezone" });
    return;
  }
  const today = dateInMaintenanceTimeZone(timeZone);
  const dayOfWeek = new Date(`${today}T00:00:00Z`).getUTCDay();
  const [dinner, departures] = await Promise.all([
    scope.propertyIds.length === 0 ? Promise.resolve(null) : db.select({ meal: mealPlansTable.meal }).from(mealPlansTable).where(and(
      inArray(mealPlansTable.propertyId, scope.propertyIds),
      eq(mealPlansTable.weekStart, mondayOf(today)),
      eq(mealPlansTable.dayOfWeek, dayOfWeek),
      eq(mealPlansTable.mealType, "dinner"),
    )).orderBy(mealPlansTable.id).limit(1).then(rows => rows[0]?.meal ?? null)
      .catch(err => { req.log.warn({ errName: (err as Error)?.name }, "Couldn't read tonight's dinner"); return null; }),
    db.select().from(kioskDeparturesTable).where(and(eq(kioskDeparturesTable.householdId, scope.householdId), eq(kioskDeparturesTable.enabled, true)))
      .then(async rows => {
        if (rows.length === 0) return [];
        const school = await loadSchoolCalendar(scope.householdId, timeZone, today, today).catch(() => ({ days: null, departureRules: {} as Record<string, boolean> }));
        const schoolToday = school.days ? schoolDayOn(school.days, today).day : null;
        return rows.flatMap(row => {
          const time = departureTimeWithSchool(row, today, schoolToday, followsSchool(row, school.departureRules));
          return time ? [{ name: row.name, time }] : [];
        }).sort((a, b) => a.time.localeCompare(b.time)).slice(0, 5);
      })
      .catch(err => { req.log.warn({ errName: (err as Error)?.name }, "Couldn't read today's departures"); return []; }),
  ]);
  res.set("Cache-Control", "no-store");
  res.json({ today, dinner, departures });
});

/** The kids' fantasy teams, as the wall screen's Kids → Teams section shows them. */
router.get("/app/teams", async (req: Request, res: Response) => {
  const scope = familyScope(res);
  if (!scope) return;
  try {
    const teams = await loadKioskFantasy(scope.householdId);
    res.set("Cache-Control", "no-store");
    res.json({
      configured: teams.length > 0,
      teams: teams.map(entry => ({
        key: entry.key,
        memberName: entry.memberName,
        color: entry.color,
        initials: entry.initials,
        leagueName: entry.leagueName,
        problem: entry.problem,
        stale: entry.stale,
        seasonOver: entry.seasonOver,
        updatedAt: entry.updatedAt,
        team: entry.view ? {
          name: entry.view.team.name,
          abbrev: entry.view.team.abbrev,
          wins: entry.view.team.wins,
          losses: entry.view.team.losses,
          ties: entry.view.team.ties,
          standing: entry.view.team.standing,
          teamCount: entry.view.teamCount,
        } : null,
        matchup: entry.view?.matchup ?? null,
      })),
    });
  } catch (err) {
    req.log.warn({ errName: (err as Error)?.name, errCode: (err as { code?: string })?.code }, "Couldn't load fantasy teams for the app");
    res.json({ configured: false, teams: [] });
  }
});

export default router;
