// The School morning screen's "Sports news" card (owner's ask, 2026-12-14):
// ESPN's top five headlines, each with its one-line description, for the
// leagues of the household's ticker teams. Read-only words: no links, images
// or anything to open.
//
// From ESPN's public site API (site.api.espn.com/apis/site/v2/sports/<sport>/
// <league>/news), fetched by the server only and cached per league for every
// household (20 minutes). It shares the ticker's ESPN backoff (403/429/HTML/
// redirect: 1 minute doubling to an hour), so a block means no headlines,
// never a way around it. Headlines pass a word list and OpenAI moderation,
// failing closed. Never log a headline.

import { moderateScreenText, type Moderator } from "./kidScreenRequests";
import { TICKER_LEAGUES, cleanLine, type TickerIcon, type TickerLeague, type TickerTeam } from "./kioskTicker";
import { espnJsonOrNull } from "./kioskTickerSports";

export const NEWS_ITEMS = 5;
export const NEWS_LEAGUES_MAX = 3;
export const NEWS_TTL_MS = 20 * 60_000;
/** After a failure, a league is asked again this soon (the shared backoff still applies). */
const NEWS_RETRY_MS = 2 * 60_000;
const NEWS_MAX_BYTES = 1024 * 1024;
const HEADLINE_MAX = 110;
const DESCRIPTION_MAX = 160;
/** Candidates per league sent to moderation (each on its own, so one flag drops only that one). */
const CANDIDATES = 6;

export interface NewsItem {
  id: string;
  league: string;
  icon: TickerIcon;
  headline: string;
  description: string | null;
}

/** Not for a kitchen wall with kids in front of it, even when it's sports news. */
const NOT_FOR_KIDS = new RegExp(`\\b(${[
  "kill\\w*", "deaths?", "dead", "died", "dies", "murder\\w*", "shot", "shooting", "guns?", "arrest\\w*", "charged", "charges",
  "police", "court", "lawsuits?", "sued", "assault\\w*", "domestic", "abuse\\w*", "sex\\w*", "rape\\w*", "drugs?", "dui",
  "overdose\\w*", "suicide", "investigat\\w*", "allegations?", "alleged\\w*", "misconduct", "bet", "bets", "betting", "odds",
  "gambl\\w*", "sportsbooks?", "wager\\w*", "parlays?", "prop bets?", "crash\\w*", "jail\\w*", "prison\\w*",
].join("|")})\\b`, "i");

