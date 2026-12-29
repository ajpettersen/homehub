/**
 * Pregame shows a parent or the owner's assistant supplies for a game (AJ,
 * 2026-12-26: "Harper could add the games in"; routes/gameShows.ts, migration
 * 0159 `game_shows`; the rules are lib/gameShowRules.ts). A supplied game
 * counts as today's game even when no calendar has it, merged with a
 * calendar's copy by the usual same-team rule (lib/gameChant.ts). An optional
 * earlier show time (`showAt`) is migration 0163's column.
 *
 * Before 0159 the wall screen reads none and everything else throws
 * GameShowsNeedMigration (503). Before 0163 every show reads without a show
 * time, and saving one with it throws ShowTimeNeedsMigration (503). Never log a
 * team or a line.
 */
import { and, asc, eq, getTableColumns, gt, lt, or, sql } from "drizzle-orm";
import { db, gameShowsTable } from "@workspace/db";
import { isMissingTable } from "./dbErrors";
import { isSameGame, sameShow, type GameShow, type GameShowInput } from "./gameShowRules";
import { SAME_GAME_MS, type GameSport } from "./gameChant";

type Executor = typeof db | Parameters<Parameters<typeof db["transaction"]>[0]>[0];

/** Games still ahead with a show, per household. */
export const SHOWS_AHEAD_MAX = 20;
/** A show is deleted this long after its game. */
const KEEP_MS = 14 * 86_400_000;
/** The wall screen reads games from the last two hours too, so a calendar's later copy still merges into one that started. */
const STARTED_MS = 2 * 60 * 60_000;

export class GameShowsNeedMigration extends Error {}
export class ShowTimeNeedsMigration extends Error {}

async function ready<T>(work: Promise<T>): Promise<T> {
  try {
    return await work;
  } catch (err) {
    if (isMissingTable(err)) throw new GameShowsNeedMigration("Migration 0159 hasn't been applied");
    throw err;
  }
}

/** Every column, and show_at read out of the whole row, so a table without it yet gives null rather than an error. */
const SHOW = { ...getTableColumns(gameShowsTable), showAt: sql<string | null>`to_jsonb(${gameShowsTable}) ->> 'show_at'` };

/** Whether 0163's column is there to write: a catalog read, asked on each save (they're few), so it's seen as soon as it's applied. */
async function hasShowAt(ex: Executor): Promise<boolean> {
  const found = await ex.execute(sql`SELECT 1 FROM pg_attribute WHERE attrelid = to_regclass('game_shows') AND attname = 'show_at' AND attnum > 0 AND NOT attisdropped`);
  return found.rows.length > 0;
}

function asShow(row: typeof gameShowsTable.$inferSelect & { showAt: string | null }): GameShow {
  return { id: row.showId, team: row.team, sport: row.sport as GameSport, startsAt: row.startsAt.toISOString(), showAt: row.showAt === null ? null : new Date(row.showAt).toISOString(), lines: row.lines, updatedAt: row.updatedAt.toISOString() };
}

/** Soonest first: games ahead and the last two weeks'. */
export async function listGameShows(ex: Executor, householdId: number): Promise<GameShow[]> {
  const rows = await ready(ex.select(SHOW).from(gameShowsTable).where(eq(gameShowsTable.householdId, householdId)).orderBy(asc(gameShowsTable.startsAt)).limit(100).execute());
  return rows.map(asShow);
}

export async function getGameShow(ex: Executor, householdId: number, showId: string): Promise<GameShow | null> {
  const [row] = await ready(ex.select(SHOW).from(gameShowsTable).where(and(eq(gameShowsTable.householdId, householdId), eq(gameShowsTable.showId, showId))).limit(1).execute());
  return row ? asShow(row) : null;
}

/** For the wall screen's summary: games from two hours ago to a day ahead. None before 0159, or when they can't be read. */
export async function gameShowsForScreen(householdId: number, now = new Date(), ex: Executor = db): Promise<GameShow[]> {
  try {
    const rows = await ex.select(SHOW).from(gameShowsTable).where(and(
      eq(gameShowsTable.householdId, householdId),
      gt(gameShowsTable.startsAt, new Date(now.getTime() - STARTED_MS)),
      lt(gameShowsTable.startsAt, new Date(now.getTime() + 86_400_000)),
    )).orderBy(asc(gameShowsTable.startsAt)).limit(SHOWS_AHEAD_MAX);
    return rows.map(asShow);
  } catch {
    return [];
  }
}

export type PutResult =
  | { kind: "ok"; created: boolean; changed: boolean; show: GameShow }
  | { kind: "clash"; id: string }
  | { kind: "tooMany" };

/** Creates or replaces the show with this id. The same show again changes nothing; one game has one show. */
export async function putGameShow(ex: Executor, householdId: number, showId: string, input: GameShowInput, now = new Date()): Promise<PutResult> {
  return ready(ex.transaction(async tx => {
    // One write at a time per household, so two ids can't both take a game.
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('homehub-game-shows'), ${householdId})`);
    await tx.delete(gameShowsTable).where(and(eq(gameShowsTable.householdId, householdId), lt(gameShowsTable.startsAt, new Date(now.getTime() - KEEP_MS))));
    // This id's own row, and every game still ahead (or just started, which may be this same game): never a page of
    // old ones that could leave those out.
    const shows = (await tx.select(SHOW).from(gameShowsTable).where(and(
      eq(gameShowsTable.householdId, householdId),
      or(eq(gameShowsTable.showId, showId), gt(gameShowsTable.startsAt, new Date(now.getTime() - SAME_GAME_MS))),
    )).orderBy(asc(gameShowsTable.startsAt))).map(asShow);
    const before = shows.find(show => show.id === showId);
    if (before && sameShow(before, input)) return { kind: "ok" as const, created: false, changed: false, show: before };
    const clash = shows.find(show => show.id !== showId && isSameGame(show, input));
    if (clash) return { kind: "clash" as const, id: clash.id };
    if (!before && shows.filter(show => Date.parse(show.startsAt) > now.getTime()).length >= SHOWS_AHEAD_MAX) return { kind: "tooMany" as const };
    const values = { team: input.team, sport: input.sport, startsAt: new Date(input.startsAt), lines: input.lines, updatedAt: now };
    const canShowAt = await hasShowAt(tx);
    if (input.showAt !== null && !canShowAt) throw new ShowTimeNeedsMigration("Migration 0163 hasn't been applied");
    const [row] = await tx.insert(gameShowsTable).values({ householdId, showId, ...values })
      .onConflictDoUpdate({ target: [gameShowsTable.householdId, gameShowsTable.showId], set: values }).returning();
    // A PUT is the whole show: one sent without a show time clears it.
    if (canShowAt) await tx.execute(sql`UPDATE game_shows SET show_at = ${input.showAt}::timestamptz WHERE id = ${row.id}`);
    return { kind: "ok" as const, created: !before, changed: true, show: asShow({ ...row, showAt: input.showAt }) };
  }));
}

export async function deleteGameShow(ex: Executor, householdId: number, showId: string): Promise<boolean> {
  const rows = await ready(ex.delete(gameShowsTable).where(and(eq(gameShowsTable.householdId, householdId), eq(gameShowsTable.showId, showId))).returning({ id: gameShowsTable.id }).execute());
  return rows.length > 0;
}
