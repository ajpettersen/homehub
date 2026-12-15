import { Router, type Request, type Response } from "express";
import { db, familyMembersTable } from "@workspace/db";
import { eq } from "drizzle-orm";
import { getApprovedHouseholdScope } from "../middlewares/requireApprovedHousehold";
import {
  EspnError,
  SPORT_NAMES,
  SUPPORTED_SPORTS,
  findAccountLeagues,
  getLeagueSnapshot,
  normalizeEspnLogin,
  parseLeagueLink,
  settingsProblemMessage,
  type EspnFailure,
  type FantasySport,
} from "../lib/espnFantasy";
import {
  MAX_PICKS_PER_LEAGUE,
  addLeague,
  deleteAccount,
  deleteLeague,
  describeAccount,
  fetchLeagueWithAccount,
  findLeague,
  listLeagues,
  loadAccount,
  markAccountNeedsReconnect,
  saveAccount,
  savePicks,
  type StoredLeague,
} from "../lib/espnFantasyLeagues";
import { SlidingWindowLimiter, takeVoiceSlot, type LimitRule } from "../lib/voiceLimits";
import { normalizeSignIn, noteWrongPassword, pauseSignIn, signInPausedFor, signInToEspn } from "../lib/espnSignIn";

// Settings → Fantasy teams (Wall screen group). Mounted after
// requireApprovedHousehold, and every route is household-admin only: it shows
// other league members' team and owner names, and it holds the household's
// ESPN account. That account (espn_s2 + SWID cookies, a full ESPN login) is
// write-only: it is encrypted before saving and no response ever includes
// it, not even masked. Request bodies are never logged, and errors here log
// only their name and code (a database error's message carries the query's
// values, which can include the encrypted login).

const router = Router();

/** Calls that skip the ESPN cache (checking a login, adding or finding leagues). */
/** Saving picks reads the league from ESPN each time: roomier than ESPN_CHECK_LIMITS, since setting up a family takes several saves. */
const PICK_SAVE_LIMITS: LimitRule[] = [
  { limiter: new SlidingWindowLimiter(30, 10 * 60_000), perHousehold: true },
  { limiter: new SlidingWindowLimiter(120, 10 * 60_000), perHousehold: false },
];
const ESPN_CHECK_LIMITS: LimitRule[] = [
  { limiter: new SlidingWindowLimiter(10, 10 * 60_000), perHousehold: true },
  { limiter: new SlidingWindowLimiter(60, 10 * 60_000), perHousehold: false },
];

/**
 * Sign-ins with an ESPN password. Few, so a typo can't turn into a lock on the
 * household's ESPN account, and so HomeHub never looks like a password-guessing bot.
 */
const SIGN_IN_LIMITS: LimitRule[] = [
  { limiter: new SlidingWindowLimiter(5, 60 * 60_000), perHousehold: true },
  { limiter: new SlidingWindowLimiter(30, 60 * 60_000), perHousehold: false },
];

const BROWSER_STEPS = "Use the other way below instead: copy two values from a browser that's signed in to ESPN.";

function requireWallScreenAdmin(res: Response) {
  const scope = getApprovedHouseholdScope(res);
  if (scope.role !== "family" || !scope.isAdmin) {
    res.status(403).json({ error: "Only a household admin can change the wall screen." });
    return null;
  }
  return scope;
}

function failed(req: Request, res: Response, err: unknown, what: string) {
  req.log.error({ errName: (err as Error)?.name, errCode: (err as { code?: string })?.code }, what);
  res.status(500).json({ error: "Internal server error" });
}

/**
 * Logs what ESPN answered for a league: the sport, our problem name, ESPN's
 * status code, which request it was and why it failed. Never the cookies,
 * the league id (it can identify a family's league), or any of ESPN's body.
 */
function logEspnFailure(req: Request, what: string, sport: FantasySport, result: { problem: string | null; failure?: EspnFailure | null }) {
  if (!result.problem && !result.failure) return;
  req.log.warn({
    sport,
    problem: result.problem,
    espnStatus: result.failure?.status ?? null,
    espnStep: result.failure?.step || null,
    espnReason: result.failure?.reason ?? null,
  }, what);
}

function tooMany(res: Response) {
  res.status(429).json({ error: "That's a lot of tries. Wait ten minutes and try again." });
}

