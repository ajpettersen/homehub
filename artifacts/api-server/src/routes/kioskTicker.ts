import { Router } from "express";

import { getKioskScope, requireKioskPairing } from "../lib/kioskAccess";
import { resolveMaintenanceTimeZone } from "../lib/maintenanceDates";
import { isTickerLeague, parseTickerSettings, TICKER_LEAGUES } from "../lib/kioskTicker";
import { buildTicker, forgetTicker } from "../lib/kioskTickerFeed";
import { TickerNeedsMigration, getTickerSettings, saveTickerSettings } from "../lib/kioskTickerSettings";
import { leagueTeams } from "../lib/kioskTickerSports";
import { getApprovedHouseholdScope } from "../middlewares/requireApprovedHousehold";

/**
 * GET /api/kiosk/ticker?timezone=… — the wall screen's ticker lines: ready-made
 * short strings with an icon kind, most relevant first. Showing only; nothing
 * here changes anything. Never raw feeds, links, ids of people or secrets, and
 * nothing is logged about the lines.
 */
const kioskTickerRouter = Router();

kioskTickerRouter.get("/kiosk/ticker", requireKioskPairing, async (req, res) => {
  try {
    const scope = getKioskScope(res);
    const timeZone = resolveMaintenanceTimeZone(req.query.timezone);
    if (!timeZone) {
      res.status(400).json({ error: "Invalid timezone" });
      return;
    }
    res.set("Cache-Control", "no-store");
    res.json(await buildTicker(scope, timeZone));
  } catch (err) {
    req.log.error({ err: { name: (err as Error)?.name } }, "Failed to build the wall screen ticker");
    res.status(500).json({ error: "Internal server error" });
  }
});

export default kioskTickerRouter;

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
    const settings = parseTickerSettings(req.body);
    if (!settings) {
      res.status(400).json({ error: "Something in that isn't one of the choices. Check the garbage day and teams and try again." });
      return;
    }
    await saveTickerSettings(scope.householdId, settings);
    forgetTicker(scope.householdId);
    res.json({ ok: true, ...settings });
  } catch (err) {
    if (err instanceof TickerNeedsMigration) {
      res.status(503).json({ error: "This needs a database update before it can be saved (migration 0106)." });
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
