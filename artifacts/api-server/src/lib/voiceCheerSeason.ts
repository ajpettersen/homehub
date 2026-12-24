// Which hype cheers the wall screen says today (AJ, 2026-12-23: "Could the
// skol touchdown thing be seasonal with what is going on? Like holidays,
// sports seasons"). A fixed rule by the household's local date, never AI and
// never a call to ESPN:
//
//   1. A holiday HomeHub already knows (lib/kioskTicker.ts holidaysIn), in its
//      window (the day, or a few days before for the big ones): that
//      holiday's set, alone.
//   2. Otherwise the household's teams (Settings → Wall screen → Sports news;
//      the Minnesota teams by default) whose league usually plays this month
//      (lib/sportsSeasons.ts): one set per sport, in the teams' order, and the
//      screen takes turns between them. Football says "Skol!" only while the
//      NFL is in season and the Vikings are one of the teams. With the Sports
//      switch off, no sports.
//   3. Otherwise the general set.
//
// The screen gets only the set ids (GET /api/kiosk/voice/speech), never the
// teams or settings. Calm mode doesn't use this.

import { daysBetween, holidaysIn, type TickerLeague, type TickerTeam } from "./kioskTicker";
import { leaguesInSeasonInMonth } from "./sportsSeasons";
import type { HypeCheerSet } from "./voiceCheers";

/** Each holiday's set and how many days before the day it starts (holidaysIn's names). */
export const HOLIDAY_CHEERS: Record<string, { set: HypeCheerSet; daysBefore: number }> = {
  "New Year's Day": { set: "new-year", daysBefore: 1 },
  "Valentine's Day": { set: "valentines", daysBefore: 2 },
  "St. Patrick's Day": { set: "st-patricks", daysBefore: 0 },
  "Easter": { set: "easter", daysBefore: 1 },
  "the Fourth of July": { set: "fourth-of-july", daysBefore: 2 },
  "Halloween": { set: "halloween", daysBefore: 4 },
  "Thanksgiving": { set: "thanksgiving", daysBefore: 2 },
  "Christmas": { set: "christmas", daysBefore: 5 },
  // Mother's Day and Father's Day have no set: a cheer for a kid's chores isn't about them.
};

type Sport = "football" | "hockey" | "basketball" | "baseball";
const SPORT_OF: Record<TickerLeague, Sport> = {
  "nfl": "football",
  "college-football": "football",
  "nhl": "hockey",
  "nba": "basketball",
  "wnba": "basketball",
  "mens-college-basketball": "basketball",
  "womens-college-basketball": "basketball",
  "mlb": "baseball",
};

/** The Minnesota Vikings, by ESPN's team id (lib/kioskTicker.ts DEFAULT_TEAMS). */
function isVikings(team: TickerTeam): boolean {
  return team.league === "nfl" && team.id === "16";
}

function isDate(value: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(`${value}T00:00:00Z`));
}

/** The holiday set whose window `today` (YYYY-MM-DD) is in, or null. */
export function holidayCheerSet(today: string): HypeCheerSet | null {
  if (!isDate(today)) return null;
  const year = Number(today.slice(0, 4));
  for (const holiday of [...holidaysIn(year), ...holidaysIn(year + 1)]) {
    const rule = HOLIDAY_CHEERS[holiday.name];
    if (!rule) continue;
    const days = daysBetween(today, holiday.date);
    if (days >= 0 && days <= rule.daysBefore) return rule.set;
  }
  return null;
}

/** The sports sets in season on `today` for these teams, in the teams' order, each sport once. */
export function sportsCheerSets(today: string, teams: readonly TickerTeam[]): HypeCheerSet[] {
  if (!isDate(today)) return [];
  const inSeason = leaguesInSeasonInMonth(Number(today.slice(5, 7)) - 1);
  const skol = inSeason.has("nfl") && teams.some(isVikings);
  const sets: HypeCheerSet[] = [];
  for (const team of teams) {
    const sport = SPORT_OF[team.league as TickerLeague];
    if (!sport || !inSeason.has(team.league)) continue;
    const set: HypeCheerSet = sport === "football" && skol ? "football-skol" : sport;
    if (!sets.includes(set)) sets.push(set);
  }
  return sets;
}

/** Today's hype cheer sets: a holiday's alone, else the sports in season (taking turns), else the general set. */
export function hypeCheerSets(input: { today: string; teams: readonly TickerTeam[]; sports: boolean }): HypeCheerSet[] {
  const holiday = holidayCheerSet(input.today);
  if (holiday) return [holiday];
  const sports = input.sports ? sportsCheerSets(input.today, input.teams) : [];
  return sports.length ? sports : ["general"];
}