function text(value: unknown, max: number): string {
  if (typeof value !== "string") return "";
  // Tags out first (cleanLine would leave their names), then a few common entities.
  const plain = value.replace(/<[^>]*>/g, " ").replace(/&(amp|quot|#39|apos|nbsp);/g, (_, name: string) =>
    ({ amp: "&", quot: "\"", "#39": "'", apos: "'", nbsp: " " })[name] ?? " ");
  return cleanLine(plain, max + 1);
}

/** ESPN's articles as plain lines: headline and description only, nothing on the word list, no ESPN+ stories. */
export function parseNews(raw: unknown, league: TickerLeague): NewsItem[] {
  const articles = (raw as { articles?: unknown } | null)?.articles;
  if (!Array.isArray(articles)) return [];
  const meta = TICKER_LEAGUES[league];
  const found: NewsItem[] = [];
  for (const article of articles.slice(0, 25)) {
    if (!article || typeof article !== "object") continue;
    const entry = article as Record<string, unknown>;
    if (entry.premium === true) continue;
    const headline = text(entry.headline, HEADLINE_MAX);
    if (!headline || headline.length > HEADLINE_MAX) continue;
    let description: string | null = text(entry.description, DESCRIPTION_MAX * 2);
    if (description.length > DESCRIPTION_MAX) description = `${description.slice(0, DESCRIPTION_MAX - 1).replace(/\s+\S*$/, "")}…`;
    if (!description || description === headline) description = null;
    if (NOT_FOR_KIDS.test(headline) || (description && NOT_FOR_KIDS.test(description))) continue;
    const id = typeof entry.id === "number" || typeof entry.id === "string" ? String(entry.id).replace(/[^\w-]/g, "").slice(0, 20) : "";
    found.push({ id: `${league}:${id || found.length}`, league: meta.label, icon: meta.icon, headline, description });
  }
  return found;
}

/**
 * The leagues to read: the household's teams', at most three, those in season
 * first (a team with a game within ACTIVE_DAYS, from the ticker's cached games),
 * otherwise in the teams' order; the NFL when there are none.
 */
export function newsLeagues(teams: TickerTeam[], inSeason: ReadonlySet<string> = new Set()): TickerLeague[] {
  const leagues: TickerLeague[] = [];
  for (const team of teams) {
    const league = team.league as TickerLeague;
    if (TICKER_LEAGUES[league] && !leagues.includes(league)) leagues.push(league);
  }
  const ordered = [...leagues.filter(league => inSeason.has(league)), ...leagues.filter(league => !inSeason.has(league))];
  return (ordered.length ? ordered : ["nfl" as const]).slice(0, NEWS_LEAGUES_MAX);
}

export const ACTIVE_DAYS = 10;

/** The leagues with a followed team's game within ACTIVE_DAYS of now. */
export function leaguesInSeason(games: Array<{ team: TickerTeam; game: { start: number } }>, now = Date.now()): Set<string> {
  return new Set(games.filter(({ game }) => Math.abs(game.start - now) <= ACTIVE_DAYS * 86_400_000).map(({ team }) => team.league));
}

/** Takes turns between leagues, so the top five aren't all one sport. */
export function mixNews(perLeague: NewsItem[][], count = NEWS_ITEMS): NewsItem[] {
  const picked: NewsItem[] = [];
  const seen = new Set<string>();
  for (let row = 0; picked.length < count && perLeague.some(list => row < list.length); row++) {
    for (const list of perLeague) {
      const item = list[row];
      if (!item || picked.length >= count) continue;
      const key = item.headline.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      picked.push(item);
    }
  }
  return picked;
}

const cache = new Map<TickerLeague, { at: number; ttl: number; items: NewsItem[] }>();
const inFlight = new Map<TickerLeague, Promise<NewsItem[]>>();

/** For tests. */
export function resetSportsNews(): void {
  cache.clear();
  inFlight.clear();
}

async function leagueNews(league: TickerLeague, moderate: Moderator, fetchNews: (path: string) => Promise<unknown | null>): Promise<NewsItem[]> {
  const cached = cache.get(league);
  if (cached && Date.now() - cached.at < cached.ttl) return cached.items;
  const running = inFlight.get(league);
  if (running) return running;
  const work = (async () => {
    const raw = await fetchNews(`${TICKER_LEAGUES[league].path}/news?limit=20`).catch(() => null);
    if (raw === null) {
      // Keep the last good headlines a little longer rather than none.
      const keep = cached && Date.now() - cached.at < NEWS_TTL_MS * 3 ? cached.items : [];
      cache.set(league, { at: Date.now(), ttl: NEWS_RETRY_MS, items: keep });
      return keep;
    }
    const candidates = parseNews(raw, league).slice(0, CANDIDATES);
    // Each on its own; flagged or moderation down drops it (fails closed).
    const passed = await Promise.all(candidates.map(item =>
      Promise.resolve()
        .then(() => moderate([item.description ? `${item.headline}\n${item.description}` : item.headline]))
        .then(flagged => !flagged, () => false)));
    const items = candidates.filter((_, index) => passed[index]);
    cache.set(league, { at: Date.now(), ttl: items.length || !candidates.length ? NEWS_TTL_MS : NEWS_RETRY_MS, items });
    return items;
  })().finally(() => inFlight.delete(league));
  inFlight.set(league, work);
  return work;
}

/** The household's top five headlines. Never throws: empty when ESPN or moderation can't answer. */
export async function sportsNews(
  teams: TickerTeam[],
  options: { moderate?: Moderator; fetchNews?: (path: string) => Promise<unknown | null>; inSeason?: ReadonlySet<string> } = {},
): Promise<NewsItem[]> {
  const moderate = options.moderate ?? moderateScreenText;
  const fetchNews = options.fetchNews ?? (path => espnJsonOrNull(path, NEWS_MAX_BYTES));
  const lists = await Promise.all(newsLeagues(teams, options.inSeason).map(league => leagueNews(league, moderate, fetchNews).catch(() => [])));
  return mixNews(lists);
}
