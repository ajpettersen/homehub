import assert from "node:assert/strict";
import {
  DEFAULT_TEAMS,
  TICKER_DEFAULTS,
  cleanLine,
  countdownItems,
  easter,
  familyItems,
  MAX_SPORTS,
  RANK,
  calmItems,
  cutAtWord,
  finishItems,
  firstSentence,
  fitLine,
  type RankedItem,
  firstSnow,
  holidaysIn,
  localNow,
  nextBirthday,
  parseTickerSettings,
  schoolItems,
  seasonItems,
  starItems,
  trashItem,
  type LocalNow,
} from "../src/lib/kioskTicker";
import { MORNING_ENDS_HOUR, gameItem, inTickerWindow, parseTeamGame, ttlFor, LIVE_TTL_MS, QUIET_TTL_MS } from "../src/lib/kioskTickerSports";
import { NEWS_ITEMS, leaguesInSeason, mixNews, newsLeagues, parseNews, resetSportsNews, sportsNews } from "../src/lib/kioskSportsNews";
import { FACTS, JOKES, factOfTheDay, funItems, jokeOfTheDay, kidSafeCandidates, onThisDayFor, resetOnThisDay } from "../src/lib/kioskTickerFun";

const at = (date: string, hour: number): LocalNow => ({ date, hour, weekday: new Date(`${date}T00:00:00Z`).getUTCDay(), ms: Date.parse(`${date}T${String(hour).padStart(2, "0")}:00:00Z`) });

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

// ── countdowns ──────────────────────────────────────────────────────────────
{
  const items = countdownItems({
    today: "2026-12-14",
    members: [{ id: 1, name: "Ava Pettersen", birthDate: "2018-12-15" }, { id: 2, name: "Holden", birthDate: null }],
    countdowns: [{ id: 5, name: "Disney", onDate: "2027-01-20" }, { id: 6, name: "Too far", onDate: "2027-12-01" }],
  });
  const texts = items.map(item => item.text);
  assert.ok(texts.includes("11 days to Christmas"));
  assert.ok(texts.includes("Ava's birthday is tomorrow!"));
  assert.ok(texts.includes("37 days to Disney"));
  assert.ok(!texts.some(text => text.includes("Too far")));
  assert.ok(texts.includes("18 days to New Year's Day"));
  assert.equal(countdownItems({ today: "2026-12-25", members: [], countdowns: [] })[0].text, "Today is Christmas!");
}

// ── garbage night ───────────────────────────────────────────────────────────
{
  // Pickup Tuesday (2); Monday 2026-12-14.
  const base = { trashWeekday: 2, recycling: "none" as const, recyclingStart: null };
  assert.equal(trashItem(base, at("2026-12-14", 14)), null); // too early
  assert.equal(trashItem(base, at("2026-12-14", 18))?.text, "Garbage night: bins out tonight");
  assert.equal(trashItem(base, at("2026-12-15", 18)), null); // pickup day itself
  const biweekly = { trashWeekday: 2, recycling: "biweekly" as const, recyclingStart: "2026-12-01" };
  assert.equal(trashItem(biweekly, at("2026-12-14", 18))?.icon, "recycle"); // 12-15 is 2 weeks after 12-01
  assert.equal(trashItem(biweekly, at("2026-12-21", 18))?.icon, "trash");
  assert.equal(trashItem(biweekly, at("2026-11-23", 18))?.icon, "trash"); // before the start, odd week
  assert.equal(trashItem(biweekly, at("2026-11-16", 18))?.icon, "recycle");
  assert.equal(trashItem({ ...base, recycling: "weekly" }, at("2026-12-21", 20))?.icon, "recycle");
  assert.equal(trashItem({ ...base, trashWeekday: null }, at("2026-12-14", 20)), null);
}

// ── school ──────────────────────────────────────────────────────────────────
{
  const days = [
    { date: "2026-12-15", kind: "late" as const, time: null, delayMinutes: 120 },
    { date: "2026-12-16", kind: "early" as const, time: "13:15", delayMinutes: null },
    { date: "2026-12-21", kind: "off" as const, time: null, delayMinutes: null },
    { date: "2026-12-22", kind: "off" as const, time: null, delayMinutes: null },
  ];
  assert.deepEqual(schoolItems(days, at("2026-12-14", 13)).map(i => i.text), ["Late start tomorrow (2 hours)"]);
  assert.deepEqual(schoolItems(days, at("2026-12-14", 9)), []);
  assert.deepEqual(schoolItems(days, at("2026-12-15", 13)).map(i => i.text), ["Late start today (2 hours)", "Early release tomorrow at 1:15 PM"]);
  // Friday before a break: Monday isn't tomorrow, so nothing; Monday morning: "No school today". Tuesday: still off, no repeat.
  assert.deepEqual(schoolItems(days, at("2026-12-18", 13)), []);
  assert.deepEqual(schoolItems(days, at("2026-12-21", 8)).map(i => i.text), ["No school today"]);
  assert.deepEqual(schoolItems(days, at("2026-12-21", 13)).map(i => i.text), ["No school today"]);
  assert.deepEqual(schoolItems(days, at("2026-12-22", 8)), []);
  assert.deepEqual(schoolItems(null, at("2026-12-14", 13)), []);
}

