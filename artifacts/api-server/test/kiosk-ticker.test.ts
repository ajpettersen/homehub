import assert from "node:assert/strict";
import {
  DEFAULT_TEAMS,
  TICKER_DEFAULTS,
  cleanLine,
  cutAtWord,
  easter,
  finishItems,
  firstSentence,
  fitLine,
  holidaysIn,
  localNow,
  nextBirthday,
  parseTickerSettings,
} from "../src/lib/kioskTicker";
import { parseTeamGame, ttlFor, LIVE_TTL_MS, QUIET_TTL_MS } from "../src/lib/espnSiteApi";
import { NEWS_ITEMS, leaguesInSeason, mixNews, newsLeagues, parseNews, resetSportsNews, sportsNews } from "../src/lib/kioskSportsNews";

// ── settings ────────────────────────────────────────────────────────────────
{
  const ok = parseTickerSettings({ enabled: true, kinds: { fun: false, bogus: true }, teams: [{ league: "nfl", id: "16", name: "Minnesota Vikings" }], trashWeekday: 2, recycling: "biweekly", recyclingStart: "2026-12-01" });
  assert.ok(ok);
  assert.equal(ok.kinds.fun, false);
  assert.equal(ok.kinds.sports, true);
  assert.ok(!("bogus" in ok.kinds));
  assert.deepEqual(ok.teams, [{ league: "nfl", id: "16", name: "Minnesota Vikings" }]);
  // Null teams = the defaults; [] = none.
  assert.deepEqual(parseTickerSettings({ enabled: true })?.teams, DEFAULT_TEAMS);
  assert.deepEqual(parseTickerSettings({ enabled: true, teams: [] })?.teams, []);
  assert.deepEqual(parseTickerSettings({ ...TICKER_DEFAULTS }), TICKER_DEFAULTS);
  // The verse's hours after the night clock: 1–12, default 3 (missing or null, as before migration 0119).
  assert.equal(TICKER_DEFAULTS.verseHours, 3);
  assert.equal(parseTickerSettings({ enabled: true })?.verseHours, 3);
  assert.equal(parseTickerSettings({ enabled: true, verseHours: null })?.verseHours, 3);
  assert.equal(parseTickerSettings({ enabled: true, verseHours: 1 })?.verseHours, 1);
  assert.equal(parseTickerSettings({ enabled: true, verseHours: 12 })?.verseHours, 12);
  for (const bad of [0, 13, 2.5, "4", -1]) assert.equal(parseTickerSettings({ enabled: true, verseHours: bad }), null, String(bad));
  // Refused: unknown league, odd ids, bad weekday, biweekly without a start, recycling without a day, bad date.
  assert.equal(parseTickerSettings({ enabled: true, teams: [{ league: "xfl", id: "1", name: "X" }] }), null);
  assert.equal(parseTickerSettings({ enabled: true, teams: [{ league: "nfl", id: "../x", name: "X" }] }), null);
  assert.equal(parseTickerSettings({ enabled: true, teams: [{ league: "toString", id: "1", name: "X" }] }), null);
  assert.equal(parseTickerSettings({ enabled: true, trashWeekday: 7 }), null);
  assert.equal(parseTickerSettings({ enabled: true, trashWeekday: 2, recycling: "biweekly" }), null);
  assert.equal(parseTickerSettings({ enabled: true, recycling: "weekly" }), null);
  assert.equal(parseTickerSettings({ enabled: true, trashWeekday: 2, recycling: "biweekly", recyclingStart: "2026-02-30" }), null);
  assert.equal(parseTickerSettings({ enabled: "yes" }), null);
  assert.equal(parseTickerSettings({ enabled: true, teams: new Array(13).fill({ league: "nfl", id: "1", name: "X" }).map((t, i) => ({ ...t, id: String(i) })) }), null);
  // Names are cleaned: no markup or links.
  assert.equal(parseTickerSettings({ enabled: true, teams: [{ league: "nfl", id: "1", name: "<b>Vikings</b> https://evil.example" }] })?.teams[0].name, "bVikings/b");
}

assert.equal(cleanLine("a‮b <script>", 50), "a b script");
assert.equal(cleanLine("x".repeat(20), 10), `${"x".repeat(9)}…`);

// ── dates ───────────────────────────────────────────────────────────────────
assert.equal(localNow("America/Chicago", new Date("2026-12-15T03:00:00Z")).date, "2026-12-14");
assert.equal(localNow("America/Chicago", new Date("2026-12-15T03:00:00Z")).hour, 21);
assert.equal(easter(2027), "2027-03-28");
assert.equal(easter(2026), "2026-04-05");
const h2026 = Object.fromEntries(holidaysIn(2026).map(h => [h.name, h.date]));
assert.equal(h2026.Thanksgiving, "2026-11-26");
assert.equal(h2026["Mother's Day"], "2026-05-10");
assert.equal(h2026["Father's Day"], "2026-06-21");
assert.equal(nextBirthday("2016-02-29", "2027-01-10"), "2027-02-28");
assert.equal(nextBirthday("2016-12-20", "2026-12-14"), "2026-12-20");
assert.equal(nextBirthday("2016-12-01", "2026-12-14"), "2027-12-01");

