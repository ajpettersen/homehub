import { Router, type Response } from "express";
import { db, kioskDeparturesTable, kioskSchoolRotationTable } from "@workspace/db";
import { eq } from "drizzle-orm";
import { getApprovedHouseholdScope } from "../middlewares/requireApprovedHousehold";
import { normalizeCalendarUrl } from "../lib/kioskFeeds";
import { addMaintenanceDays, dateInMaintenanceTimeZone, resolveMaintenanceTimeZone } from "../lib/maintenanceDates";
import { followsSchool } from "../lib/departures";
import { ROTATION_DAYS, schoolDayRanges, schoolDaysFrom, type SchoolMark } from "../lib/schoolCalendar";
import { getRotationAnchor, hasSchool, offDaysOf, rotationFor, saveRotationAnchor } from "../lib/schoolRotation";
import {
  MAX_SCHOOL_CALENDARS, fetchSchoolMarks, loadSchoolCalendar, getSchoolCalendarSettings, newCalendarId, problemOf, saveDepartureRule,
  saveSchoolCalendars, schoolCalendarFailure, storedMarks, type SchoolCalendarProblem,
} from "../lib/schoolCalendars";

/**
 * Settings → Calendar & weather → School calendar (household admins only).
 * The links are never sent back: Settings sees a name, the link's host, when
 * it was last read and what HomeHub understood (dates and kinds).
 */
const router = Router();

const PROBLEM_MESSAGES: Record<SchoolCalendarProblem, string> = {
  web_page: "That link opens a web page, not a calendar. On the school's calendar page, look for \"Subscribe\", \"iCal\", \"Export\" or \"Add to calendar\" and copy that link instead (it usually ends in .ics or starts with webcal://).",
  not_ical: "That link isn't a calendar HomeHub can read. Copy the school calendar's iCal or \"Subscribe\" link (it usually ends in .ics or starts with webcal://).",
  not_found: "The school's calendar site says that link doesn't exist. Copy the Subscribe or iCal link again.",
  denied: "The school's calendar site refused HomeHub. Use the calendar's public Subscribe or iCal link.",
  too_large: "That calendar is too big to read (over 15 MB).",
  timeout: "The school's calendar site took too long to answer. Try again in a minute.",
  blocked: "HomeHub won't open that link. Use the calendar's public https or webcal:// link.",
  unreachable: "HomeHub couldn't reach the school's calendar site. Check the link and try again.",
  failed: "Couldn't read that calendar. Check you copied the whole link.",
};

const PREVIEW_DAYS = 366;
const MAX_PREVIEW_RANGES = 60;

function requireWallScreenAdmin(res: Response) {
  const scope = getApprovedHouseholdScope(res);
  if (scope.role !== "family" || !scope.isAdmin) {
    res.status(403).json({ error: "Only a household admin can change the wall screen." });
    return null;
  }
  return scope;
}

function hostOf(url: string): string {
  try { return new URL(url).hostname; } catch { return "calendar"; }
}

function preview(marks: SchoolMark[], timeZone: string) {
  const today = dateInMaintenanceTimeZone(timeZone);
  return schoolDayRanges(schoolDaysFrom(marks, timeZone, today, addMaintenanceDays(today, PREVIEW_DAYS))).slice(0, MAX_PREVIEW_RANGES);
}

async function householdDepartures(householdId: number) {
  return db.select({ id: kioskDeparturesTable.id, name: kioskDeparturesTable.name }).from(kioskDeparturesTable)
    .where(eq(kioskDeparturesTable.householdId, householdId)).orderBy(kioskDeparturesTable.time)
    .catch((): Array<{ id: number; name: string }> => []); // before migration 0092
}