// ── stars ───────────────────────────────────────────────────────────────────
{
  const now = Date.parse("2026-12-14T20:00:00Z");
  const items = starItems({
    kids: [{ memberId: "1", name: "Ava P", balance: 40 }, { memberId: "2", name: "Holden", balance: 52 }],
    recent: [
      { memberId: 1, points: 2, createdAt: new Date(now - 60_000) },
      { memberId: 1, points: 1, createdAt: new Date(now - 120_000) },
      { memberId: 2, points: 5, createdAt: new Date(now - 4 * 3600_000) }, // too old
      { memberId: 9, points: 5, createdAt: new Date(now - 60_000) }, // not a kid
    ],
    nowMs: now,
  });
  assert.deepEqual(items.map(i => i.text), ["Ava just earned 3 stars!", "Stars: Holden 52 · Ava 40"]);
  assert.equal(starItems({ kids: [{ memberId: "1", name: "Ava", balance: 3 }], recent: [], nowMs: now }).length, 0);
}

// ── family ──────────────────────────────────────────────────────────────────
{
  const now = Date.parse("2026-12-14T20:00:00Z");
  const items = familyItems({
    groceries: [
      { createdAt: new Date(now - 60_000) },
      { createdAt: new Date(now - 120_000) },
      { createdAt: new Date(now - 5 * 3600_000) }, // too old
    ],
    notes: [{ id: "4", text: "Hockey moved to 6", authorName: "Holden P", createdAt: new Date(now - 600_000).toISOString() }],
    nowMs: now,
  });
  assert.deepEqual(items.map(i => i.text), ["2 items added to the grocery list", "New note from Holden on the board"]);
  assert.equal(items[0].detail, null);
  assert.equal(items[1].detail, "Hockey moved to 6");
  assert.equal(familyItems({ groceries: [{ createdAt: new Date(now) }], notes: [], nowMs: now })[0].text, "1 item added to the grocery list");
  // Names can't get in: the function takes only times.
  const withName = familyItems({ groceries: [{ createdAt: new Date(now), name: "secret gift" } as never], notes: [], nowMs: now });
  assert.ok(!JSON.stringify(withName).includes("secret"));
}

// ── season ──────────────────────────────────────────────────────────────────
{
  assert.deepEqual(seasonItems({ sunset: "2026-12-14T16:32", nowLocal: "2026-12-14T12:00", firstSnowToday: false, today: "2026-12-14" }).map(i => i.text), ["Sunset tonight at 4:32 PM"]);
  assert.deepEqual(seasonItems({ sunset: "2026-12-14T16:32", nowLocal: "2026-12-14T17:00", firstSnowToday: false, today: "2026-12-14" }), []);
  assert.deepEqual(firstSnow(null, true, "2026-11-02"), { isFirst: true, store: "2026-11-02" });
  assert.deepEqual(firstSnow("2026-11-02", true, "2026-11-02"), { isFirst: true, store: null });
  assert.deepEqual(firstSnow("2026-11-02", true, "2026-11-03"), { isFirst: false, store: null });
  // Last season's first snow doesn't count for this one.
  assert.deepEqual(firstSnow("2025-11-10", true, "2026-10-30"), { isFirst: true, store: "2026-10-30" });
  assert.deepEqual(firstSnow("2025-11-10", true, "2026-03-01"), { isFirst: false, store: null });
  assert.deepEqual(firstSnow(null, false, "2026-11-02"), { isFirst: false, store: null });
}