// ── ESPN team games (Sports news reads them for which leagues are in season) ──
{
  const team = { league: "nfl", id: "16", name: "Minnesota Vikings" };
  const raw = (state: string, extra: Record<string, unknown> = {}) => ({
    team: {
      id: "16", name: "Vikings", shortDisplayName: "Vikings",
      nextEvent: [{
        date: "2026-12-11T01:15Z",
        competitions: [{
          date: "2026-12-11T01:15Z",
          status: { type: { state, completed: state === "post", shortDetail: state === "in" ? "3rd 4:12" : state === "post" ? "Final" : "12/10 - 8:15 PM EST" } },
          competitors: [
            { homeAway: "home", score: state === "pre" ? undefined : { displayValue: "9", value: 9 }, team: { id: "17", shortDisplayName: "Patriots", links: [{ href: "https://x" }] } },
            { homeAway: "away", score: state === "pre" ? undefined : "10", team: { id: "16", shortDisplayName: "Vikings" } },
          ],
          ...extra,
        }],
      }],
    },
  });
  const start = Date.parse("2026-12-11T01:15Z");
  const post = parseTeamGame(raw("post"), team)!;
  assert.equal(post.us.name, "Vikings");
  assert.equal(post.them.score, "9");
  assert.equal(post.us.score, "10");
  assert.equal(post.start, start);
  assert.equal(parseTeamGame(raw("in"), team)!.status, "3rd 4:12");
  const pre = parseTeamGame(raw("pre"), team)!;
  assert.equal(pre.us.score, null);
  // No links of the other side leave the parser.
  assert.ok(!JSON.stringify(post).includes("https"));
  // A team that isn't in the game, or junk, is no game.
  assert.equal(parseTeamGame(raw("post"), { league: "nfl", id: "99" }), null);
  assert.equal(parseTeamGame({ team: { nextEvent: [] } }, team), null);
  assert.equal(parseTeamGame("<html>", team), null);
  // Cache times.
  assert.equal(ttlFor(parseTeamGame(raw("in"), team), start), LIVE_TTL_MS);
  assert.equal(ttlFor(pre, start - 86_400_000), QUIET_TTL_MS);
  assert.equal(ttlFor(pre, start - 5 * 60_000), 5 * 60_000);
  // College: the nickname, "women" for women's basketball.
  const college = { league: "womens-college-basketball", id: "135", name: "Minnesota Golden Gophers" };
  const collegeRaw = raw("pre");
  (collegeRaw.team as Record<string, unknown>).name = "Golden Gophers";
  ((collegeRaw.team.nextEvent[0].competitions[0].competitors[1] as { team: { id: string } }).team).id = "135";
  assert.equal(parseTeamGame(collegeRaw, college)!.us.name, "Golden Gophers women");
}

// ── finishing ───────────────────────────────────────────────────────────────
{
  const items = finishItems([
    { id: "a", kind: "verse", icon: "verse", text: "later", detail: null, rank: 90, at: 0 },
    { id: "b", kind: "verse", icon: "verse", text: "first", detail: null, rank: 10, at: 0 },
    { id: "b", kind: "verse", icon: "verse", text: "dupe", detail: null, rank: 10, at: 0 },
    { id: "c", kind: "verse", icon: "verse", text: "x".repeat(200), detail: "y".repeat(400), rank: 35, at: 5 },
    { id: "d", kind: "verse", icon: "verse", text: "newer", detail: null, rank: 35, at: 9 },
  ]);
  assert.deepEqual(items.map(i => i.id), ["b", "d", "c", "a"]);
  assert.ok(items[2].text.length <= 200 && items[2].detail!.length <= 240);
  assert.ok(!("rank" in items[0]));
}

// ── settings: the joke's switch follows "fun" when it has none ──────────────
{
  assert.equal(parseTickerSettings({ enabled: true, kinds: { fun: false } })!.kinds.joke, false);
  assert.equal(parseTickerSettings({ enabled: true, kinds: { fun: false, joke: true } })!.kinds.joke, true);
  assert.equal(parseTickerSettings({ enabled: true })!.kinds.joke, true);
}