/** GET /api/household/school-calendars?timezone= — the school calendars (never their links) and what they say. */
router.get("/household/school-calendars", async (req, res) => {
  try {
    const scope = requireWallScreenAdmin(res);
    if (!scope) return;
    const timeZone = resolveMaintenanceTimeZone(req.query.timezone) ?? "UTC";
    const [settings, departures] = await Promise.all([getSchoolCalendarSettings(scope.householdId), householdDepartures(scope.householdId)]);
    const stored = storedMarks(settings);
    res.set("Cache-Control", "no-store");
    res.json({
      ready: settings.ready,
      maxCalendars: MAX_SCHOOL_CALENDARS,
      calendars: settings.calendars.map(source => {
        const copy = stored.get(source.id) ?? null;
        const failure = schoolCalendarFailure(source.url);
        return {
          id: source.id,
          label: source.label,
          host: hostOf(source.url),
          readAt: copy?.at ?? null,
          problem: failure ? PROBLEM_MESSAGES[failure.problem] : null,
          days: copy ? preview(copy.marks, timeZone) : null,
          // How many rotation days ("Day 3") it names in the next few weeks: Settings says the calendar carries them.
          rotationDays: copy ? copy.marks.filter(mark => mark.kind === "rotation").length : 0,
        };
      }),
      departures: departures.map(departure => ({
        id: departure.id,
        name: departure.name,
        follows: followsSchool(departure, settings.departureRules),
        byName: typeof settings.departureRules[String(departure.id)] !== "boolean",
      })),
    });
  } catch (err) {
    req.log.error({ errName: (err as Error)?.name }, "Failed to load school calendars");
    res.status(500).json({ error: "Internal server error" });
  }
});

/** POST /api/household/school-calendars {label, url, timezone} — add one after reading it once. */
router.post("/household/school-calendars", async (req, res) => {
  try {
    const scope = requireWallScreenAdmin(res);
    if (!scope) return;
    const label = typeof req.body?.label === "string" ? req.body.label.replace(/\s+/g, " ").trim().slice(0, 40) : "";
    const url = normalizeCalendarUrl(req.body?.url);
    if (!label) {
      res.status(400).json({ error: "Give it a name, like Clear Springs or Brody's school." });
      return;
    }
    if (!url) {
      res.status(400).json({ code: "blocked", error: "Paste the school calendar's Subscribe or iCal link (it starts with https:// or webcal://)." });
      return;
    }
    const settings = await getSchoolCalendarSettings(scope.householdId);
    if (!settings.ready) {
      res.status(503).json({ error: "School calendars aren't switched on yet (the database needs an update)." });
      return;
    }
    if (settings.calendars.length >= MAX_SCHOOL_CALENDARS) {
      res.status(400).json({ error: `HomeHub reads at most ${MAX_SCHOOL_CALENDARS} school calendars.` });
      return;
    }
    if (settings.calendars.some(source => source.url === url)) {
      res.status(400).json({ error: "That school calendar is already added." });
      return;
    }
    let marks: SchoolMark[];
    try {
      marks = await fetchSchoolMarks(url, { fresh: true });
    } catch (err) {
      const problem = problemOf(err);
      // Only the kind of problem is logged, never the link.
      req.log.warn({ problem }, "School calendar couldn't be read");
      res.status(400).json({ code: problem, error: PROBLEM_MESSAGES[problem] });
      return;
    }
    const id = newCalendarId();
    await saveSchoolCalendars(scope.householdId, [...settings.calendars, { id, label, url }], {
      ...settings.copies,
      [id]: { at: new Date().toISOString(), marks },
    });
    const timeZone = resolveMaintenanceTimeZone(req.body?.timezone) ?? "UTC";
    const days = preview(marks, timeZone);
    req.log.info({ marks: marks.length, ranges: days.length }, "School calendar added");
    res.status(201).json({ ok: true, days, rotationDays: marks.filter(mark => mark.kind === "rotation").length });
  } catch (err) {
    req.log.error({ errName: (err as Error)?.name, code: (err as { code?: string })?.code }, "Failed to add a school calendar");
    res.status(500).json({ error: "Internal server error" });
  }
});

/** DELETE /api/household/school-calendars/:id */
router.delete("/household/school-calendars/:id", async (req, res) => {
  try {
    const scope = requireWallScreenAdmin(res);
    if (!scope) return;
    const settings = await getSchoolCalendarSettings(scope.householdId);
    const kept = settings.calendars.filter(source => source.id !== req.params.id);
    if (kept.length === settings.calendars.length) {
      res.status(404).json({ error: "That school calendar isn't there anymore." });
      return;
    }
    await saveSchoolCalendars(scope.householdId, kept, settings.copies);
    res.json({ ok: true });
  } catch (err) {
    req.log.error({ errName: (err as Error)?.name, code: (err as { code?: string })?.code }, "Failed to remove a school calendar");
    res.status(500).json({ error: "Internal server error" });
  }
});