function leagueRowId(raw: unknown): number | null {
  const id = Number(raw);
  return Number.isInteger(id) && id > 0 ? id : null;
}

// ── the household's ESPN account ──────────────────────────────────────────────

router.get("/fantasy/account", async (req, res) => {
  try {
    const scope = requireWallScreenAdmin(res);
    if (!scope) return;
    res.json(describeAccount(await loadAccount(scope.householdId)));
  } catch (err) {
    failed(req, res, err, "Failed to load the ESPN account");
  }
});

/** PUT /api/fantasy/account {espnS2, swid} — connect or replace the account, after ESPN accepts it. */
router.put("/fantasy/account", async (req, res) => {
  try {
    const scope = requireWallScreenAdmin(res);
    if (!scope) return;
    const login = normalizeEspnLogin(req.body?.espnS2, req.body?.swid);
    if ("error" in login) {
      res.status(400).json({ error: login.error });
      return;
    }
    if (!takeVoiceSlot(ESPN_CHECK_LIMITS, scope.householdId)) return tooMany(res);
    // Check it with ESPN first: the fan profile lists the account's leagues.
    // If ESPN's fan API is down or changed shape, a saved league can still show a refusal.
    let checked: "ok" | "rejected" | "unknown" = "unknown";
    try {
      await findAccountLeagues(login);
      checked = "ok";
    } catch (err) {
      if (err instanceof EspnError && err.problem === "login_rejected") checked = "rejected";
    }
    if (checked === "unknown") {
      const [league] = await listLeagues(scope.householdId);
      if (league) {
        const result = await getLeagueSnapshot({ sport: league.sport, leagueId: league.leagueId, login, fresh: true });
        logEspnFailure(req, "ESPN league didn't load while checking a pasted account", league.sport, result);
        // A league answering proves nothing (it may be public); only a refusal counts.
        if (result.problem === "login_rejected") checked = "rejected";
      }
    }
    if (checked === "rejected") {
      res.status(422).json({ error: "ESPN didn't accept those values. Copy them again from a browser that's signed in to ESPN." });
      return;
    }
    await saveAccount(scope.householdId, login, scope.clerkId);
    res.json({ ...describeAccount(await loadAccount(scope.householdId)), checked: checked === "ok" });
  } catch (err) {
    failed(req, res, err, "Failed to save the ESPN account");
  }
});

/**
 * POST /api/fantasy/account/sign-in {email, password} — sign in to ESPN once
 * and keep only the two login values it hands back (encrypted). The password
 * is used for this one request to Disney and is never stored or logged. When
 * ESPN wants a captcha or a code, HomeHub doesn't try to get around it: the
 * answer says to use the copy-from-browser steps.
 */
