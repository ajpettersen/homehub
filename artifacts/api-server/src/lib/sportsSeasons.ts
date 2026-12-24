// The months each followed league usually plays, a fixed rule with no ESPN
// call. Sports news orders its leagues by it (lib/kioskSportsNews.ts: ESPN's
// game data refuses the production server, so this is what production uses),
// and hype cheers pick their sport by it (lib/voiceCheerSeason.ts).

import type { TickerLeague } from "./kioskTicker";

/** The months each league usually plays (0 = January). */
export const SEASON_MONTHS: Record<TickerLeague, number[]> = {
  "nfl": [8, 9, 10, 11, 0, 1],
  "college-football": [7, 8, 9, 10, 11, 0],
  "nhl": [9, 10, 11, 0, 1, 2, 3, 4, 5],
  "nba": [9, 10, 11, 0, 1, 2, 3, 4, 5],
  "mens-college-basketball": [10, 11, 0, 1, 2, 3],
  "womens-college-basketball": [10, 11, 0, 1, 2, 3],
  "wnba": [4, 5, 6, 7, 8, 9],
  "mlb": [2, 3, 4, 5, 6, 7, 8, 9],
};

/** The leagues usually in season in a month (0 = January). */
export function leaguesInSeasonInMonth(month: number): Set<string> {
  return new Set((Object.keys(SEASON_MONTHS) as TickerLeague[]).filter(league => SEASON_MONTHS[league].includes(month)));
}

/**
 * The leagues usually in season this month (by UTC). A fallback for the
 * in-season order: the ticker's game data comes from ESPN's site API, which
 * refuses the production server, so `leaguesInSeason` is empty there.
 */
export function leaguesInSeasonByMonth(now = new Date()): Set<string> {
  return leaguesInSeasonInMonth(now.getUTCMonth());
}
