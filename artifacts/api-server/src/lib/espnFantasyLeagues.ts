import { db, espnAccountsTable, espnFantasyLeaguesTable, espnFantasyTeamsTable, familyMembersTable } from "@workspace/db";
import { and, asc, eq } from "drizzle-orm";
import { ESPN_LOGIN_PURPOSE, decryptSecret, encryptSecret } from "./hatchCrypto";
import {
  EspnError,
  findAccountLeagues,
  getLeagueSnapshot,
  normalizeEspnLogin,
  problemMessage,
  teamView,
  type EspnLogin,
  type FantasySport,
  type KioskFantasyTeam,
  type LeagueResult,
} from "./espnFantasy";

export { fantasySpokenReply, fantasyVoiceLines, type KioskFantasyTeam } from "./espnFantasy";

// Where the household's ESPN account, its leagues and "which team is whose"
// are kept, and the read-only view the wall screen and voice get from them.
// The account (espn_s2 + SWID cookies, a full ESPN login) is decrypted only
// here, right before it goes to ESPN, and never leaves this module except
// into lib/espnFantasy.ts's requests.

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
  try {
    const plain = decryptSecret(sealed, sessionSecret(), ESPN_LOGIN_PURPOSE);
    if (!plain) return null;
    const parsed = JSON.parse(plain) as { espnS2?: unknown; swid?: unknown };
    const login = normalizeEspnLogin(parsed.espnS2, parsed.swid);
    return "error" in login ? null : login;
  } catch {
    return null;
  }
}

// ── the household's ESPN account ──────────────────────────────────────────────

export interface EspnAccount {
  connected: boolean;
  /** ESPN refused it (expired, password changed), or it no longer decrypts. Not sent to ESPN again until replaced. */
  needsReconnect: boolean;
  updatedAt: Date | null;
  /** Only for talking to ESPN; null unless connected and usable. Never put this in a response. */
  login: EspnLogin | null;
}

const NO_ACCOUNT: EspnAccount = { connected: false, needsReconnect: false, updatedAt: null, login: null };

export async function loadAccount(householdId: number): Promise<EspnAccount> {
  const [row] = await db.select().from(espnAccountsTable).where(eq(espnAccountsTable.householdId, householdId)).limit(1);
  if (!row) return NO_ACCOUNT;
  const login = row.needsReconnect ? null : openLogin(row.encryptedLogin);
  return { connected: true, needsReconnect: row.needsReconnect || login === null, updatedAt: row.updatedAt, login };
}

/** What Settings may see: never the login. */
export function describeAccount(account: EspnAccount) {
  return { connected: account.connected, needsReconnect: account.needsReconnect, updatedAt: account.updatedAt };
}

export async function saveAccount(householdId: number, login: EspnLogin, connectedBy: string): Promise<void> {
  const values = { encryptedLogin: sealLogin(login), needsReconnect: false, connectedBy, updatedAt: new Date() };
  await db.insert(espnAccountsTable).values({ householdId, ...values })
    .onConflictDoUpdate({ target: espnAccountsTable.householdId, set: values });
}

export async function deleteAccount(householdId: number): Promise<boolean> {
  const deleted = await db.delete(espnAccountsTable).where(eq(espnAccountsTable.householdId, householdId))
    .returning({ householdId: espnAccountsTable.householdId });
  return deleted.length > 0;
}

/** ESPN refused the account: stop sending it until a parent pastes a new one. */
export async function markAccountNeedsReconnect(householdId: number): Promise<void> {
  await db.update(espnAccountsTable).set({ needsReconnect: true, updatedAt: new Date() })
    .where(eq(espnAccountsTable.householdId, householdId));
}

// ── leagues ───────────────────────────────────────────────────────────────────

export interface StoredLeague {
  id: number;
  sport: FantasySport;
  leagueId: string;
  name: string;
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
    picks: picks.filter(pick => pick.leagueRowId === league.id)
      .map(pick => ({ familyMemberId: pick.familyMemberId, teamId: pick.teamId, teamName: pick.teamName })),
  }));
}

export async function findLeague(householdId: number, id: number): Promise<StoredLeague | null> {
  return (await listLeagues(householdId)).find(league => league.id === id) ?? null;
}

/**
 * Whether ESPN still accepts the account at all. One league refusing it can
 * just mean the account isn't in that league, so the fan profile decides.
 * Unknown (ESPN down) counts as still accepted.
 */
async function accountStillAccepted(login: EspnLogin): Promise<boolean> {
  try {
    await findAccountLeagues(login);
    return true;
  } catch (err) {
    return !(err instanceof EspnError && err.problem === "login_rejected");
  }
}

/**
 * Fetches a league from ESPN (cached) with the household's account, if it has
 * a usable one. When ESPN refuses the account itself (not just this league),
 * it is marked "needs reconnect" so it is never retried. Never throws.
 */
export async function fetchLeagueWithAccount(householdId: number, account: EspnAccount, league: Pick<StoredLeague, "sport" | "leagueId">, fresh = false): Promise<LeagueResult> {
  const result = await getLeagueSnapshot({ sport: league.sport, leagueId: league.leagueId, login: account.login, fresh });
  if (result.problem === "login_rejected" && account.login) {
    // A refused league is cached and backed off for 15 minutes, so this check runs rarely.
    if (await accountStillAccepted(account.login)) return { ...result, problem: "private" };
    account.login = null;
    account.needsReconnect = true;
    await markAccountNeedsReconnect(householdId).catch(() => {});
  }
  return result;
}

export async function addLeague(householdId: number, details: {
  sport: FantasySport;
  leagueId: string;
  name: string;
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
    addedBy: details.addedBy,
  }).onConflictDoNothing().returning({ id: espnFantasyLeaguesTable.id });
  return row?.id ?? "exists";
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

/** Every kid's team, for /api/kiosk/fantasy and voice. Never throws for ESPN problems. */
export async function loadKioskFantasy(householdId: number): Promise<KioskFantasyTeam[]> {
  const [leagues, members, account] = await Promise.all([
    listLeagues(householdId),
    db.select({
      id: familyMembersTable.id,
      name: familyMembersTable.name,
      color: familyMembersTable.color,
      initials: familyMembersTable.avatarInitials,
    }).from(familyMembersTable).where(eq(familyMembersTable.householdId, householdId)),
    loadAccount(householdId).catch(() => NO_ACCOUNT),
  ]);
  const memberById = new Map(members.map(member => [member.id, member]));
  const withPicks = leagues.filter(league => league.picks.length > 0);
  const results = await Promise.all(withPicks.map(league => fetchLeagueWithAccount(householdId, account, league)));
  // A refused account shows as one calm line on the screen, never an error wall.
  const accountProblem = (problem: LeagueResult["problem"]) =>
    (problem === "private" || problem === "login_rejected") && account.needsReconnect ? problemMessage("login_rejected") : problem ? problemMessage(problem) : null;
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
        problem: result.problem ? accountProblem(result.problem)
          : result.snapshot && !view ? "That team isn't in the league anymore. A parent can pick it again in Settings."
            : result.snapshot?.matchupsMissing && !result.snapshot.seasonOver ? "ESPN isn't sending this week's games right now. Showing the standings." : null,
        stale: result.stale,
        seasonOver: result.snapshot?.seasonOver ?? false,
        updatedAt: result.snapshot?.fetchedAt ?? null,
        view,
      });
    }
  });
  return teams.sort((a, b) => a.memberName.localeCompare(b.memberName) || a.leagueName.localeCompare(b.leagueName));
}
