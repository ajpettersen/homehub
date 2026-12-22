import { Router } from "express";
import { getApprovedHouseholdScope, requireApprovedLinkedAdult } from "../middlewares/requireApprovedHousehold";
import { HomeTodayNotReady, childOfHousehold, homeTodayKids, setHomeToday } from "../lib/kidHomeToday";
import { homeTodayDate, namedTimeZone, parseHomeTodayChange, parseMemberId } from "../lib/kidHomeTodayRules";
import { loadSchoolCalendar } from "../lib/schoolCalendars";
import { schoolDayOn } from "../lib/schoolCalendar";
import { recordForAccount } from "../lib/householdActivity";

// "Home today" (Kids, and Calendar → Leaving): a parent marks one kid as
// staying home from school today. For that kid, that day, the wall screen
// drops their school morning, bus countdown and Home's chore nag (see
// lib/kidHomeTodayRules.ts). Family accounts read it; only a parent (an
// approved adult linked to a parent record) or Harper's key changes it, and
// only for today on the caller's clock: `timezone` is required, since a
// missing one would be UTC, already tomorrow on a US evening.
//
// Never under /api/kiosk, and never from voice: Homie only reads it.

const router = Router();

const NOT_READY = { error: "Home today needs a database update first (migration 0142).", code: "not_ready" };

async function schoolToday(householdId: number, timeZone: string, today: string): Promise<boolean> {
  const calendar = await loadSchoolCalendar(householdId, timeZone, today, today).catch(() => ({ days: null }));
  return schoolDayOn(calendar.days, today).school;
}

async function json(householdId: number, timeZone: string, today: string, canEdit: boolean) {
  const [{ kids, ready }, schoolDay] = await Promise.all([
    homeTodayKids(householdId, today),
    schoolToday(householdId, timeZone, today),
  ]);
  return {
    today,
    schoolDay,
    kids: kids.map(kid => ({ id: String(kid.id), name: kid.name, color: kid.color, home: kid.home })),
    canEdit,
    ready,
  };
}

router.get("/home-today", async (req, res) => {
  try {
    const scope = getApprovedHouseholdScope(res);
    if (scope.role !== "family") {
      res.status(403).json({ error: "Only family accounts can see this." });
      return;
    }
    const timeZone = namedTimeZone(req.query.timezone);
    if (!timeZone) {
      res.status(400).json({ error: "Send the household's own timezone (an IANA place name like America/Chicago; not UTC or an offset)." });
      return;
    }
    res.set("Cache-Control", "no-store");
    res.json(await json(scope.householdId, timeZone, homeTodayDate(timeZone), scope.linkedFamilyMemberId !== null));
  } catch (err) {
    req.log.error({ errName: (err as Error)?.name }, "Failed to read Home today");
    res.status(500).json({ error: "Internal server error" });
  }
});

router.put("/home-today/:memberId", async (req, res) => {
  try {
    const scope = requireApprovedLinkedAdult(res);
    if (!scope) return;
    const memberId = parseMemberId(req.params.memberId);
    if (!memberId) {
      res.status(400).json({ error: "Invalid member id" });
      return;
    }
    const timeZone = namedTimeZone(req.body?.timezone);
    if (!timeZone) {
      res.status(400).json({ error: "Send the household's own timezone (an IANA place name like America/Chicago; not UTC or an offset)." });
      return;
    }
    const change = parseHomeTodayChange(req.body);
    if (!change) {
      res.status(400).json({ error: "Send home: true or false." });
      return;
    }
    const kid = await childOfHousehold(scope.householdId, memberId);
    if (!kid) {
      res.status(404).json({ error: "That kid isn't in your family." });
      return;
    }
    const today = homeTodayDate(timeZone);
    const changed = await setHomeToday(scope.householdId, memberId, today, change.home);
    if (changed) {
      // Adults only (a kid out of school can say the house isn't empty, or is), first name only.
      await recordForAccount(scope, {
        kind: "kid.home_today",
        subjectMemberId: memberId,
        detail: change.home ? "on" : "off",
        groupKey: `${memberId}:${today}:${change.home ? "on" : "off"}`,
      });
    }
    res.json({ ...(await json(scope.householdId, timeZone, today, true)), changed });
  } catch (err) {
    if (err instanceof HomeTodayNotReady) {
      res.status(503).json(NOT_READY);
      return;
    }
    req.log.error({ errName: (err as Error)?.name }, "Failed to change Home today");
    res.status(500).json({ error: "Internal server error" });
  }
});

export default router;
