import { Router, type Response } from "express";
import { db, familyMembersTable } from "@workspace/db";
import { eq } from "drizzle-orm";
import { getApprovedHouseholdScope } from "../middlewares/requireApprovedHousehold";
import {
  SPORT_NAMES,
  SUPPORTED_SPORTS,
  getLeagueSnapshot,
  normalizeEspnLogin,
  parseLeagueLink,
  problemMessage,
  type EspnLogin,
} from "../lib/espnFantasy";
import {
  MAX_PICKS_PER_LEAGUE,
  addLeague,
  deleteLeague,
  fetchStoredLeague,
  findLeague,
  listLeagues,
  openLogin,
  savePicks,
  setLeagueLogin,
} from "../lib/espnFantasyLeagues";

// Settings → Fantasy teams (Wall screen group). Mounted after
// requireApprovedHousehold, and every route is household-admin only: it shows
// other league members' team and owner names, and it can store a private
// league's ESPN login. That login (espn_s2 + SWID) is write-only: it is
// encrypted before saving and no response ever includes it, not even masked.
// Request bodies here are never logged.

const router = Router();

function requireWallScreenAdmin(res: Response) {
  const scope = getApprovedHouseholdScope(res);
  if (scope.role !== "family" || !scope.isAdmin) {
    res.status(403).json({ error: "Only a household admin can change the wall screen." });
    return null;
  }
  return scope;
}

function leagueRowId(raw: unknown): number | null {
  const id = Number(raw);
  return Number.isInteger(id) && id > 0 ? id : null;
}

/** Login fields are optional; both or neither. */
function loginFrom(body: unknown): EspnLogin | null | { error: string } {
  const espnS2 = (body as { espnS2?: unknown } | undefined)?.espnS2;
  const swid = (body as { swid?: unknown } | undefined)?.swid;
  const blank = (value: unknown) => value === undefined || value === null || (typeof value === "string" && value.trim() === "");
  if (blank(espnS2) && blank(swid)) return null;
  return normalizeEspnLogin(espnS2, swid);
}

router.get("/fantasy/leagues", async (req, res) => {
  try {
    const scope = requireWallScreenAdmin(res);
    if (!scope) return;
    const [leagues, members] = await Promise.all([
      listLeagues(scope.householdId),
      db.select({ id: familyMembersTable.id, name: familyMembersTable.name, role: familyMembersTable.role, color: familyMembersTable.color })
        .from(familyMembersTable).where(eq(familyMembersTable.householdId, scope.householdId)),
    ]);
    const results = await Promise.all(leagues.map(league => fetchStoredLeague(league)));
    res.json({
      members: members.filter(member => member.role !== "pet").sort((a, b) => a.name.localeCompare(b.name)),
      leagues: leagues.map((league, index) => {
        const result = results[index];
        return {
          id: league.id,
          sport: league.sport,
          sportName: SPORT_NAMES[league.sport],
          leagueId: league.leagueId,
          name: result.snapshot?.leagueName ?? league.name,
          season: result.snapshot?.season ?? null,
          // Only whether a login is saved. The login itself never leaves the server.
          hasLogin: league.hasLogin,
          problem: result.problem,
          problemMessage: result.problem ? problemMessage(result.problem) : null,
          teams: (result.snapshot?.teams ?? []).map(team => ({ id: team.id, name: team.name, abbrev: team.abbrev, owners: team.owners })),
          picks: league.picks,
        };
      }),
    });
  } catch (err) {
    req.log.error({ err }, "Failed to load fantasy leagues");
    res.status(500).json({ error: "Internal server error" });
  }
});

/** POST /api/fantasy/leagues {link, espnS2?, swid?} — follow a league. ESPN must answer for it first. */
router.post("/fantasy/leagues", async (req, res) => {
  try {
    const scope = requireWallScreenAdmin(res);
    if (!scope) return;
    const link = parseLeagueLink(req.body?.link);
    if ("error" in link) {
      res.status(400).json({ error: link.error });
      return;
    }
    if (!SUPPORTED_SPORTS.includes(link.sport)) {
      res.status(422).json({ error: `Only football leagues work on the wall screen so far, and that's a ${SPORT_NAMES[link.sport]} league.` });
      return;
    }
    const login = loginFrom(req.body);
    if (login && "error" in login) {
      res.status(400).json({ error: login.error, problem: "login_format" });
      return;
    }
    const result = await getLeagueSnapshot({ sport: link.sport, leagueId: link.leagueId, login, fresh: true });
    if (!result.snapshot || result.stale) {
      const problem = result.problem ?? "unavailable";
      res.status(problem === "unavailable" ? 502 : 422).json({ error: problemMessage(problem), problem });
      return;
    }
    const added = await addLeague(scope.householdId, {
      sport: link.sport,
      leagueId: link.leagueId,
      name: result.snapshot.leagueName,
      login,
      addedBy: scope.clerkId,
    });
    if (added === "exists") {
      res.status(409).json({ error: "That league is already on the wall screen." });
      return;
    }
    if (added === "too_many") {
      res.status(422).json({ error: "That's the most leagues the wall screen can follow. Remove one first." });
      return;
    }
    res.status(201).json({ id: added, suggestedTeamId: link.teamId });
  } catch (err) {
    req.log.error({ err }, "Failed to add a fantasy league");
    res.status(500).json({ error: "Internal server error" });
  }
});