// ── sports ──────────────────────────────────────────────────────────────────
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
  const final = gameItem(team, post, start + 3 * 3600_000, "America/Chicago")!;
  assert.equal(final.text, "Final: Vikings 10, Patriots 9");
  assert.ok(final.detail!.startsWith("Vikings won"));
  assert.equal(gameItem(team, post, start + 40 * 3600_000, "America/Chicago"), null); // old news
  const live = gameItem(team, parseTeamGame(raw("in"), team)!, start + 3600_000, "America/Chicago")!;
  assert.equal(live.text, "Vikings 10, Patriots 9 · 3rd 4:12");
  assert.ok(live.id.endsWith(":live"));
  const pre = parseTeamGame(raw("pre"), team)!;
  assert.equal(gameItem(team, pre, start - 3 * 3600_000, "America/Chicago")!.text, "Vikings at Patriots tonight at 7:15 PM");
  assert.equal(gameItem(team, pre, start - 2 * 86_400_000, "America/Chicago")!.text, "Vikings at Patriots Thursday at 7:15 PM");
  assert.equal(gameItem(team, pre, start - 9 * 86_400_000, "America/Chicago"), null);
  // No links or ids of the other side leave the parser.
  assert.ok(!JSON.stringify(final).includes("https"));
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

// ── fun ─────────────────────────────────────────────────────────────────────
{
  assert.ok(JOKES.length >= 30 && FACTS.length >= 30);
  assert.notDeepEqual(jokeOfTheDay("2026-12-14"), jokeOfTheDay("2026-12-15"));
  assert.notEqual(factOfTheDay("2026-12-14"), factOfTheDay("2026-12-15"));
  const raw = { selected: [
    { year: 2012, text: "A gunman shot twenty children at a school." },
    { year: 1998, text: "Kosovo War: forces ambushed a group." },
    { year: 1925, text: "An opera premiered at the Berlin State Opera." },
    { year: 1911, text: "Norwegian explorer Roald Amundsen (pictured) and his team became the first people to reach the South Pole." },
    { year: 1913, text: "A battlecruiser was launched and served in both world wars." },
    { year: "x", text: "bad year" },
  ] };
  const candidates = kidSafeCandidates(raw);
  assert.deepEqual(candidates.map(c => c.year), [1925, 1911]);
  assert.ok(!candidates[1].text.includes("pictured"));

  resetOnThisDay();
  const passed = await onThisDayFor("2026-12-14", async texts => texts[0].includes("opera"), async () => raw);
  assert.equal(passed?.year, 1911); // the first was flagged, the next passed
  resetOnThisDay();
  // Moderation can't answer: nothing (fails closed).
  assert.equal(await onThisDayFor("2026-12-14", async () => { throw new Error("down"); }, async () => raw), null);
  resetOnThisDay();
  assert.equal(await onThisDayFor("2026-12-14", async () => false, async () => { throw new Error("404"); }), null);

  const fun = await funItems("2026-12-14", { onThisDay: async () => ({ year: 1911, text: "Amundsen reached the South Pole." }) });
  // One fact a day: 2026-12-14 is an "on this day" day, the 15th a hand-picked fact.
  assert.deepEqual(fun.map(i => i.icon), ["joke", "history"]);
  assert.deepEqual(fun.map(i => i.kind), ["joke", "fun"]);
  assert.equal(fun[0].detail, jokeOfTheDay("2026-12-14")[1]);
  let asked = false;
  const even = await funItems("2026-12-15", { onThisDay: async () => { asked = true; return { year: 1, text: "x" }; } });
  assert.deepEqual(even.map(i => i.icon), ["joke", "fact"]);
  assert.equal(asked, false);
  // Nothing on this day (or moderation down): the fact.
  assert.deepEqual((await funItems("2026-12-14", { onThisDay: async () => null })).map(i => i.icon), ["joke", "fact"]);
  // Each has its own switch.
  assert.deepEqual((await funItems("2026-12-15", { kinds: { joke: false } })).map(i => i.icon), ["fact"]);
  assert.deepEqual((await funItems("2026-12-15", { kinds: { fun: false } })).map(i => i.icon), ["joke"]);
}

// ── finishing ───────────────────────────────────────────────────────────────
{
  const items = finishItems([
    { id: "a", kind: "fun", icon: "joke", text: "fun", detail: null, rank: 90, at: 0 },
    { id: "b", kind: "sports", icon: "hockey", text: "live", detail: null, rank: 10, at: 0 },
    { id: "b", kind: "sports", icon: "hockey", text: "dupe", detail: null, rank: 10, at: 0 },
    { id: "c", kind: "family", icon: "note", text: "x".repeat(200), detail: "y".repeat(400), rank: 35, at: 5 },
    { id: "d", kind: "family", icon: "note", text: "newer", detail: null, rank: 35, at: 9 },
  ]);
  assert.deepEqual(items.map(i => i.id), ["b", "d", "c", "a"]);
  assert.ok(items[2].text.length <= 200 && items[2].detail!.length <= 240);
  assert.ok(!("rank" in items[0]));
}