// ── the morning screen's sports news ────────────────────────────────────────
{
  const article = (id: number, headline: string, description = "A short line.", extra: Record<string, unknown> = {}) =>
    ({ id, headline, description, premium: false, links: { web: { href: "https://espn.com/x" } }, images: [{ url: "https://a.espncdn.com/x.jpg" }], ...extra });
  const nfl = { articles: [
    article(1, "Vikings clinch a playoff spot <b>with</b> a late field goal &amp; more"),
    article(2, "Star receiver arrested after traffic stop"), // word list
    article(3, "Betting odds for Sunday's games"), // gambling
    article(4, "Plus story", "x", { premium: true }), // ESPN+
    article(5, "Rookie of the year race heats up", "Rookie of the year race heats up"), // same as headline: no description
    article(6, "Flagged by moderation"),
    article(7, "Week 16 power rankings"),
  ] };
  const parsed = parseNews(nfl, "nfl");
  assert.deepEqual(parsed.map(i => i.headline), ["Vikings clinch a playoff spot with a late field goal & more", "Rookie of the year race heats up", "Flagged by moderation", "Week 16 power rankings"]);
  assert.equal(parsed[1].description, null);
  assert.equal(parsed[0].league, "NFL");
  // Words only: no links or pictures leave the parser.
  assert.ok(!JSON.stringify(parsed).includes("http"));
  assert.deepEqual(parseNews("<html>", "nfl"), []);
  assert.deepEqual(parseNews({ articles: "x" }, "nfl"), []);
  // Long descriptions are cut on a word.
  assert.ok(parseNews({ articles: [article(9, "Long", "word ".repeat(80))] }, "nfl")[0].description!.length <= 160);

  assert.deepEqual(newsLeagues([{ league: "nhl", id: "30", name: "Wild" }, { league: "nhl", id: "1", name: "x" }, { league: "nfl", id: "16", name: "Vikings" }]), ["nhl", "nfl"]);
  assert.deepEqual(newsLeagues([]), ["nfl"]);
  // In-season leagues first.
  const four = [{ league: "nfl", id: "16", name: "a" }, { league: "nhl", id: "30", name: "b" }, { league: "mlb", id: "9", name: "c" }, { league: "nba", id: "16", name: "d" }];
  assert.deepEqual(newsLeagues(four), ["nfl", "nhl", "mlb"]);
  const nowMs = Date.parse("2026-12-14T12:00Z");
  const inSeason = leaguesInSeason([
    { team: four[0], game: { start: nowMs - 2 * 86_400_000 } }, { team: four[3], game: { start: nowMs + 86_400_000 } },
    { team: four[2], game: { start: nowMs - 70 * 86_400_000 } },
  ], nowMs);
  assert.deepEqual([...inSeason].sort(), ["nba", "nfl"]);
  assert.deepEqual(newsLeagues(four, inSeason), ["nfl", "nba", "nhl"]);
  assert.equal(newsLeagues(DEFAULT_TEAMS).length <= 3, true);

  const a = (h: string) => ({ id: h, league: "NFL", icon: "football" as const, headline: h, description: null });
  assert.deepEqual(mixNews([[a("a1"), a("a2"), a("a3")], [a("b1"), a("A1")]]).map(i => i.headline), ["a1", "b1", "a2", "a3"]);
  assert.equal(mixNews([[a("1"), a("2"), a("3"), a("4"), a("5"), a("6")]]).length, NEWS_ITEMS);

  resetSportsNews();
  const asked: string[] = [];
  const news = await sportsNews([{ league: "nfl", id: "16", name: "Vikings" }], {
    moderate: async texts => texts[0].startsWith("Flagged"),
    fetchNews: async path => { asked.push(path); return nfl; },
  });
  assert.deepEqual(news.map(i => i.headline), ["Vikings clinch a playoff spot with a late field goal & more", "Rookie of the year race heats up", "Week 16 power rankings"]);
  assert.deepEqual(asked, ["football/nfl/news?limit=20"]);
  // Cached for every household: no second fetch.
  await sportsNews([{ league: "nfl", id: "1", name: "x" }], { moderate: async () => false, fetchNews: async path => { asked.push(path); return nfl; } });
  assert.equal(asked.length, 1);
  // Moderation down: nothing (fails closed). ESPN saying no: nothing.
  resetSportsNews();
  assert.deepEqual(await sportsNews([], { moderate: async () => { throw new Error("down"); }, fetchNews: async () => nfl }), []);
  resetSportsNews();
  assert.deepEqual(await sportsNews([], { moderate: async () => false, fetchNews: async () => null }), []);
  resetSportsNews();
}