router.post("/fantasy/account/sign-in", async (req, res) => {
  try {
    const scope = requireWallScreenAdmin(res);
    if (!scope) return;
    const typed = normalizeSignIn(req.body?.email, req.body?.password);
    if ("error" in typed) {
      res.status(400).json({ error: typed.error });
      return;
    }
    const paused = signInPausedFor(scope.householdId);
    if (paused > 0) {
      res.status(429).json({ error: `ESPN turned HomeHub's last sign-in away, so it waits before trying again (${paused} more minutes). ${BROWSER_STEPS}`, kind: "paused", useBrowserSteps: true });
      return;
    }
    if (!takeVoiceSlot(SIGN_IN_LIMITS, scope.householdId)) {
      res.status(429).json({ error: "That's a lot of sign-in tries. Wait an hour, or use the other way below.", kind: "too_many", useBrowserSteps: true });
      return;
    }
    const outcome = await signInToEspn(typed.email, typed.password);
    // Only the outcome and Disney's error code names: never the email, password or anything Disney sent back.
    req.log.info({ espnSignIn: outcome.kind, codes: outcome.codes }, "ESPN sign-in");
    switch (outcome.kind) {
      case "wrong_password": {
        const pausedNow = noteWrongPassword(scope.householdId);
        res.status(422).json({
          error: pausedNow
            ? "ESPN says that email or password is wrong. HomeHub will wait an hour before trying again, so ESPN doesn't lock the account. Check the password by signing in on espn.com."
            : "ESPN says that email or password is wrong. Check them by signing in on espn.com, then try again.",
          kind: outcome.kind,
        });
        return;
      }
      case "needs_browser": {
        pauseSignIn(scope.householdId);
        const why = outcome.reason === "code"
          ? "ESPN wants to send a one-time code before it lets HomeHub in, and HomeHub can't take that step."
          : outcome.reason === "captcha"
            ? "ESPN wants to check that a person is signing in, which HomeHub can't do for you."
            : "ESPN didn't let HomeHub sign in this way.";
        res.status(422).json({ error: `${why} ${BROWSER_STEPS}`, kind: outcome.kind, useBrowserSteps: true });
        return;
      }
      case "locked":
        pauseSignIn(scope.householdId);
        res.status(429).json({ error: `ESPN has paused sign-ins for this account for now. Wait an hour and try again. ${BROWSER_STEPS}`, kind: outcome.kind, useBrowserSteps: true });
        return;
      case "unavailable":
        res.status(502).json({ error: "ESPN's sign-in isn't answering right now. Try again in a few minutes.", kind: outcome.kind });
        return;
    }
    // Signed in. Make sure the values work for reading leagues before keeping them.
    let leagues: number | null = null;
    try {
      leagues = (await findAccountLeagues(outcome.login)).length;
    } catch (err) {
      if (err instanceof EspnError && err.problem === "login_rejected") {
        res.status(422).json({ error: `ESPN signed in but then wouldn't let HomeHub read the account's leagues. ${BROWSER_STEPS}`, kind: "needs_browser", useBrowserSteps: true });
        return;
      }
    }
    await saveAccount(scope.householdId, outcome.login, scope.clerkId);
    res.json({ ...describeAccount(await loadAccount(scope.householdId)), checked: leagues !== null, leagues });
  } catch (err) {
    failed(req, res, err, "Failed to sign in to ESPN");
  }
});

/** DELETE /api/fantasy/account — forget the ESPN account (public leagues keep working). */
router.delete("/fantasy/account", async (req, res) => {
  try {
    const scope = requireWallScreenAdmin(res);
    if (!scope) return;
    await deleteAccount(scope.householdId);
    res.json({ ok: true });
  } catch (err) {
    failed(req, res, err, "Failed to remove the ESPN account");
  }
});

/** GET /api/fantasy/account/leagues — the leagues the account is in this season, to add without pasting links. */
router.get("/fantasy/account/leagues", async (req, res) => {
  try {
    const scope = requireWallScreenAdmin(res);
    if (!scope) return;
    const account = await loadAccount(scope.householdId);
    if (!account.login) {
      res.status(409).json({ error: account.needsReconnect ? "Reconnect the ESPN account first." : "Connect an ESPN account first.", needsReconnect: account.needsReconnect });
      return;
    }
    if (!takeVoiceSlot(ESPN_CHECK_LIMITS, scope.householdId)) return tooMany(res);
    const stored = await listLeagues(scope.householdId);
    try {
      const found = await findAccountLeagues(account.login);
      res.json({
        leagues: found.map(league => ({
          ...league,
          sportName: SPORT_NAMES[league.sport],
          supported: SUPPORTED_SPORTS.includes(league.sport),
          added: stored.some(row => row.sport === league.sport && row.leagueId === league.leagueId),
          // Whether this team is already someone's: a followed league can still have the account's other teams to give out.
          picked: league.teamId !== null && stored.some(row => row.sport === league.sport && row.leagueId === league.leagueId
            && row.picks.some(pick => pick.teamId === league.teamId)),
        })),
      });
    } catch (err) {
      const problem = err instanceof EspnError ? err.problem : "unavailable";
      req.log.warn({ problem, espnStatus: err instanceof EspnError ? err.failure.status : null, espnReason: err instanceof EspnError ? err.failure.reason : null }, "ESPN wouldn't list the account's leagues");
      if (problem === "login_rejected") {
        await markAccountNeedsReconnect(scope.householdId);
        res.status(422).json({ error: settingsProblemMessage("login_rejected"), needsReconnect: true });
        return;
      }
      res.status(502).json({ error: "ESPN wouldn't list the account's leagues right now. You can paste a league's link instead." });
    }
  } catch (err) {
    failed(req, res, err, "Failed to find the ESPN account's leagues");
  }
});

// ── leagues ───────────────────────────────────────────────────────────────────

