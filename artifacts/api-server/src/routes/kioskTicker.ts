import { Router } from "express";

import { isTickerLeague, parseTickerSettings, TICKER_LEAGUES } from "../lib/kioskTicker";
import { forgetTicker } from "../lib/kioskTickerFeed";
import { TickerNeedsMigration, getTickerSettings, saveTickerSettings } from "../lib/kioskTickerSettings";
import { FIXED_VERSE_HOURS } from "../lib/wallScreenFixed";
import { leagueTeams } from "../lib/espnSiteApi";
import { getApprovedHouseholdScope } from "../middlewares/requireApprovedHousehold";


// The wall screen gets the ticker's lines in GET /api/kiosk/summary (`ticker`), so Home can size itself before drawing.

/** Settings → Wall screen → Ticker (household admins, like the other wall screen settings). */
export const tickerSettingsRouter = Router();

function adminScope(res: Parameters<typeof getApprovedHouseholdScope>[0]) {
  const scope = getApprovedHouseholdScope(res);
  if (scope.role !== "family" || !scope.isAdmin) {
    res.status(403).json({ error: "Household administrator access required" });
    return null;
  }
  return scope;
}

tickerSettingsRouter.get("/household/kiosk-ticker", async (req, res) => {
  try {
    const scope = adminScope(res);
    if (!scope) return;
    const { settings } = await getTickerSettings(scope.householdId);
    res.json({ ...settings, leagues: Object.entries(TICKER_LEAGUES).map(([id, league]) => ({ id, label: league.label })) });
  } catch (err) {
    req.log.error({ err: { name: (err as Error)?.name } }, "Failed to load wall screen ticker settings");
    res.status(500).json({ error: "Internal server error" });
  }
});

tickerSettingsRouter.put("/household/kiosk-ticker", async (req, res) => {
  try {
    const scope = adminScope(res);
    if (!scope) return;
    // The verse's hours are fixed (lib/wallScreenFixed.ts): whatever is sent, the fixed value is saved.
    const parsed = parseTickerSettings({ ...(req.body && typeof req.body === "object" ? req.body : {}), verseHours: FIXED_VERSE_HOURS });
    const settings = parsed && { ...parsed, verseHours: FIXED_VERSE_HOURS };
    if (!settings) {
      res.status(400).json({ error: "Something in that isn't one of the choices. Check the hours, garbage day and teams and try again." });
      return;
    }
    await saveTickerSettings(scope.householdId, settings);
    forgetTicker(scope.householdId);
    res.json({ ok: true, ...settings });
  } catch (err) {
    if (err instanceof TickerNeedsMigration) {
      res.status(503).json({ error: `This needs a database update before it can be saved (migration ${err.message}).` });
      return;
    }
    req.log.error({ err: { name: (err as Error)?.name } }, "Failed to save wall screen ticker settings");
    res.status(500).json({ error: "Internal server error" });
  }
});

/** GET /api/household/kiosk-ticker/teams?league=nfl — the league's teams to pick from (ESPN's public list, cached a day). */
tickerSettingsRouter.get("/household/kiosk-ticker/teams", async (req, res) => {
  try {
    const scope = adminScope(res);
    if (!scope) return;
    const league = req.query.league;
    if (!isTickerLeague(league)) {
      res.status(400).json({ error: "Pick a league." });
      return;
    }
    const teams = await leagueTeams(league);
    if (!teams) {
      res.status(503).json({ error: "ESPN isn't answering right now. Try again in a few minutes." });
      return;
    }
    res.json({ league, teams });
  } catch (err) {
    req.log.error({ err: { name: (err as Error)?.name } }, "Failed to list ticker teams");
    res.status(500).json({ error: "Internal server error" });
  }
});
