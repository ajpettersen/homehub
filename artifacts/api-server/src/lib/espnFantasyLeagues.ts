import { db, espnFantasyLeaguesTable, espnFantasyTeamsTable, familyMembersTable } from "@workspace/db";
import { and, asc, eq } from "drizzle-orm";
import { ESPN_LOGIN_PURPOSE, decryptSecret, encryptSecret } from "./hatchCrypto";
import {
  getLeagueSnapshot,
  normalizeEspnLogin,
  problemMessage,
  recordText,
  teamView,
  type EspnLogin,
  type FantasySport,
  type LeagueResult,
  type TeamView,
} from "./espnFantasy";

// Where the household's ESPN leagues and "which team is whose" are kept, and
// the read-only view the wall screen and voice get from them. A private
// league's login is decrypted only here, right before it goes to ESPN.

export const MAX_LEAGUES = 6;
export const MAX_PICKS_PER_LEAGUE = 12;

function sessionSecret(): string {
  const secret = process.env.SESSION_SECRET?.trim();
  if (!secret) throw new Error("SESSION_SECRET is required to store an ESPN login");
  return secret;
}

export function sealLogin(login: EspnLogin): string {
  return encryptSecret(JSON.stringify(login), sessionSecret(), ESPN_LOGIN_PURPOSE);
}

/** Null when there is no login, or it no longer decrypts (SESSION_SECRET changed). */
export function openLogin(sealed: string | null): EspnLogin | null {
  if (!sealed) return null;
  const plain = decryptSecret(sealed, sessionSecret(), ESPN_LOGIN_PURPOSE);
  if (!plain) return null;
  try {
    const parsed = JSON.parse(plain) as { espnS2?: unknown; swid?: unknown };
    const login = normalizeEspnLogin(parsed.espnS2, parsed.swid);
    return "error" in login ? null : login;
  } catch {
    return null;
  }
}

export interface StoredLeague {
  id: number;
  sport: FantasySport;
  leagueId: string;
  name: string;
  hasLogin: boolean;
  /** Only for talking to ESPN. Never put this in a response. */
  sealedLogin: string | null;
  picks: Array<{ familyMemberId: number; teamId: number; teamName: string }>;
}

export async function listLeagues(householdId: number): Promise<StoredLeague[]> {
  const [leagues, picks] = await Promise.all([
    db.select().from(espnFantasyLeaguesTable)
      .where(eq(espnFantasyLeaguesTable.householdId, householdId))
      .orderBy(asc(espnFantasyLeaguesTable.id)),
    db.select().from(espnFantasyTeamsTable)
      .where(eq(espnFantasyTeamsTable.householdId, householdId))
      .orderBy(asc(espnFantasyTeamsTable.id)),
  ]);
  return leagues.map(league => ({
    id: league.id,
    sport: league.sport as FantasySport,
    leagueId: league.leagueId,
    name: league.name,
    hasLogin: league.encryptedLogin !== null,
    sealedLogin: league.encryptedLogin,
    picks: picks.filter(pick => pick.leagueRowId === league.id)
      .map(pick => ({ familyMemberId: pick.familyMemberId, teamId: pick.teamId, teamName: pick.teamName })),
  }));
}

export async function findLeague(householdId: number, id: number): Promise<StoredLeague | null> {
  return (await listLeagues(householdId)).find(league => league.id === id) ?? null;
}

/** Fetches a stored league from ESPN (cached), with its login if it has one. Never throws. */
export function fetchStoredLeague(league: Pick<StoredLeague, "sport" | "leagueId" | "sealedLogin">, fresh = false): Promise<LeagueResult> {
  let login: EspnLogin | null = null;
  try {
    login = openLogin(league.sealedLogin);
  } catch {
    login = null;
  }
  return getLeagueSnapshot({ sport: league.sport, leagueId: league.leagueId, login, fresh });
}

export async function addLeague(householdId: number, details: {
  sport: FantasySport;
  leagueId: string;
  name: string;
  login: EspnLogin | null;
  addedBy: string;
}): Promise<number | "exists" | "too_many"> {
  const existing = await db.select({ id: espnFantasyLeaguesTable.id, sport: espnFantasyLeaguesTable.sport, leagueId: espnFantasyLeaguesTable.leagueId })
    .from(espnFantasyLeaguesTable).where(eq(espnFantasyLeaguesTable.householdId, householdId));
  if (existing.some(row => row.sport === details.sport && row.leagueId === details.leagueId)) return "exists";
  if (existing.length >= MAX_LEAGUES) return "too_many";
  const [row] = await db.insert(espnFantasyLeaguesTable).values({
    householdId,
    sport: details.sport,
    leagueId: details.leagueId,
    name: details.name,
    encryptedLogin: details.login ? sealLogin(details.login) : null,
    addedBy: details.addedBy,
  }).onConflictDoNothing().returning({ id: espnFantasyLeaguesTable.id });
  return row?.id ?? "exists";
}

export async function setLeagueLogin(householdId: number, id: number, login: EspnLogin | null, name?: string): Promise<boolean> {
  const updated = await db.update(espnFantasyLeaguesTable)
    .set({ encryptedLogin: login ? sealLogin(login) : null, ...(name ? { name } : {}), updatedAt: new Date() })
    .where(and(eq(espnFantasyLeaguesTable.id, id), eq(espnFantasyLeaguesTable.householdId, householdId)))
    .returning({ id: espnFantasyLeaguesTable.id });
  return updated.length > 0;
}

export async function deleteLeague(householdId: number, id: number): Promise<boolean> {
  const deleted = await db.delete(espnFantasyLeaguesTable)
    .where(and(eq(espnFantasyLeaguesTable.id, id), eq(espnFantasyLeaguesTable.householdId, householdId)))
    .returning({ id: espnFantasyLeaguesTable.id });
  return deleted.length > 0;
}