router.get("/fantasy/leagues", async (req, res) => {
  try {
    const scope = requireWallScreenAdmin(res);
    if (!scope) return;
    const [leagues, members, account] = await Promise.all([
      listLeagues(scope.householdId),
      db.select({ id: familyMembersTable.id, name: familyMembersTable.name, role: familyMembersTable.role, color: familyMembersTable.color })
        .from(familyMembersTable).where(eq(familyMembersTable.householdId, scope.householdId)),
      loadAccount(scope.householdId),
    ]);
    const results = await Promise.all(leagues.map(league => fetchLeagueWithAccount(scope.householdId, account, league)));
    results.forEach((result, index) => logEspnFailure(req, "ESPN league didn't load for Settings", leagues[index].sport, result));
    res.json({
      // Only whether an account is connected. The login itself never leaves the server.
      account: describeAccount(account),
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
          problem: result.problem,
          // A private league while the account is refused: the fix is reconnecting it.
          problemMessage: result.problem
            ? settingsProblemMessage(result.problem === "private" && account.needsReconnect ? "login_rejected" : result.problem, result.failure)
            : null,
          teams: (result.snapshot?.teams ?? []).map(team => ({ id: team.id, name: team.name, abbrev: team.abbrev, owners: team.owners })),
          picks: league.picks,
        };
      }),
    });
  } catch (err) {
    failed(req, res, err, "Failed to load fantasy leagues");
  }
});

/**
 * POST /api/fantasy/leagues {link} or {sport, leagueId, teamId?} — follow a league. ESPN must answer for it first.
 * A team (in the link, or `teamId` from "Find my leagues") comes back as `suggestedTeamId`, so Settings asks whose it is.
 */
router.post("/fantasy/leagues", async (req, res) => {
  try {
    const scope = requireWallScreenAdmin(res);
    if (!scope) return;
    let sport: FantasySport;
    let leagueId: string;
    let suggestedTeamId: number | null = null;
    if (req.body?.link !== undefined) {
      const link = parseLeagueLink(req.body.link);
      if ("error" in link) {
        res.status(400).json({ error: link.error });
        return;
      }
      ({ sport, leagueId } = link);
      suggestedTeamId = link.teamId;
    } else {
      const rawSport = req.body?.sport;
      const rawId = String(req.body?.leagueId ?? "");
      if (!(rawSport === "ffl" || rawSport === "fba" || rawSport === "flb") || !/^\d{1,12}$/.test(rawId)) {
        res.status(400).json({ error: "Send { link } or { sport, leagueId }." });
        return;
      }
      sport = rawSport;
      leagueId = rawId;
      const rawTeam = req.body?.teamId;
      if (rawTeam !== undefined && rawTeam !== null) {
        const teamId = Number(rawTeam);
        if (!Number.isInteger(teamId) || teamId < 1 || teamId > 999) {
          res.status(400).json({ error: "Send { link } or { sport, leagueId }." });
          return;
        }
        suggestedTeamId = teamId;
      }
    }
    if (!SUPPORTED_SPORTS.includes(sport)) {
      res.status(422).json({ error: `Football and baseball leagues work on the wall screen so far, and that's a ${SPORT_NAMES[sport]} league.` });
      return;
    }
    // A league that's already here: another of its teams (a second kid in the same league, by
    // link or from "Find my leagues") isn't an error. Settings asks whose team it is and keeps everyone else's.
    const followed = (await listLeagues(scope.householdId)).find(league => league.sport === sport && league.leagueId === leagueId);
    if (followed) {
      if (suggestedTeamId !== null) {
        res.json({ id: followed.id, alreadyAdded: true, suggestedTeamId });
        return;
      }
      res.status(409).json({ error: "That league is already on the wall screen. Pick each person's team in it below." });
      return;
    }
    if (!takeVoiceSlot(ESPN_CHECK_LIMITS, scope.householdId)) return tooMany(res);
    const account = await loadAccount(scope.householdId);
    // Never marks the account: a wrong link to a league it isn't in is the usual reason ESPN says no here.
    const result = await getLeagueSnapshot({ sport, leagueId, login: account.login, fresh: true });
    logEspnFailure(req, "ESPN league didn't load when adding it", sport, result);
    if (!result.snapshot || result.stale) {
      const problem = result.problem === "login_rejected" ? "private" : result.problem ?? "unavailable";
      res.status(problem === "unavailable" ? 502 : 422).json({
        error: settingsProblemMessage(problem, result.failure),
        problem,
        needsAccount: problem === "private" && !account.login,
      });
      return;
    }
    const added = await addLeague(scope.householdId, { sport, leagueId, name: result.snapshot.leagueName, addedBy: scope.clerkId });
    if (added === "exists") {
      res.status(409).json({ error: "That league is already on the wall screen." });
      return;
    }
    if (added === "too_many") {
      res.status(422).json({ error: "That's the most leagues the wall screen can follow. Remove one first." });
      return;
    }
    res.status(201).json({ id: added, suggestedTeamId });
  } catch (err) {
    failed(req, res, err, "Failed to add a fantasy league");
  }
});