// ── whole lines in the crawl (2026-12-14: "This is getting cut off") ─────────
{
  const apollo = "Upon completing the third extra-vehicular activity of Apollo 17, Americans Gene Cernan and Harrison Schmitt became the last people to walk on the Moon.";
  // The line that was cut to "…Ame…" now shows whole.
  const line = `On this day in 1972: ${apollo}`;
  assert.equal(finishItems([{ id: "h", kind: "verse", icon: "verse", text: line, detail: null, rank: 90, at: 0 }])[0].text, line);
  // Abbreviations aren't sentence ends.
  assert.equal(firstSentence("The U.S. launched Explorer 1. It found the Van Allen belts."), "The U.S. launched Explorer 1.");
  assert.equal(firstSentence("Dr. Seuss published a book about a cat in a hat. It sold well."), "Dr. Seuss published a book about a cat in a hat.");
  assert.equal(firstSentence("No sentence end here"), "No sentence end here");
  // Too long: whole sentences that fit, else a whole word, never mid-word.
  const long = `${"The team skated hard in the first period and scored twice. ".repeat(5)}`.trim();
  const fitted = fitLine(long);
  assert.ok(fitted.length <= 200 && fitted.endsWith("twice."));
  const words = "word ".repeat(60).trim();
  const cut = fitLine(words);
  assert.ok(cut.length <= 200 && cut.endsWith("word…"), cut);
  assert.equal(cutAtWord("Americans Gene Cernan", 14), "Americans…");
  assert.equal(cutAtWord("x".repeat(30), 10), `${"x".repeat(9)}…`);
  // finishItems never cuts mid-word either.
  const finished = finishItems([{ id: "w", kind: "verse", icon: "verse", text: words, detail: null, rank: 90, at: 0 }])[0].text;
  assert.ok(/word…$/.test(finished) && finished.length <= 200);
}

// ── The verse of the day (2026-12-15: the ticker's only line) ──────────────
{
  const { VERSES } = await import("../src/lib/kioskVerses");
  const { verseIndex, verseOfTheDay } = await import("../src/lib/kioskVerse");
  // Enough for a year without a repeat, and every one fits the strip whole with its reference.
  assert.ok(VERSES.length >= 366);
  assert.equal(new Set(VERSES.map(([reference]) => reference)).size, VERSES.length);
  const seen = new Set<number>();
  for (let day = 0; day < 366; day++) {
    const date = new Date(Date.UTC(2026, 0, 1 + day)).toISOString().slice(0, 10);
    seen.add(verseIndex(date));
  }
  assert.equal(seen.size, 366, "no verse twice in a year");
  for (const [reference, text] of VERSES) {
    assert.match(reference, /^[1-3]? ?[A-Z][a-z]+(?: [a-z]+ [A-Z][a-z]+)? \d+:\d+(?:-\d+)?$/, reference);
    assert.ok(text.length >= 10, reference);
    // The whole line, verse and reference, fits the ticker's 200 characters, so it's never cut off.
    assert.ok(`${text} — ${reference} (BSB)`.length <= 200, `${reference} fits one ticker line`);
    assert.equal(cleanLine(text, 400), text, `${reference} is plain words`);
    assert.equal((text.match(/“/g) ?? []).length, (text.match(/”/g) ?? []).length, `${reference} has paired quotes`);
    assert.ok((text.match(/‘/g) ?? []).length <= (text.match(/’/g) ?? []).length, `${reference} has paired single quotes`);
    assert.ok(!/"/.test(text), `${reference} uses the BSB's own quotation marks`);
    assert.ok(/^[“‘]?[A-Z]/.test(text) && /[.!?][”’]*$/.test(text), `${reference} is a whole sentence`);
    // Verbatim BSB, never a Psalm heading ("A Psalm of David.") folded into verse 1.
    assert.ok(!/^(A Psalm|A song|Of David|For the choirmaster)/i.test(text) && !/\bSelah\b/.test(text), `${reference} has no heading`);
    // The kids read "the LORD" (the BSB's own wording), never "Yahweh" or "Yah" (owner, 2026-12-15).
    assert.ok(!/\bYah(weh)?\b/i.test(text), `${reference} says "the LORD", not Yahweh or Yah`);
  }
  assert.ok(!VERSES.some(([, text]) => /Yah/.test(text)), "no verse names Yahweh or Yah");
  assert.equal(new Set(VERSES.map(([, text]) => text)).size, VERSES.length, "no two references share the same words");
  // The same verse all day; the next day another.
  const today = verseOfTheDay("2026-12-15");
  assert.equal(today.id, "verse:2026-12-15");
  assert.equal(today.kind, "verse");
  assert.equal(today.icon, "verse");
  assert.deepEqual(verseOfTheDay("2026-12-15"), today);
  assert.notEqual(verseOfTheDay("2026-12-16").text, today.text);
  const [reference, text] = VERSES[verseIndex("2026-12-15")];
  assert.equal(today.text, `${text} — ${reference} (BSB)`); // whole, never cut
  assert.ok(today.text.length <= 200);
  assert.equal(today.detail, `${reference}, Berean Standard Bible`);
  // A bad date doesn't throw.
  assert.equal(verseIndex("not a date"), 0);
}

console.log("kiosk ticker tests passed");
