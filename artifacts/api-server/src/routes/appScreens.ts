import { Router, type Request, type Response } from "express";
import { getApprovedHouseholdScope } from "../middlewares/requireApprovedHousehold";
import { getWallScreenCalendar } from "../lib/calendarSortingService";
import { getKioskFeedConfig } from "../lib/kioskFeedSettings";
import { listLeagues, loadKioskFantasy } from "../lib/espnFantasyLeagues";

// The signed-in app's versions of the wall screen's Calendar tab and Kids → Teams,
// so the app offers what the screen does. Mounted after requireApprovedHousehold,
// for family accounts (not cleaners). Read-only: they show what the wall
// screen shows, through the same server code, and change nothing. The app
// never calls /api/kiosk/*.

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
 * The household's calendars, as the wall screen's Calendar tab gets them
 * (this week from Monday and the next, work events left out when Settings
 * says "family events only"). Calendar addresses are never sent.
 */
router.get("/app/calendar", async (req: Request, res: Response) => {
  const scope = familyScope(res);
  if (!scope) return;
  try {
    const feeds = await getKioskFeedConfig(scope.householdId);
    const sources = feeds.calendars;
    res.set("Cache-Control", "no-store");
    if (sources.length === 0) {
      res.json({ configured: false, events: [], failedCalendars: [], pending: [] });
      return;
    }
    // ?range=months: the month view's longer window (this month and the next two), no new AI calls.
    const months = req.query.range === "months";
    const calendar = await getWallScreenCalendar(scope.householdId, sources, undefined, undefined, months ? "months" : "screen")
      .catch(() => ({ events: [], errors: sources.map(source => source.label), pending: [] as string[] }));
    res.json({ configured: true, events: calendar.events, failedCalendars: calendar.errors, pending: calendar.pending });
  } catch (err) {
    req.log.error({ err }, "Failed to load the calendar for the app");
    res.status(500).json({ error: "Internal server error" });
  }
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