type Pick = { familyMemberId: number; teamId: number };

/** Checks every pick against the family and the league's teams on ESPN, then saves them as the league's whole list. */
async function checkAndSavePicks(req: Request, res: Response, householdId: number, league: StoredLeague, picks: Pick[]) {
  if (!takeVoiceSlot(PICK_SAVE_LIMITS, householdId)) return tooMany(res);
  if (new Set(picks.map(pick => pick.familyMemberId)).size !== picks.length) {
    res.status(400).json({ error: "Each person can have one team per league." });
    return;
  }
  const members = await db.select({ id: familyMembersTable.id, role: familyMembersTable.role })
    .from(familyMembersTable).where(eq(familyMembersTable.householdId, householdId));
  const allowed = new Set(members.filter(member => member.role !== "pet").map(member => member.id));
  if (picks.some(pick => !allowed.has(pick.familyMemberId))) {
    res.status(400).json({ error: "That person isn't in your family." });
    return;
  }
  const account = await loadAccount(householdId);
  const result = await fetchLeagueWithAccount(householdId, account, league);
  if (!result.snapshot) {
    logEspnFailure(req, "ESPN league didn't load when saving picks", league.sport, result);
    const problem = result.problem ?? "unavailable";
    res.status(problem === "unavailable" ? 502 : 422).json({ error: settingsProblemMessage(problem, result.failure), problem });
    return;
  }
  const teams = new Map(result.snapshot.teams.map(team => [team.id, team]));
  if (picks.some(pick => !teams.has(pick.teamId))) {
    res.status(400).json({ error: "That team isn't in this league." });
    return;
  }
  await savePicks(householdId, league.id, picks.map(pick => ({ ...pick, teamName: teams.get(pick.teamId)!.name })), result.snapshot.leagueName);
  res.json({ ok: true });
}

/** PUT /api/fantasy/leagues/:id/picks {picks: [{familyMemberId, teamId}]} — which team is whose: the whole list. */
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
    await checkAndSavePicks(req, res, scope.householdId, league, picks);
  } catch (err) {
    failed(req, res, err, "Failed to save fantasy team picks");
  }
});

/**
 * PATCH /api/fantasy/leagues/:id/picks {familyMemberId, teamId} — one person's team
 * (teamId null clears it). Everyone else's picks in the league stay as they are.
 */
router.patch("/fantasy/leagues/:id/picks", async (req, res) => {
  try {
    const scope = requireWallScreenAdmin(res);
    if (!scope) return;
    const id = leagueRowId(req.params.id);
    const league = id ? await findLeague(scope.householdId, id) : null;
    if (!id || !league) {
      res.status(404).json({ error: "That league isn't on the wall screen." });
      return;
    }
    const familyMemberId = Number(req.body?.familyMemberId);
    const teamId = req.body?.teamId === null ? null : Number(req.body?.teamId);
    if (!Number.isInteger(familyMemberId) || (teamId !== null && !Number.isInteger(teamId))) {
      res.status(400).json({ error: "Send { familyMemberId, teamId }." });
      return;
    }
    const others = league.picks.filter(pick => pick.familyMemberId !== familyMemberId)
      .map(pick => ({ familyMemberId: pick.familyMemberId, teamId: pick.teamId }));
    const picks = teamId === null ? others : [...others, { familyMemberId, teamId }];
    if (picks.length > MAX_PICKS_PER_LEAGUE) {
      res.status(422).json({ error: "That's the most people one league can show." });
      return;
    }
    await checkAndSavePicks(req, res, scope.householdId, league, picks);
  } catch (err) {
    failed(req, res, err, "Failed to save a fantasy team pick");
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
    failed(req, res, err, "Failed to remove a fantasy league");
  }
});

export default router;
