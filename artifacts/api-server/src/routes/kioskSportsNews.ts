import { Router } from "express";

import { getKioskScope, requireKioskPairing } from "../lib/kioskAccess";
import { leaguesInSeason, leaguesInSeasonByMonth, sportsNews } from "../lib/kioskSportsNews";
import { getTickerSettings } from "../lib/kioskTickerSettings";
import { followedGames } from "../lib/espnSiteApi";

// GET /api/kiosk/sports-news: the School morning screen's "Sports news" card
// (lib/kioskSportsNews.ts, ESPN's RSS feeds). Read-only, the kitchen screen only, words only.
// Settings → Wall screen → Ticker keeps its teams and its Sports news switch:
// the teams pick the leagues, and with Sports news off there's no card. Since the
// ticker became the verse of the day (2026-12-15) its own on/off no longer
// touches this. The screen shows the button whenever the switch is on (no longer
// gated on finished routines, 2026-12-15). Never log a headline.

const router = Router();

router.get("/kiosk/sports-news", requireKioskPairing, async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  try {
    const { settings } = await getTickerSettings(getKioskScope(res).householdId);
    if (settings.kinds.sports === false) {
      res.json({ available: false, items: [] });
      return;
    }
    // The ticker's cached games say which leagues are in season. They come from ESPN's site API, which
    // refuses the production server (2026-12-17), so with none the usual season months decide.
    const games = await followedGames(settings.teams).catch(() => []);
    const live = leaguesInSeason(games);
    const items = await sportsNews(settings.teams, { inSeason: live.size ? live : leaguesInSeasonByMonth() });
    res.json({ available: true, items });
  } catch (err) {
    req.log.warn({ err: { name: (err as Error)?.name } }, "Wall screen sports news failed");
    res.json({ available: true, items: [] });
  }
});

export default router;