// ── the calm mix ────────────────────────────────────────────────────────────
{
  const item = (id: string, kind: RankedItem["kind"], rank: number, at = 0): RankedItem => ({ id, kind, icon: "note", text: id, detail: null, rank, at });
  const all = [
    item("g1", "sports", RANK.live), item("g2", "sports", RANK.final), item("g3", "sports", RANK.gameToday), item("g4", "sports", RANK.gameToday),
    item("stars:leaderboard", "stars", RANK.leaderboard),
    item("grocery", "family", RANK.familyJustNow), item("trash", "trash", RANK.trashTonight),
    item("xmas", "countdowns", RANK.countdownLater, -11), item("bday", "countdowns", RANK.countdownWeek, -4),
    item("fact", "fun", RANK.fun), item("joke", "joke", RANK.joke),
    item("sunset", "season", RANK.season),
  ];
  const calm = finishItems(calmItems(all)).map(i => i.id);
  assert.deepEqual(calm, ["g1", "trash", "g2", "g3", "bday", "fact", "joke"]);
  // One family thing at most, and never the leaderboard.
  assert.deepEqual(calmItems([item("stars:leaderboard", "stars", RANK.leaderboard)]), []);
  assert.deepEqual(calmItems([]), []);
  assert.equal(MAX_SPORTS, 3);
}

// ── settings: the joke's switch follows "fun" when it has none ──────────────
{
  assert.equal(parseTickerSettings({ enabled: true, kinds: { fun: false } })!.kinds.joke, false);
  assert.equal(parseTickerSettings({ enabled: true, kinds: { fun: false, joke: true } })!.kinds.joke, true);
  assert.equal(parseTickerSettings({ enabled: true })!.kinds.joke, true);
}

// ── which games the calm ticker shows ───────────────────────────────────────
{
  const tz = "America/Chicago";
  const game = (state: "pre" | "in" | "post", startIso: string) => ({
    state, start: Date.parse(startIso), completed: state === "post", status: null,
    us: { id: "16", name: "Vikings", score: "1", home: true }, them: { id: "9", name: "Packers", score: "0", home: false },
  }) as Parameters<typeof inTickerWindow>[0];
  const nineAm = Date.parse("2026-12-14T15:00Z"); // 9 AM Chicago
  const twoPm = Date.parse("2026-12-14T20:00Z"); // 2 PM Chicago
  const lastNight = "2026-12-14T02:00Z"; // 8 PM Chicago on the 13th
  // Morning: last night's final, not tonight's game.
  assert.equal(inTickerWindow(game("post", lastNight), nineAm, tz), true);
  assert.equal(inTickerWindow(game("pre", "2026-12-15T01:00Z"), nineAm, tz), false);
  assert.equal(inTickerWindow(game("post", "2026-12-12T02:00Z"), nineAm, tz), false);
  // A game on now always shows.
  assert.equal(inTickerWindow(game("in", "2026-12-14T14:00Z"), nineAm, tz), true);
  // Afternoon: tonight's game; last night's final is gone; tomorrow's isn't yet.
  assert.equal(inTickerWindow(game("pre", "2026-12-15T01:00Z"), twoPm, tz), true);
  assert.equal(inTickerWindow(game("post", lastNight), twoPm, tz), false);
  assert.equal(inTickerWindow(game("pre", "2026-12-16T01:00Z"), twoPm, tz), false);
  assert.equal(MORNING_ENDS_HOUR, 12);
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
  assert.equal(finishItems([{ id: "h", kind: "fun", icon: "history", text: line, detail: null, rank: 90, at: 0 }])[0].text, line);
  // First sentence only for on-this-day; abbreviations aren't ends.
  assert.equal(firstSentence("The U.S. launched Explorer 1. It found the Van Allen belts."), "The U.S. launched Explorer 1.");
  assert.equal(firstSentence("Dr. Seuss published a book about a cat in a hat. It sold well."), "Dr. Seuss published a book about a cat in a hat.");
  assert.equal(firstSentence("No sentence end here"), "No sentence end here");
  const history = await funItems("2026-12-14", { onThisDay: async () => ({ year: 1911, text: "Roald Amundsen's team reached the South Pole. They beat Scott's team by five weeks." }) });
  assert.equal(history.find(i => i.icon === "history")!.text, "On this day in 1911: Roald Amundsen's team reached the South Pole.");
  assert.ok(history.find(i => i.icon === "history")!.detail!.includes("five weeks")); // the whole entry on tap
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
  const finished = finishItems([{ id: "w", kind: "fun", icon: "fact", text: words, detail: null, rank: 90, at: 0 }])[0].text;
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