/** PUT /api/household/school-calendars/departures/:id {follows} — whether that countdown skips days with no school. */
router.put("/household/school-calendars/departures/:id", async (req, res) => {
  try {
    const scope = requireWallScreenAdmin(res);
    if (!scope) return;
    const id = Number(req.params.id);
    const follows = req.body?.follows;
    if (!Number.isInteger(id) || id <= 0 || typeof follows !== "boolean") {
      res.status(400).json({ error: "Send { follows: true or false }." });
      return;
    }
    const departures = await householdDepartures(scope.householdId);
    if (!departures.some(departure => departure.id === id)) {
      res.status(404).json({ error: "That departure isn't there anymore." });
      return;
    }
    await saveDepartureRule(scope.householdId, id, follows);
    res.json({ ok: true });
  } catch (err) {
    req.log.error({ errName: (err as Error)?.name, code: (err as { code?: string })?.code }, "Failed to save a school departure rule");
    res.status(500).json({ error: "Internal server error" });
  }
});

/**
 * GET /api/household/school-rotation?timezone= — today's rotation day (1–6) and where it comes from, and the
 * parent's "today is Day N" anchor if one is set (lib/schoolRotation.ts).
 */
router.get("/household/school-rotation", async (req, res) => {
  try {
    const scope = requireWallScreenAdmin(res);
    if (!scope) return;
    const timeZone = resolveMaintenanceTimeZone(req.query.timezone) ?? "UTC";
    const today = dateInMaintenanceTimeZone(timeZone);
    let ready = true;
    const anchor = await getRotationAnchor(scope.householdId);
    // getRotationAnchor reads a missing table as "none": check the table exists for Settings' Save button.
    await db.select({ day: kioskSchoolRotationTable.anchorDay }).from(kioskSchoolRotationTable).limit(0).catch(() => { ready = false; });
    const from = anchor && anchor.date < today ? anchor.date : today;
    const calendar = await loadSchoolCalendar(scope.householdId, timeZone, from, today, 0);
    const found = rotationFor(today, { calendar: calendar.rotation, anchor, offDays: offDaysOf(calendar.days) });
    res.set("Cache-Control", "no-store");
    res.json({ ready, cycle: ROTATION_DAYS, today: found, anchor });
  } catch (err) {
    req.log.error({ errName: (err as Error)?.name }, "Failed to load the rotation day");
    res.status(500).json({ error: "Internal server error" });
  }
});

/** PUT /api/household/school-rotation {day: 1–6 | null, timezone} — "today is Day N" (null clears it). */
router.put("/household/school-rotation", async (req, res) => {
  try {
    const scope = requireWallScreenAdmin(res);
    if (!scope) return;
    const timeZone = resolveMaintenanceTimeZone(req.body?.timezone);
    if (!timeZone) {
      res.status(400).json({ error: "Invalid timezone" });
      return;
    }
    const day = req.body?.day;
    if (day !== null && !(Number.isInteger(day) && day >= 1 && day <= ROTATION_DAYS)) {
      res.status(400).json({ error: `Pick a day from 1 to ${ROTATION_DAYS}.` });
      return;
    }
    const today = dateInMaintenanceTimeZone(timeZone);
    if (day !== null) {
      const calendar = await loadSchoolCalendar(scope.householdId, timeZone, today, today, 0);
      if (!hasSchool(today, offDaysOf(calendar.days))) {
        res.status(400).json({ error: "Set it on a school day: HomeHub counts on from today." });
        return;
      }
    }
    try {
      await saveRotationAnchor(scope.householdId, day === null ? null : { date: today, day });
    } catch (err) {
      const code = (err as { code?: string })?.code ?? (err as { cause?: { code?: string } })?.cause?.code;
      if (code === "42P01") {
        res.status(503).json({ error: "The rotation day isn't switched on yet (the database needs an update)." });
        return;
      }
      throw err;
    }
    res.json({ ok: true });
  } catch (err) {
    req.log.error({ errName: (err as Error)?.name, code: (err as { code?: string })?.code }, "Failed to save the rotation day");
    res.status(500).json({ error: "Internal server error" });
  }
});

export default router;
