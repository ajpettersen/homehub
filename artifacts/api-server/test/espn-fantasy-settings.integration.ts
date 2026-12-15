// Settings → Fantasy teams, through the real routes, the database and a fake ESPN:
// two leagues with one kid each, one league with two kids, a second team
// link from a league that's already followed, the account's second team in a
// followed league from "Find my leagues", and one kid with football and baseball.
import assert from "node:assert/strict";
import crypto from "node:crypto";
import type { AddressInfo } from "node:net";
import express from "express";
import { db, pool } from "@workspace/db";
import { familyMembersTable, householdsTable } from "@workspace/db/schema";
import { eq } from "drizzle-orm";
import fantasyRouter from "../src/routes/fantasy";
import { forgetEspnCache } from "../src/lib/espnFantasy";
import { saveAccount } from "../src/lib/espnFantasyLeagues";
import { FAKE_LOGIN, startFakeEspn } from "./fakeEspn.mjs";

const fake = await startFakeEspn({ mode: () => "ok" });
process.env.ESPN_FANTASY_API_URL = fake.url;
const suffix = crypto.randomUUID().replaceAll("-", "");
let householdId: number | null = null;
const server = await new Promise<import("node:http").Server>(resolve => {
  const app = express();
  app.use(express.json());
  app.use((req, res, next) => {
    const quiet = () => {};
    (req as unknown as { log: unknown }).log = { info: quiet, warn: quiet, error: quiet, debug: quiet };
    res.locals.homeHubScope = { householdId, role: "family", isAdmin: true, clerkId: `fantasy-${suffix}` };
    next();
  });
  app.use("/api", fantasyRouter);
  const listening = app.listen(0, "127.0.0.1", () => resolve(listening));
});
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
async function call(method: string, path: string, body?: unknown) {
  const response = await fetch(`${base}${path}`, {
    method,
    headers: body === undefined ? {} : { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: response.status, body: await response.json().catch(() => null) as Record<string, any> };
}
type League = { id: number; leagueId: string; picks: Array<{ familyMemberId: number; teamId: number }> };
const leagues = async () => ((await call("GET", "/fantasy/leagues")).body.leagues as League[]);
const picksOf = (league: League | undefined) =>
  (league?.picks ?? []).map(pick => [pick.familyMemberId, pick.teamId]).sort((a, b) => a[0] - b[0]);

try {
  const [household] = await db.insert(householdsTable).values({ name: `Fantasy settings ${suffix}` }).returning();
  householdId = household.id;
  const [dad, holden, brody] = await db.insert(familyMembersTable).values([
    { householdId, name: `Dad ${suffix}`, role: "parent", color: "#111111", avatarInitials: "DA" },
    { householdId, name: `Holden ${suffix}`, role: "child", color: "#222222", avatarInitials: "HO" },
    { householdId, name: `Brody ${suffix}`, role: "child", color: "#333333", avatarInitials: "BR" },
  ]).returning();

  // 1. League A by a team link, Dad picked; then league B from the account's list, Holden picked.
  forgetEspnCache();
  const addA = await call("POST", "/fantasy/leagues", { link: "https://fantasy.espn.com/football/team?leagueId=111111&teamId=3" });
  assert.equal(addA.status, 201);
  assert.equal(addA.body.suggestedTeamId, 3);
  assert.equal((await call("PUT", `/fantasy/leagues/${addA.body.id}/picks`, { picks: [{ familyMemberId: dad.id, teamId: 3 }] })).status, 200);
  await saveAccount(householdId, FAKE_LOGIN, `fantasy-${suffix}`);
  const found = await call("GET", "/fantasy/account/leagues");
  assert.equal(found.status, 200);
  assert.ok((found.body.leagues as Array<{ leagueId: string }>).some(league => league.leagueId === "222222"));
  const addB = await call("POST", "/fantasy/leagues", { sport: "ffl", leagueId: "222222" });
  assert.equal(addB.status, 201);
  assert.notEqual(addB.body.id, addA.body.id);
  assert.equal((await call("PUT", `/fantasy/leagues/${addB.body.id}/picks`, { picks: [{ familyMemberId: holden.id, teamId: 1 }] })).status, 200);
  let now = await leagues();
  assert.equal(now.length, 2, "adding a second league keeps the first");
  assert.deepEqual(picksOf(now.find(league => league.leagueId === "111111")), [[dad.id, 3]]);
  assert.deepEqual(picksOf(now.find(league => league.leagueId === "222222")), [[holden.id, 1]]);

  // 2. One league, two people, saved one after the other the way Settings does (it sends everyone's picks).
  const leagueA = addA.body.id as number;
  assert.equal((await call("PUT", `/fantasy/leagues/${leagueA}/picks`, {
    picks: [{ familyMemberId: dad.id, teamId: 3 }, { familyMemberId: holden.id, teamId: 5 }],
  })).status, 200);
  now = await leagues();
  assert.deepEqual(picksOf(now.find(league => league.id === leagueA)), [[dad.id, 3], [holden.id, 5]]);

  // 3. Holden's own team link, in a league that's already followed: not an error, and it says which league
  //    and team, so Settings can ask whose team it is instead of the parent removing the league to re-add it.
  const again = await call("POST", "/fantasy/leagues", { link: "https://fantasy.espn.com/football/team?leagueId=111111&teamId=7" });
  assert.equal(again.status, 200);
  assert.equal(again.body.id, leagueA);
  assert.equal(again.body.alreadyAdded, true);
  assert.equal(again.body.suggestedTeamId, 7);
  now = await leagues();
  assert.equal(now.length, 2, "nothing added or removed");
  assert.deepEqual(picksOf(now.find(league => league.id === leagueA)), [[dad.id, 3], [holden.id, 5]], "picks untouched");
  // A league link without a team, for a league already there, is still just "already there".
  assert.equal((await call("POST", "/fantasy/leagues", { link: "https://fantasy.espn.com/football/league?leagueId=111111" })).status, 409);

  // 4. Picking one person's team keeps everyone else's (the "whose team is this?" save).
  const one = await call("PATCH", `/fantasy/leagues/${leagueA}/picks`, { familyMemberId: holden.id, teamId: 7 });
  assert.equal(one.status, 200);
  now = await leagues();
  assert.deepEqual(picksOf(now.find(league => league.id === leagueA)), [[dad.id, 3], [holden.id, 7]]);

  // 5. "Find my leagues" lists each of the account's teams. In a league that's already here, a team
  //    nobody has yet isn't "Added": asking for it answers with the league and team, so Settings asks whose it is.
  type Found = { sport: string; leagueId: string; teamId: number | null; added: boolean; picked: boolean };
  const refound = (await call("GET", "/fantasy/account/leagues")).body.leagues as Found[];
  const inA = refound.filter(league => league.sport === "ffl" && league.leagueId === "111111");
  assert.deepEqual(inA.map(league => [league.teamId, league.added, league.picked]), [[1, true, false], [4, true, false]]);
  const second = await call("POST", "/fantasy/leagues", { sport: "ffl", leagueId: "111111", teamId: 4 });
  assert.equal(second.status, 200, JSON.stringify(second.body));
  assert.equal(second.body.id, leagueA);
  assert.equal(second.body.alreadyAdded, true);
  assert.equal(second.body.suggestedTeamId, 4);
  assert.equal((await call("POST", "/fantasy/leagues", { sport: "ffl", leagueId: "111111", teamId: 0 })).status, 400);
  assert.equal((await call("POST", "/fantasy/leagues", { sport: "ffl", leagueId: "111111", teamId: "4; drop" })).status, 400);
  assert.equal((await call("PATCH", `/fantasy/leagues/${leagueA}/picks`, { familyMemberId: brody.id, teamId: 4 })).status, 200);
  now = await leagues();
  assert.deepEqual(picksOf(now.find(league => league.id === leagueA)), [[dad.id, 3], [holden.id, 7], [brody.id, 4]], "three people, one league");
  const afterPick = (await call("GET", "/fantasy/account/leagues")).body.leagues as Found[];
  assert.equal(afterPick.find(league => league.leagueId === "111111" && league.teamId === 4)?.picked, true);

  // 6. The same kid with a baseball team too, from the account's list (baseball is in its off-season).
  const baseball = (found.body.leagues as Array<{ sport: string; leagueId: string; supported: boolean; teamId: number | null }>)
    .find(league => league.sport === "flb");
  assert.ok(baseball?.supported, "the account's baseball league is listed");
  const addC = await call("POST", "/fantasy/leagues", { sport: "flb", leagueId: baseball!.leagueId });
  assert.equal(addC.status, 201, JSON.stringify(addC.body));
  const one2 = await call("PATCH", `/fantasy/leagues/${addC.body.id}/picks`, { familyMemberId: holden.id, teamId: baseball!.teamId });
  assert.equal(one2.status, 200, JSON.stringify(one2.body));
  now = await leagues();
  assert.equal(now.length, 3);
  assert.deepEqual(picksOf(now.find(league => league.id === addC.body.id)), [[holden.id, baseball!.teamId]]);
  console.log("espn-fantasy settings integration passed");
} finally {
  if (householdId !== null) {
    await db.delete(householdsTable).where(eq(householdsTable.id, householdId));
  }
  server.close();
  await fake.close();
  await pool.end();
}
