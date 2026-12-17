// The School morning screen's "Sports news" card (owner's ask, 2026-12-14):
// ESPN's top five headlines, each with its one-line description, for the
// leagues of the household's ticker teams. Read-only words: no links, images
// or anything to open.
//
// From ESPN's own public RSS feeds (www.espn.com/espn/rss/<feed>/news), since
// 2026-12-17: ESPN's site API answers the Railway server with a 403 web page
// (it works from a home Mac), so the card was always empty. Fetched by the
// server only, no redirects followed, 1 MB and 8 s caps, cached per league
// for every household (20 minutes). A 403/429, a redirect or a web page
// instead of XML backs every feed off (1 minute doubling to an hour): a block
// means no headlines, never a way around it. The XML is read by a small
// parser that refuses any DOCTYPE or entity declaration (no XXE, no entity
// expansion) and keeps only each item's title, description and guid number.
// Headlines pass a word list and OpenAI moderation, failing closed. Never log
// a headline.

import { moderateScreenText, type Moderator } from "./kidScreenRequests";
import { TICKER_LEAGUES, cleanLine, isTickerLeague, type TickerIcon, type TickerLeague, type TickerTeam } from "./kioskTicker";

export const NEWS_ITEMS = 5;
export const NEWS_LEAGUES_MAX = 3;
export const NEWS_TTL_MS = 20 * 60_000;
/** After a failure, a league is asked again this soon (the shared backoff still applies). */
const NEWS_RETRY_MS = 2 * 60_000;
const NEWS_MAX_BYTES = 1024 * 1024;
const NEWS_TIMEOUT_MS = 8_000;
const BACKOFF_MIN_MS = 60_000;
const BACKOFF_MAX_MS = 60 * 60_000;
/** Items read from one feed (ESPN's are about 15–40). */
const MAX_FEED_ITEMS = 25;

const PRODUCTION_RSS_BASE = "https://www.espn.com/espn/rss";
/** ESPN's RSS feed name for each league (www.espn.com/espn/rss/<feed>/news; checked 2026-12-17). */
export const NEWS_FEEDS: Record<TickerLeague, string> = {
  "nfl": "nfl",
  "nhl": "nhl",
  "nba": "nba",
  "wnba": "wnba",
  "mlb": "mlb",
  "college-football": "ncf",
  "mens-college-basketball": "ncb",
  "womens-college-basketball": "ncw",
};

/** ESPN_RSS_URL points at a fake feed server for local work; ignored in production. */
export function newsRssBase(env: NodeJS.ProcessEnv = process.env): string {
  if (env.NODE_ENV !== "production" && env.ESPN_RSS_URL) return env.ESPN_RSS_URL.replace(/\/+$/, "");
  return PRODUCTION_RSS_BASE;
}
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

const NAMED_ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: "\"", apos: "'", nbsp: " " };

/** XML's and HTML's few named entities and numeric ones, decoded once (no other names: nothing is looked up or expanded). */
export function decodeEntities(value: string): string {
  return value.replace(/&(#x[0-9a-f]{1,6}|#\d{1,7}|[a-z]{2,6});/gi, (whole, name: string) => {
    if (name[0] === "#") {
      const code = name[1] === "x" || name[1] === "X" ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10);
      return Number.isFinite(code) && code > 31 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff) ? String.fromCodePoint(code) : " ";
    }
    return NAMED_ENTITIES[name.toLowerCase()] ?? whole;
  });
}

function text(value: unknown, max: number): string {
  if (typeof value !== "string") return "";
  // Only a little more than will be kept is read, so stripping and decoding stay cheap whatever the feed holds.
  const raw = value.slice(0, 4 * max);
  // Entities first (an escaped <b> becomes a tag), then tags out (cleanLine would leave their names), then entities left inside.
  const plain = decodeEntities(decodeEntities(raw).replace(/<[^<>]{0,200}>/g, " ").replace(/</g, " "));
  return cleanLine(plain, max + 1);
}

/** How far past "<tag" its ">" may be (attributes); a longer opening tag isn't one. */
const TAG_OPEN_MAX = 200;

/**
 * The next `<tag …>…</tag>` from `from`, matched case-insensitively on the
 * string itself (never on a lowercased copy, whose positions can differ).
 * Each search starts after the last, so a whole scan is linear.
 */
function nextElement(source: string, tag: string, from: number): { inner: string; end: number } | null {
  const open = new RegExp(`<${tag}(?=[\\s>])`, "gi");
  const close = new RegExp(`</${tag}\\s*>`, "gi");
  open.lastIndex = from;
  const start = open.exec(source);
  if (!start) return null;
  const afterName = start.index + tag.length + 1;
  const tagEnd = source.slice(afterName, afterName + TAG_OPEN_MAX).indexOf(">");
  if (tagEnd < 0) return null;
  const contentStart = afterName + tagEnd + 1;
  close.lastIndex = contentStart;
  const end = close.exec(source);
  if (!end) return null;
  return { inner: source.slice(contentStart, end.index), end: end.index + end[0].length };
}

