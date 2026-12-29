/**
 * The cartoon shows, kept for parents to watch again (the family news and the
 * pregame show; migration 0161; the rules are lib/savedShowRules.ts, the
 * routes routes/savedShows.ts).
 *
 * 1. When the server gives the wall screen a show's line (speak-stream), it
 *    keeps its own small copy of that line for the household (rememberShowLine)
 *    and names it in X-Show-Line.
 * 2. When a show has played to its end the screen says which of those names it
 *    played, and when (saveShow). Words and sound come from step 1 only.
 *
 * Nothing here ever makes or buys speech. Before 0161 no line is named, so the
 * screen has nothing to send. Never log a line, a name, a team or a token.
 */
import { and, eq, gt, isNull, lt, sql } from "drizzle-orm";
import { db, householdsTable, familyMembersTable, savedShowsTable, showLinesTable, type SavedShowTimeline } from "@workspace/db";
import { isMissingTable } from "./dbErrors";
import { familyGreetingName } from "./familyGreeting";
import { LEAGUE_SPORT, SAME_GAME_MS, teamWords, type GameSport } from "./gameChant";
import { gameShowsForScreen } from "./gameShows";
import { getClockFont } from "./kioskClockFont";
import { getTickerSettings } from "./kioskTickerSettings";
import { dateInMaintenanceTimeZone } from "./maintenanceDates";
import {
  FIXED_LINE_KEEP_MS, LINE_SAMPLES_MAX, LINE_WAIT_MS, GAME_SHOWS_PER_DAY, SHOWS_MAX, SHOW_AUDIO_MAX, SPARE_LINES_MAX,
  encodeAdpcm, keptSince, newShareToken, shareTokenHash, shareUntil, showLineId, trimQuiet, type PlayedShow,
} from "./savedShowRules";

export class SavedShowsNeedMigration extends Error {}

async function ready<T>(work: Promise<T>): Promise<T> {
  try {
    return await work;
  } catch (err) {
    if (isMissingTable(err)) throw new SavedShowsNeedMigration("Migration 0161 hasn't been applied");
    throw err;
  }
}