/** PUT /api/fantasy/leagues/:id/login {espnS2, swid} — save a private league's login, after ESPN accepts it. */
router.put("/fantasy/leagues/:id/login", async (req, res) => {
  try {
    const scope = requireWallScreenAdmin(res);
    if (!scope) return;
    const id = leagueRowId(req.params.id);
    const league = id ? await findLeague(scope.householdId, id) : null;
    if (!id || !league) {
      res.status(404).json({ error: "That league isn't on the wall screen." });
      return;
    }
    const login = loginFrom(req.body);
    if (!login || "error" in login) {
      res.status(400).json({ error: login?.error ?? "Paste both espn_s2 and SWID.", problem: "login_format" });
      return;
    }
    const result = await getLeagueSnapshot({ sport: league.sport, leagueId: league.leagueId, login, fresh: true });
    if (!result.snapshot || result.stale) {
      const problem = result.problem ?? "unavailable";
      res.status(problem === "unavailable" ? 502 : 422).json({ error: problemMessage(problem), problem });
      return;
    }
    await setLeagueLogin(scope.householdId, id, login, result.snapshot.leagueName);
    res.json({ ok: true });
  } catch (err) {
    req.log.error({ err }, "Failed to save an ESPN login");
    res.status(500).json({ error: "Internal server error" });
  }
});

/** DELETE /api/fantasy/leagues/:id/login — forget a private league's login (e.g. after making the league public). */
router.delete("/fantasy/leagues/:id/login", async (req, res) => {
  try {
    const scope = requireWallScreenAdmin(res);
    if (!scope) return;
    const id = leagueRowId(req.params.id);
    if (!id || !(await setLeagueLogin(scope.householdId, id, null))) {
      res.status(404).json({ error: "That league isn't on the wall screen." });
      return;
    }
    res.json({ ok: true });
  } catch (err) {
    req.log.error({ err }, "Failed to remove an ESPN login");
    res.status(500).json({ error: "Internal server error" });
  }
});

/** PUT /api/fantasy/leagues/:id/picks {picks: [{familyMemberId, teamId}]} — which team is whose. */
router.put("/fantasy/leagues/:id/picks", async (req, res) => {
  try {
    const scope = requireWallScreenAdmin(res);
    if (!scope) return;
    const id = leagueRowId(req.params.id);
    const league = id ? await findLeague(scope.householdId, id) : null;
    if (!id || !league) {
      res.status(404).json({ error: "That league isn't on the wall screen." });
      return;
    }
    const raw = req.body?.picks;
    if (!Array.isArray(raw) || raw.length > MAX_PICKS_PER_LEAGUE) {
      res.status(400).json({ error: "Send { picks: [{ familyMemberId, teamId }] }." });
      return;
    }
    const picks = raw.map(pick => ({ familyMemberId: Number(pick?.familyMemberId), teamId: Number(pick?.teamId) }));
    if (picks.some(pick => !Number.isInteger(pick.familyMemberId) || !Number.isInteger(pick.teamId))) {
      res.status(400).json({ error: "Send { picks: [{ familyMemberId, teamId }] }." });
      return;
    }
    if (new Set(picks.map(pick => pick.familyMemberId)).size !== picks.length) {
      res.status(400).json({ error: "Each person can have one team per league." });
      return;
    }
    const members = await db.select({ id: familyMembersTable.id, role: familyMembersTable.role })
      .from(familyMembersTable).where(eq(familyMembersTable.householdId, scope.householdId));
    const allowed = new Set(members.filter(member => member.role !== "pet").map(member => member.id));
    if (picks.some(pick => !allowed.has(pick.familyMemberId))) {
      res.status(400).json({ error: "That person isn't in your family." });
      return;
    }
    let login: EspnLogin | null = null;
    try { login = openLogin(league.sealedLogin); } catch { login = null; }
    const result = await getLeagueSnapshot({ sport: league.sport, leagueId: league.leagueId, login });
    if (!result.snapshot) {
      const problem = result.problem ?? "unavailable";
      res.status(problem === "unavailable" ? 502 : 422).json({ error: problemMessage(problem), problem });
      return;
    }
    const teams = new Map(result.snapshot.teams.map(team => [team.id, team]));
    if (picks.some(pick => !teams.has(pick.teamId))) {
      res.status(400).json({ error: "That team isn't in this league." });
      return;
    }
    await savePicks(scope.householdId, id, picks.map(pick => ({ ...pick, teamName: teams.get(pick.teamId)!.name })), result.snapshot.leagueName);
    res.json({ ok: true });
  } catch (err) {
    req.log.error({ err }, "Failed to save fantasy team picks");
    res.status(500).json({ error: "Internal server error" });
  }
});

router.delete("/fantasy/leagues/:id", async (req, res) => {
  try {
    const scope = requireWallScreenAdmin(res);
    if (!scope) return;
    const id = leagueRowId(req.params.id);
    if (!id || !(await deleteLeague(scope.householdId, id))) {
      res.status(404).json({ error: "That league isn't on the wall screen." });
      return;
    }
    res.json({ ok: true });
  } catch (err) {
    req.log.error({ err }, "Failed to remove a fantasy league");
    res.status(500).json({ error: "Internal server error" });
  }
});

export default router;