/** Replaces who-has-which-team for one league. Callers check members and teams first. */
export async function savePicks(householdId: number, leagueRowId: number, picks: Array<{ familyMemberId: number; teamId: number; teamName: string }>, leagueName?: string): Promise<void> {
  await db.transaction(async tx => {
    await tx.delete(espnFantasyTeamsTable).where(and(
      eq(espnFantasyTeamsTable.leagueRowId, leagueRowId),
      eq(espnFantasyTeamsTable.householdId, householdId),
    ));
    if (picks.length > 0) {
      await tx.insert(espnFantasyTeamsTable).values(picks.map(pick => ({ ...pick, leagueRowId, householdId })));
    }
    if (leagueName) {
      await tx.update(espnFantasyLeaguesTable).set({ name: leagueName, updatedAt: new Date() })
        .where(and(eq(espnFantasyLeaguesTable.id, leagueRowId), eq(espnFantasyLeaguesTable.householdId, householdId)));
    }
  });
}

// ── what the wall screen shows ────────────────────────────────────────────────

export interface KioskFantasyTeam {
  key: string;
  memberId: number;
  memberName: string;
  color: string;
  initials: string;
  sport: FantasySport;
  leagueName: string;
  /** A plain-language problem (private league, ESPN down…), or null. */
  problem: string | null;
  /** The scores shown are older data kept through an ESPN problem. */
  stale: boolean;
  seasonOver: boolean;
  updatedAt: number | null;
  view: TeamView | null;
}

/** Every kid's team, for /api/kiosk/fantasy and voice. Never throws for ESPN problems. */
export async function loadKioskFantasy(householdId: number): Promise<KioskFantasyTeam[]> {
  const [leagues, members] = await Promise.all([
    listLeagues(householdId),
    db.select({
      id: familyMembersTable.id,
      name: familyMembersTable.name,
      color: familyMembersTable.color,
      initials: familyMembersTable.avatarInitials,
    }).from(familyMembersTable).where(eq(familyMembersTable.householdId, householdId)),
  ]);
  const memberById = new Map(members.map(member => [member.id, member]));
  const withPicks = leagues.filter(league => league.picks.length > 0);
  const results = await Promise.all(withPicks.map(league => fetchStoredLeague(league)));
  const teams: KioskFantasyTeam[] = [];
  withPicks.forEach((league, index) => {
    const result = results[index];
    for (const pick of league.picks) {
      const member = memberById.get(pick.familyMemberId);
      if (!member) continue;
      const view = result.snapshot ? teamView(result.snapshot, pick.teamId) : null;
      teams.push({
        key: `${league.id}:${pick.familyMemberId}`,
        memberId: member.id,
        memberName: member.name,
        color: member.color,
        initials: member.initials,
        sport: league.sport,
        leagueName: result.snapshot?.leagueName ?? league.name,
        problem: result.problem ? problemMessage(result.problem)
          : result.snapshot && !view ? "That team isn't in the league anymore. A parent can pick it again in Settings." : null,
        stale: result.stale,
        seasonOver: result.snapshot?.seasonOver ?? false,
        updatedAt: result.snapshot?.fetchedAt ?? null,
        view,
      });
    }
  });
  return teams.sort((a, b) => a.memberName.localeCompare(b.memberName) || a.leagueName.localeCompare(b.leagueName));
}

const pts = (value: number): string => (Number.isInteger(value) ? String(value) : value.toFixed(1));

/**
 * A few plain lines per kid for the voice assistant's context. It goes in as
 * quoted user data (team names are chosen by strangers in the league).
 */
export function fantasyVoiceLines(teams: KioskFantasyTeam[]): string[] {
  return teams.map(entry => {
    const head = `${entry.memberName}'s ESPN fantasy ${entry.sport === "ffl" ? "football" : "league"} team`;
    if (!entry.view) return `${head} (${entry.leagueName}): ${entry.problem ?? "no data"}`;
    const { team, teamCount, matchup } = entry.view;
    const parts = [`${head} "${team.name}" in "${entry.leagueName}": record ${recordText(team)}, ${ordinal(team.standing)} of ${teamCount}.`];
    if (!matchup) {
      parts.push(entry.seasonOver ? "The season is over." : "No game this week.");
    } else if (!matchup.opponent) {
      parts.push(`Week ${matchup.week}: a bye, ${pts(matchup.myPoints)} points.`);
    } else {
      const state = matchup.result ? `final, ${matchup.result}` : `${matchup.leftToPlay} starters still to play or playing`;
      parts.push(`Week ${matchup.week}${matchup.playoff ? " (playoffs)" : ""} vs "${matchup.opponent.name}": ${pts(matchup.myPoints)} to ${pts(matchup.opponent.points)} (${state}).`);
      const projected = matchup.myProjected !== null && matchup.opponent.projected !== null
        ? ` Projected ${pts(matchup.myProjected)} to ${pts(matchup.opponent.projected)}.` : "";
      if (projected) parts.push(projected.trim());
      const top = [...matchup.starters].sort((a, b) => b.points - a.points)[0];
      if (top && top.points > 0) parts.push(`Top scorer: ${top.name} (${pts(top.points)}).`);
    }
    if (entry.stale) parts.push("(ESPN isn't answering; these are the last scores we had.)");
    return parts.join(" ");
  });
}

export function ordinal(n: number): string {
  const tens = n % 100;
  if (tens >= 11 && tens <= 13) return `${n}th`;
  return `${n}${["th", "st", "nd", "rd"][n % 10] ?? "th"}`;
}
