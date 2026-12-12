import { Router } from "express";
import { getKioskScope, requireKioskPairing } from "../lib/kioskAccess";
import { loadKioskFantasy } from "../lib/espnFantasyLeagues";

// The kids' ESPN fantasy teams on the wall screen. Read-only: there is no
// route here (or anywhere) that changes a lineup or a league, and the screen
// never sees an ESPN login or the league's other owners. ESPN problems come
// back as a per-team `problem`, never as an error that blanks the screen.

const router = Router();

router.get("/kiosk/fantasy", requireKioskPairing, async (req, res) => {
  try {
    const scope = getKioskScope(res);
    const teams = await loadKioskFantasy(scope.householdId);
    res.set("Cache-Control", "no-store");
    res.json({
      configured: teams.length > 0,
      teams: teams.map(entry => ({
        key: entry.key,
        sport: entry.sport,
        memberName: entry.memberName,
        color: entry.color,
        initials: entry.initials,
        leagueName: entry.leagueName,
        problem: entry.problem,
        stale: entry.stale,
        seasonOver: entry.seasonOver,
        out: entry.view?.out ?? false,
        // "points", "categories" or "roto", and which season the standings are from (last season's in the off-season).
        scoring: entry.view?.scoring ?? "points",
        season: entry.view?.season ?? null,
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
    // Before migration 0052 runs the tables don't exist: the screen just has no Teams section in Kids.
    req.log.warn({ errName: (err as Error)?.name, errCode: (err as { code?: string })?.code }, "Couldn't load fantasy teams for the wall screen");
    res.json({ configured: false, teams: [] });
  }
});

export default router;