type Tx = Parameters<Parameters<typeof db["transaction"]>[0]>[0];
const lock = (tx: Tx, householdId: number) => tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('homehub-saved-shows'), ${householdId})`);

// ── Whether it's switched on ────────────────────────────────────────────────

let on = false;
let askedAt = 0;
const ASK_AGAIN_MS = 5 * 60_000;

/** As far as this server knows, without waiting: a show's line is never held up to find out. */
export function savingShows(): boolean {
  return on;
}
/** Looks whether 0161 is there (once it is, it stays). The screen's minute-by-minute speech settings ask for this. */
export async function checkSavingShows(now = Date.now()): Promise<boolean> {
  if (on || now - askedAt < ASK_AGAIN_MS) return on;
  askedAt = now;
  try {
    await db.select({ id: savedShowsTable.id }).from(savedShowsTable).limit(0);
    on = true;
  } catch {
    // Not there yet, or the database is having a moment: asked again in five minutes.
  }
  return on;
}
/** For tests. */
export function forgetSavingShows(): void {
  on = false;
  askedAt = 0;
}

// ── The server's own copy of each line ──────────────────────────────────────

/** This line's name, or null while shows aren't saved. */
export function showLineName(householdId: number, sound: string, text: string): string | null {
  const secret = process.env.SESSION_SECRET?.trim();
  return on && secret ? showLineId(secret, householdId, sound, text) : null;
}

let queue: Promise<unknown> = Promise.resolve();
let waiting = 0;

/**
 * Keeps a line the server made and cleared, after it has been sent: one at a
 * time, in the background, and any trouble only means that line isn't in the
 * saved show. `fixed`: one the tablet keeps for weeks and won't ask for again.
 */
export function rememberShowLine(householdId: number, lineId: string, text: string, pcm: Buffer, fixed: boolean): void {
  if (waiting >= 60) return;
  waiting++;
  queue = queue.then(() => keepLine(householdId, lineId, text, pcm, fixed)).catch(() => undefined).finally(() => { waiting--; });
}
/** For tests: every line asked for so far has been dealt with. */
export function showLinesKept(): Promise<unknown> {
  return queue;
}

async function keepLine(householdId: number, lineId: string, text: string, pcm: Buffer, fixed: boolean): Promise<void> {
  const until = new Date(Date.now() + (fixed ? FIXED_LINE_KEEP_MS : LINE_WAIT_MS));
  const known = await db.update(showLinesTable).set({ keepUntil: sql`greatest(${showLinesTable.keepUntil}, ${until.toISOString()}::timestamptz)` })
    .where(and(eq(showLinesTable.householdId, householdId), eq(showLinesTable.lineId, lineId))).returning({ lineId: showLinesTable.lineId });
  if (known.length > 0) return;
  const words = trimQuiet(pcm);
  const small = words.length / 2 > LINE_SAMPLES_MAX ? { audio: null, samples: 0 } : encodeAdpcm(words);
  await db.insert(showLinesTable).values({ householdId, lineId, text, audio: small.samples > 0 ? small.audio : null, samples: small.samples, keepUntil: until }).onConflictDoNothing();
}

/** Lines nothing uses any more: past their time, or too many. Call it holding the household's lock. */
async function dropSpareLines(tx: Tx, householdId: number, now: Date): Promise<void> {
  await tx.execute(sql`
    WITH spare AS (
      SELECT l.line_id, l.keep_until, row_number() OVER (ORDER BY l.keep_until DESC) AS place
      FROM show_lines l
      WHERE l.household_id = ${householdId}
        AND NOT EXISTS (SELECT 1 FROM saved_shows s WHERE s.household_id = l.household_id AND l.line_id = ANY (s.line_ids))
    )
    DELETE FROM show_lines l USING spare
    WHERE l.household_id = ${householdId} AND l.line_id = spare.line_id
      AND (spare.keep_until < ${now.toISOString()}::timestamptz OR spare.place > ${SPARE_LINES_MAX})`);
}

// ── Saving a show that played ───────────────────────────────────────────────

export type SaveOutcome = {
  saved: "saved" | "already" | "unknown-team" | "nothing" | "day-full";
  /** Lines the server has no copy of: the tablet forgets its own, so they're asked for (and kept here) next time. */
  missing: string[];
};

/** The household's teams by the short name the screen shows, with their sport. */
async function teamsOf(householdId: number, now: Date): Promise<Map<string, GameSport>> {
  const [{ settings }, supplied] = await Promise.all([getTickerSettings(householdId), gameShowsForScreen(householdId, now)]);
  const teams = new Map<string, GameSport>();
  for (const show of supplied) {
    const words = teamWords(show.team);
    if (words) teams.set(words.short, show.sport);
  }
  for (const team of settings.teams) {
    const words = teamWords(team.name);
    if (words) teams.set(words.short, LEAGUE_SPORT[team.league] ?? "other");
  }
  return teams;
}

export async function saveShow(householdId: number, played: PlayedShow, timeZone: string, now = new Date()): Promise<SaveOutcome> {
  let sport: GameSport = "other";
  let team: string | null = null;
  if (played.kind === "game") {
    const found = [...await teamsOf(householdId, now)].find(([short]) => short === played.team);
    if (!found) return { saved: "unknown-team", missing: [] };
    [team, sport] = found;
  }
  const [household] = await db.select({ name: householdsTable.name }).from(householdsTable).where(eq(householdsTable.id, householdId)).limit(1);
  const parents = await db.select({ name: familyMembersTable.name }).from(familyMembersTable)
    .where(and(eq(familyMembersTable.householdId, householdId), eq(familyMembersTable.role, "parent")));
  const familyName = familyGreetingName(household?.name, parents.map(parent => parent.name));
  const font = await getClockFont(householdId);
  const day = dateInMaintenanceTimeZone(timeZone, now);
  const showKey = played.kind === "news" ? `news:${day}` : `game:${team}:${played.startsAt!.toISOString()}`;

  return ready(db.transaction(async tx => {
    await lock(tx, householdId);
    await dropOldShows(tx, householdId, now);
    const names = [...new Set(played.lines.flatMap(line => line.ids))];
    const lines = new Map((await tx.select({ lineId: showLinesTable.lineId, text: showLinesTable.text, samples: showLinesTable.samples, bytes: sql<number>`coalesce(octet_length(${showLinesTable.audio}), 0)` })
      .from(showLinesTable).where(and(eq(showLinesTable.householdId, householdId), sql`${showLinesTable.lineId} = ANY (${sql.param(names)}::text[])`)))
      .map(line => [line.lineId, line]));
    const missing = names.filter(name => !lines.has(name));
    // One copy a show, however often it's played, and none again of one a parent deleted.
    const same = await tx.select({ showKey: savedShowsTable.showKey, day: savedShowsTable.day, team: savedShowsTable.team, startsAt: savedShowsTable.startsAt }).from(savedShowsTable)
      .where(and(eq(savedShowsTable.householdId, householdId), eq(savedShowsTable.kind, played.kind)));
    if (same.some(row => row.showKey === showKey || (team !== null && row.team === team && row.startsAt !== null && Math.abs(row.startsAt.getTime() - played.startsAt!.getTime()) < SAME_GAME_MS))) {
      return { saved: "already" as const, missing };
    }
    // `same` has the ones a parent deleted too, so deleting doesn't make room for more.
    if (played.kind === "game" && same.filter(row => row.day === day).length >= GAME_SHOWS_PER_DAY) return { saved: "day-full" as const, missing };
    let bytes = 0;
    const used = new Set<string>();
    const timeline: SavedShowTimeline = { lines: [], cues: played.cues, jumps: played.jumps };
    for (const line of played.lines) {
      const parts = line.ids.flatMap(id => lines.get(id) ?? []);
      // Nothing of the server's own to say for it: left out.
      if (parts.length === 0) continue;
      const ids: string[] = [];
      for (const part of parts) {
        if (part.bytes === 0) continue;
        if (!used.has(part.lineId)) {
          if (bytes + part.bytes > SHOW_AUDIO_MAX) continue;
          used.add(part.lineId);
          bytes += part.bytes;
        }
        ids.push(part.lineId);
      }
      timeline.lines.push({ who: line.who, ...(line.lineup ? { lineup: true as const } : {}), at: line.at, ms: line.ms, text: parts.map(part => part.text).join(" "), ids });
    }
    // Mostly someone else's lines, or ones long gone: not this show.
    if (timeline.lines.length < 2 || timeline.lines.length * 2 < played.lines.length) return { saved: "nothing" as const, missing };
    await tx.insert(savedShowsTable).values({
      householdId, showKey, kind: played.kind, day, familyName, font, team, sport, startsAt: played.startsAt, durationMs: played.ms, timeline, lineIds: [...used], audioBytes: bytes, createdAt: now,
    });
    await tx.execute(sql`
      DELETE FROM saved_shows WHERE id IN (
        SELECT id FROM saved_shows WHERE household_id = ${householdId} AND removed_at IS NULL ORDER BY created_at DESC, id DESC OFFSET ${SHOWS_MAX})`);
    await dropSpareLines(tx, householdId, now);
    return { saved: "saved" as const, missing };
  }));
}

async function dropOldShows(tx: Tx, householdId: number, now: Date): Promise<void> {
  await tx.delete(savedShowsTable).where(and(eq(savedShowsTable.householdId, householdId), lt(savedShowsTable.createdAt, keptSince(now))));
}

// ── Watching ────────────────────────────────────────────────────────────────

const theirs = (householdId: number, now: Date) => and(eq(savedShowsTable.householdId, householdId), isNull(savedShowsTable.removedAt), gt(savedShowsTable.createdAt, keptSince(now)));

const LISTED = {
  id: savedShowsTable.id, kind: savedShowsTable.kind, day: savedShowsTable.day, team: savedShowsTable.team, durationMs: savedShowsTable.durationMs,
  createdAt: savedShowsTable.createdAt, shareExpiresAt: savedShowsTable.shareExpiresAt,
};
export interface ListedShow { id: number; kind: string; day: string; team: string | null; durationMs: number; savedAt: string; /** When its share link ends; null: not shared. */ sharedUntil: string | null }

export async function listSavedShows(householdId: number, now = new Date()): Promise<ListedShow[]> {
  const rows = await ready(db.select(LISTED).from(savedShowsTable).where(theirs(householdId, now)).orderBy(sql`${savedShowsTable.createdAt} DESC`, sql`${savedShowsTable.id} DESC`).limit(SHOWS_MAX).execute());
  return rows.map(({ createdAt, shareExpiresAt, ...row }) => ({ ...row, savedAt: createdAt.toISOString(), sharedUntil: shareExpiresAt && shareExpiresAt > now ? shareExpiresAt.toISOString() : null }));
}

/** What a replay needs, and nothing else: no ids of lines, the household or the show. */
export interface ShowReplay {
  kind: string; day: string; familyName: string | null; font: string; team: string | null; sport: string; ms: number;
  lines: Array<{ who: string; lineup?: true; at: number; ms: number; text: string; clips: number[] }>;
  cues: SavedShowTimeline["cues"]; jumps: number[];
  /** The sound file is these one after another, each this many samples (24 kHz, 4 bits each, whole bytes). 0: that line's sound is gone. */
  clips: number[];
}
type ShowRow = typeof savedShowsTable.$inferSelect;

async function replayOf(row: ShowRow): Promise<ShowReplay> {
  const kept = await db.select({ lineId: showLinesTable.lineId, samples: showLinesTable.samples }).from(showLinesTable)
    .where(and(eq(showLinesTable.householdId, row.householdId), sql`${showLinesTable.lineId} = ANY (${sql.param(row.lineIds)}::text[])`, sql`${showLinesTable.audio} IS NOT NULL`));
  const samples = new Map(kept.map(line => [line.lineId, line.samples]));
  return {
    kind: row.kind, day: row.day, familyName: row.familyName, font: row.font, team: row.team, sport: row.sport, ms: row.durationMs,
    lines: row.timeline.lines.map(({ ids, ...line }) => ({ ...line, clips: ids.map(id => row.lineIds.indexOf(id)).filter(at => at >= 0) })),
    cues: row.timeline.cues, jumps: row.timeline.jumps, clips: row.lineIds.map(id => samples.get(id) ?? 0),
  };
}
async function soundOf(row: ShowRow): Promise<Buffer> {
  const kept = await db.select({ lineId: showLinesTable.lineId, audio: showLinesTable.audio }).from(showLinesTable)
    .where(and(eq(showLinesTable.householdId, row.householdId), sql`${showLinesTable.lineId} = ANY (${sql.param(row.lineIds)}::text[])`));
  const audio = new Map(kept.map(line => [line.lineId, line.audio]));
  return Buffer.concat(row.lineIds.map(id => audio.get(id) ?? Buffer.alloc(0)));
}

async function findShow(householdId: number, id: number, now: Date): Promise<ShowRow | null> {
  const [row] = await ready(db.select().from(savedShowsTable).where(and(theirs(householdId, now), eq(savedShowsTable.id, id))).limit(1).execute());
  return row ?? null;
}
export async function loadSavedShow(householdId: number, id: number, now = new Date()): Promise<ShowReplay | null> {
  const row = await findShow(householdId, id, now);
  return row && replayOf(row);
}
export async function loadSavedShowSound(householdId: number, id: number, now = new Date()): Promise<Buffer | null> {
  const row = await findShow(householdId, id, now);
  return row && soundOf(row);
}

/** Its words, sound and link go now; an empty mark stays so the same show isn't saved again. */
export async function deleteSavedShow(householdId: number, id: number, now = new Date()): Promise<boolean> {
  return ready(db.transaction(async tx => {
    await lock(tx, householdId);
    const [row] = await tx.select({ lineIds: savedShowsTable.lineIds }).from(savedShowsTable).where(and(theirs(householdId, now), eq(savedShowsTable.id, id))).limit(1);
    if (!row) return false;
    await tx.update(savedShowsTable).set({
      removedAt: now, timeline: { lines: [], cues: [], jumps: [] }, lineIds: [], audioBytes: 0, familyName: null, shareHash: null, shareExpiresAt: null,
    }).where(eq(savedShowsTable.id, id));
    // That day's own lines don't wait out their day; the weeks-long fixed ones stay for other shows.
    await tx.update(showLinesTable).set({ keepUntil: new Date(now.getTime() - 1) }).where(and(
      eq(showLinesTable.householdId, householdId), sql`${showLinesTable.lineId} = ANY (${sql.param(row.lineIds)}::text[])`, lt(showLinesTable.keepUntil, new Date(now.getTime() + LINE_WAIT_MS)),
    ));
    await dropSpareLines(tx, householdId, now);
    return true;
  }));
}

// ── Sharing ─────────────────────────────────────────────────────────────────

/** A new link's token, once: only its hash is kept. It replaces the show's last link. */
export async function shareSavedShow(householdId: number, id: number, now = new Date()): Promise<{ token: string; until: string } | null> {
  const row = await findShow(householdId, id, now);
  if (!row) return null;
  const token = newShareToken();
  const until = shareUntil(row.createdAt, now);
  const changed = await db.update(savedShowsTable).set({ shareHash: shareTokenHash(token), shareExpiresAt: until }).where(and(theirs(householdId, now), eq(savedShowsTable.id, id))).returning({ id: savedShowsTable.id });
  return changed.length > 0 ? { token, until: until.toISOString() } : null;
}

export async function stopSharingShow(householdId: number, id: number, now = new Date()): Promise<boolean> {
  const changed = await ready(db.update(savedShowsTable).set({ shareHash: null, shareExpiresAt: null }).where(and(theirs(householdId, now), eq(savedShowsTable.id, id))).returning({ id: savedShowsTable.id }).execute());
  return changed.length > 0;
}

async function findShared(hash: string, now: Date): Promise<ShowRow | null> {
  const [row] = await ready(db.select().from(savedShowsTable).where(and(
    eq(savedShowsTable.shareHash, hash), gt(savedShowsTable.shareExpiresAt, now), isNull(savedShowsTable.removedAt), gt(savedShowsTable.createdAt, keptSince(now)),
  )).limit(1).execute());
  return row ?? null;
}
export async function loadSharedShow(hash: string, now = new Date()): Promise<ShowReplay | null> {
  const row = await findShared(hash, now);
  return row && replayOf(row);
}
export async function loadSharedShowSound(hash: string, now = new Date()): Promise<Buffer | null> {
  const row = await findShared(hash, now);
  return row && soundOf(row);
}

// ── Tidying ─────────────────────────────────────────────────────────────────

/** Every household's old shows and unused lines. Returns how many households had any. */
export async function tidySavedShows(now = new Date()): Promise<number> {
  const due = await db.execute(sql`
    SELECT household_id AS id FROM saved_shows WHERE created_at < ${keptSince(now).toISOString()}::timestamptz
    UNION SELECT household_id FROM show_lines WHERE keep_until < ${now.toISOString()}::timestamptz
    UNION SELECT household_id FROM show_lines GROUP BY household_id HAVING count(*) > ${SPARE_LINES_MAX}`);
  for (const { id } of due.rows as Array<{ id: number }>) {
    await db.transaction(async tx => {
      await lock(tx, id);
      await dropOldShows(tx, id, now);
      await dropSpareLines(tx, id, now);
    });
  }
  return due.rows.length;
}

export function startSavedShowsTidy(log: { info: (data: object, message: string) => void; warn: (data: object, message: string) => void }): void {
  void checkSavingShows();
  const run = () => void tidySavedShows().then(
    households => { if (households) log.info({ event: "saved_shows_tidied", households }, "Saved shows"); },
    err => { if (!isMissingTable(err)) log.warn({ errName: (err as Error)?.name }, "Saved shows tidy failed"); },
  );
  setTimeout(run, 6 * 60_000).unref();
  setInterval(run, 60 * 60_000).unref();
}