/** One element's text inside an item: CDATA sections as they are, else the raw text (entities still in it). */
function field(item: string, tag: string): string | null {
  const found = nextElement(item, tag, 0);
  if (!found) return null;
  const inner = found.inner;
  if (!inner.includes("<![CDATA[")) return inner;
  let out = "";
  let from = 0;
  for (;;) {
    const start = inner.indexOf("<![CDATA[", from);
    if (start < 0) return out;
    const end = inner.indexOf("]]>", start + 9);
    if (end < 0) return out;
    out += inner.slice(start + 9, end);
    from = end + 3;
  }
}

/** Each <item>'s inside, first MAX_FEED_ITEMS only. */
function feedItems(xml: string): string[] {
  const items: string[] = [];
  let at = 0;
  while (items.length < MAX_FEED_ITEMS) {
    const found = nextElement(xml, "item", at);
    if (!found) break;
    items.push(found.inner);
    at = found.end;
  }
  return items;
}

/** ESPN's RSS feed as plain lines: headline and description only, nothing on the word list, no ESPN+ or Insider stories. */
export function parseNewsRss(xml: unknown, league: TickerLeague): NewsItem[] {
  if (typeof xml !== "string" || xml.length > NEWS_MAX_BYTES) return [];
  // Never read a document that declares anything (entity expansion, external entities).
  if (/<!DOCTYPE|<!ENTITY/i.test(xml)) return [];
  if (!/<rss[\s>]/i.test(xml) || !/<channel[\s>]/i.test(xml)) return [];
  const meta = TICKER_LEAGUES[league];
  const found: NewsItem[] = [];
  for (const item of feedItems(xml)) {
    const link = field(item, "link") ?? "";
    if (/\/insider\/|espnplus|espn\+/i.test(link)) continue;
    const headline = text(field(item, "title"), HEADLINE_MAX);
    if (!headline || headline.length > HEADLINE_MAX || /^(espn\+|insider)\b/i.test(headline)) continue;
    let description: string | null = text(field(item, "description"), DESCRIPTION_MAX * 2);
    if (description.length > DESCRIPTION_MAX) description = `${description.slice(0, DESCRIPTION_MAX - 1).replace(/\s+\S*$/, "")}…`;
    if (!description || description === headline) description = null;
    if (NOT_FOR_KIDS.test(headline) || (description && NOT_FOR_KIDS.test(description))) continue;
    const id = (field(item, "guid") ?? "").replace(/\D/g, "").slice(-12);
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
    const league = team.league;
    if (isTickerLeague(league) && !leagues.includes(league)) leagues.push(league);
  }
  const ordered = [...leagues.filter(league => inSeason.has(league)), ...leagues.filter(league => !inSeason.has(league))];
  return (ordered.length ? ordered : ["nfl" as const]).slice(0, NEWS_LEAGUES_MAX);
}

export const ACTIVE_DAYS = 10;

/** The leagues with a followed team's game within ACTIVE_DAYS of now. */
export function leaguesInSeason(games: Array<{ team: TickerTeam; game: { start: number } }>, now = Date.now()): Set<string> {
  return new Set(games.filter(({ game }) => Math.abs(game.start - now) <= ACTIVE_DAYS * 86_400_000).map(({ team }) => team.league));
}

/** The months each league usually plays (0 = January), for when ESPN's game data can't be read. */
const SEASON_MONTHS: Record<TickerLeague, number[]> = {
  "nfl": [8, 9, 10, 11, 0, 1],
  "college-football": [7, 8, 9, 10, 11, 0],
  "nhl": [9, 10, 11, 0, 1, 2, 3, 4, 5],
  "nba": [9, 10, 11, 0, 1, 2, 3, 4, 5],
  "mens-college-basketball": [10, 11, 0, 1, 2, 3],
  "womens-college-basketball": [10, 11, 0, 1, 2, 3],
  "wnba": [4, 5, 6, 7, 8, 9],
  "mlb": [2, 3, 4, 5, 6, 7, 8, 9],
};

/**
 * The leagues usually in season this month. A fallback for the in-season
 * order: the ticker's game data comes from ESPN's site API, which refuses
 * the production server, so `leaguesInSeason` is empty there.
 */
export function leaguesInSeasonByMonth(now = new Date()): Set<string> {
  const month = now.getUTCMonth();
  return new Set((Object.keys(SEASON_MONTHS) as TickerLeague[]).filter(league => SEASON_MONTHS[league].includes(month)));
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
let backoffUntil = 0;
let backoffMs = 0;

/** For tests. */
export function resetSportsNews(): void {
  cache.clear();
  inFlight.clear();
  backoffUntil = 0;
  backoffMs = 0;
}

type FeedProblem = "blocked" | "not_found" | "not_xml" | "too_large" | "failed";
type NewsLog = (fields: { league: TickerLeague; status: number | null; reason: FeedProblem }) => void;
// The logger is loaded only when something goes wrong (pino's transport can't load inside the bundled tests).
const logFailure: NewsLog = fields => { void import("./logger").then(({ logger }) => logger.warn(fields, "Sports news feed failed"), () => {}); };

class FeedError extends Error {
  constructor(readonly reason: FeedProblem, readonly status: number | null) { super(`ESPN feed ${reason}`); }
}

async function readFeed(url: string): Promise<string> {
  let response: Response;
  try {
    response = await fetch(url, {
      headers: { Accept: "application/rss+xml, application/xml, text/xml", "User-Agent": "HomeHub wall screen" },
      redirect: "manual",
      signal: AbortSignal.timeout(NEWS_TIMEOUT_MS),
    });
  } catch {
    throw new FeedError("failed", null);
  }
  const status = response.status;
  const drop = () => response.body?.cancel().catch(() => {});
  if (status !== 200) {
    await drop();
    // 403/429 or a redirect (to anywhere, ESPN's own hosts included) is ESPN saying no: back off, never work around it.
    throw new FeedError(status === 404 ? "not_found" : status === 403 || status === 429 || (status >= 300 && status < 400) ? "blocked" : "failed", status);
  }
  // A web page instead of XML is a block page too.
  if (!/xml/i.test(response.headers.get("content-type") ?? "")) {
    await drop();
    throw new FeedError("blocked", status);
  }
  if (Number(response.headers.get("content-length")) > NEWS_MAX_BYTES) {
    await drop();
    throw new FeedError("too_large", status);
  }
  const reader = response.body?.getReader();
  if (!reader) throw new FeedError("failed", status);
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    let part: Awaited<ReturnType<typeof reader.read>>;
    try {
      part = await reader.read();
    } catch {
      throw new FeedError("failed", status);
    }
    if (part.done) break;
    total += part.value.byteLength;
    if (total > NEWS_MAX_BYTES) {
      await reader.cancel().catch(() => {});
      throw new FeedError("too_large", status);
    }
    chunks.push(part.value);
  }
  const body = Buffer.concat(chunks).toString("utf8");
  if (!/^\s*(<\?xml[^>]*\?>\s*)?<rss[\s>]/i.test(body)) throw new FeedError("not_xml", status);
  return body;
}

/**
 * One league's feed as XML, or null while ESPN is saying no (shared backoff for
 * every feed) or on any failure. A failed fetch logs only the league, status
 * and reason.
 */
export async function fetchNewsFeed(league: TickerLeague, log: NewsLog = logFailure): Promise<string | null> {
  if (Date.now() < backoffUntil) return null;
  try {
    const xml = await readFeed(`${newsRssBase()}/${NEWS_FEEDS[league]}/news`);
    backoffMs = 0;
    backoffUntil = 0;
    return xml;
  } catch (err) {
    const reason = err instanceof FeedError ? err.reason : "failed";
    const status = err instanceof FeedError ? err.status : null;
    if (reason !== "not_found") {
      backoffMs = backoffMs ? Math.min(BACKOFF_MAX_MS, backoffMs * 2) : BACKOFF_MIN_MS;
      backoffUntil = Date.now() + backoffMs;
    }
    log({ league, status, reason });
    return null;
  }
}

async function leagueNews(league: TickerLeague, moderate: Moderator, fetchNews: (league: TickerLeague) => Promise<string | null>): Promise<NewsItem[]> {
  const cached = cache.get(league);
  if (cached && Date.now() - cached.at < cached.ttl) return cached.items;
  const running = inFlight.get(league);
  if (running) return running;
  const work = (async () => {
    const raw = await fetchNews(league).catch(() => null);
    if (raw === null) {
      // Keep the last good headlines a little longer rather than none.
      const keep = cached && Date.now() - cached.at < NEWS_TTL_MS * 3 ? cached.items : [];
      cache.set(league, { at: Date.now(), ttl: NEWS_RETRY_MS, items: keep });
      return keep;
    }
    const candidates = parseNewsRss(raw, league).slice(0, CANDIDATES);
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
  options: { moderate?: Moderator; fetchNews?: (league: TickerLeague) => Promise<string | null>; inSeason?: ReadonlySet<string> } = {},
): Promise<NewsItem[]> {
  const moderate = options.moderate ?? moderateScreenText;
  const fetchNews = options.fetchNews ?? (league => fetchNewsFeed(league));
  const lists = await Promise.all(newsLeagues(teams, options.inSeason).map(league => leagueNews(league, moderate, fetchNews).catch(() => [])));
  return mixNews(lists);
}
