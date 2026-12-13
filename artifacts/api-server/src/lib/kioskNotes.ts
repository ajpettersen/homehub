/**
 * The wall screen's family message board. Anyone at the screen (which has no
 * sign-in) leaves a short note everyone sees, from one of the household's
 * people or from "Someone". Every note passes the same plain-words check and
 * OpenAI moderation (failing closed) as a kid's grocery ask before it's saved.
 *
 * Limits: a quick per-minute limiter in memory, then (in the database, under
 * a per-household lock) at most NOTES_PER_DAY new notes in 24 hours. The
 * screen shows the newest NOTES_SHOWN; older ones are deleted once they're
 * past a day (they still count toward the day's cap until then), and every
 * note is deleted after NOTE_DAYS days. A household admin can delete one,
 * clear the board or switch it off in the app. Never log a note's text.
 */
import { and, count, desc, eq, gte, inArray, lt, notInArray, sql } from "drizzle-orm";
import { db, familyMembersTable, kioskNotesSettingsTable, kioskNotesTable } from "@workspace/db";
import { openai } from "@workspace/integrations-openai-ai-server";
import { cleanScreenText } from "./kidScreenRequests";
import { isFlagged, type VoiceAiClient } from "./voiceAi";
import { SlidingWindowLimiter, takeVoiceSlot, type LimitRule } from "./voiceLimits";

export const NOTE_MAX = 80;
export const NOTES_SHOWN = 12;
export const NOTES_PER_DAY = 20;
export const NOTE_DAYS = 7;
/** First half of the advisory lock key that serialises one household's new notes. */
const NOTES_LOCK_KEY = 64_002;
type Executor = typeof db | Parameters<Parameters<typeof db["transaction"]>[0]>[0];
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

/** Before the database's own count: slows a screen that's being tapped in a loop, and caps moderation calls server-wide. */
export const NOTE_LIMITS: LimitRule[] = [
  { limiter: new SlidingWindowLimiter(6, MINUTE), perHousehold: true },
  { limiter: new SlidingWindowLimiter(300, DAY), perHousehold: false },
];

/** Postgres's error code, also when Drizzle wraps the error (it's then on `cause`). */
function errorCode(err: unknown): string | undefined {
  const e = err as { code?: string; cause?: { code?: string } } | null;
  return e?.code ?? e?.cause?.code;
}

/** The table doesn't exist until migration 0091 runs. */
export function notesNeedMigration(err: unknown): boolean {
  return errorCode(err) === "42P01";
}

/** True when moderation flags the text. Throws when moderation can't answer (then nothing is saved). */
export type NoteModerator = (texts: string[]) => Promise<boolean>;

/** OpenAI moderation (free). A failure throws, so the screen can say "try again later" rather than "different words". */
export const moderateNoteText: NoteModerator = texts => {
  const client: Pick<VoiceAiClient, "moderations"> = {
    moderations: { create: (body, options) => openai.moderations.create(body, options) },
  };
  // Only moderation is used here; the Responses half is never called.
  return isFlagged(client as VoiceAiClient, texts);
};

/** The table is there (migration 0091 has run). */
async function notesTableReady(ex: Executor): Promise<boolean> {
  const result = await ex.execute(sql`SELECT to_regclass('kiosk_notes') IS NOT NULL AS ready`);
  return (result.rows[0] as { ready?: boolean } | undefined)?.ready === true;
}

export interface NotePerson { id: string; name: string; color: string | null; initials: string | null }
export interface ScreenNote { id: string; text: string; authorName: string | null; authorColor: string | null; authorInitials: string | null; createdAt: string }
export interface NotesBoard { enabled: boolean; notes: ScreenNote[] }

/** Whether the board is on: no row (or no table yet) means on. */
export async function notesEnabled(householdId: number, ex: Executor = db): Promise<boolean> {
  try {
    const [row] = await ex.select({ enabled: kioskNotesSettingsTable.enabled }).from(kioskNotesSettingsTable)
      .where(eq(kioskNotesSettingsTable.householdId, householdId)).limit(1);
    return row?.enabled ?? true;
  } catch (err) {
    if (notesNeedMigration(err)) return true;
    throw err;
  }
}

export async function setNotesEnabled(householdId: number, enabled: boolean, ex: Executor = db): Promise<void> {
  await ex.execute(sql`
    INSERT INTO kiosk_notes_settings (household_id, enabled, updated_at)
    VALUES (${householdId}, ${enabled}, now())
    ON CONFLICT (household_id) DO UPDATE SET enabled = EXCLUDED.enabled, updated_at = now()`);
}

/** The newest notes still in date, newest first, with who wrote them. */
export async function listNotes(householdId: number, ex: Executor = db, now = new Date()): Promise<ScreenNote[]> {
  const rows = await ex.select({
    id: kioskNotesTable.id,
    text: kioskNotesTable.text,
    createdAt: kioskNotesTable.createdAt,
    name: familyMembersTable.name,
    color: familyMembersTable.color,
    initials: familyMembersTable.avatarInitials,
  }).from(kioskNotesTable)
    .leftJoin(familyMembersTable, eq(familyMembersTable.id, kioskNotesTable.memberId))
    .where(and(
      eq(kioskNotesTable.householdId, householdId),
      gte(kioskNotesTable.createdAt, new Date(now.getTime() - NOTE_DAYS * DAY)),
    ))
    .orderBy(desc(kioskNotesTable.createdAt), desc(kioskNotesTable.id))
    .limit(NOTES_SHOWN);
  return rows.map(row => ({
    id: String(row.id),
    text: row.text,
    authorName: row.name ?? null,
    authorColor: row.color ?? null,
    authorInitials: row.initials ?? null,
    createdAt: row.createdAt.toISOString(),
  }));
}

/** For the wall screen's summary: the board, or null when it's off. Never fails the summary. */
export async function screenBoard(householdId: number): Promise<NotesBoard> {
  const enabled = await notesEnabled(householdId);
  if (!enabled) return { enabled: false, notes: [] };
  try {
    return { enabled: true, notes: await listNotes(householdId) };
  } catch (err) {
    if (notesNeedMigration(err)) return { enabled: false, notes: [] };
    throw err;
  }
}

export type AddNoteResult =
  | { ok: true; note: ScreenNote }
  | { ok: false; status: number; error: string };

/**
 * A note left at the wall. `memberId` null means "Someone"; otherwise it must
 * be one of this household's people (a parent or a child, never a pet).
 */
export async function addNote(
  args: { householdId: number; memberId: number | null; text: unknown },
  moderate: NoteModerator = moderateNoteText,
  limits: LimitRule[] = NOTE_LIMITS,
  ex: Executor = db,
): Promise<AddNoteResult> {
  const text = cleanScreenText(args.text, NOTE_MAX);
  if (!text) return { ok: false, status: 400, error: `Use plain words, up to ${NOTE_MAX} letters.` };
  // Before migration 0091, say so without spending a moderation call.
  if (!(await notesTableReady(ex))) return { ok: false, status: 503, error: "The message board isn't ready yet. Ask a parent." };
  if (!(await notesEnabled(args.householdId, ex))) return { ok: false, status: 403, error: "The message board is switched off." };
  // Counted before the moderation call, flagged or not, so a screen can't loop it.
  if (!takeVoiceSlot(limits, args.householdId)) {
    return { ok: false, status: 429, error: "Slow down a little and try again in a minute." };
  }
  const findAuthor: Promise<{ id: number; name: string; color: string | null; initials: string | null } | null | undefined> = args.memberId === null
    ? Promise.resolve(null)
    : ex.select({ id: familyMembersTable.id, name: familyMembersTable.name, color: familyMembersTable.color, initials: familyMembersTable.avatarInitials })
      .from(familyMembersTable).where(and(
        eq(familyMembersTable.id, args.memberId),
        eq(familyMembersTable.householdId, args.householdId),
        inArray(familyMembersTable.role, ["parent", "child"]),
      )).limit(1).then(rows => rows[0] ?? undefined);
  // Who it's from first (a quick lookup), so a request that will be refused never reaches moderation.
  const author = await findAuthor;
  if (author === undefined) return { ok: false, status: 404, error: "Pick who it's from again." };
  const flagged = await moderate([text]).catch(() => null);
  // Moderation couldn't answer: nothing unchecked goes up.
  if (flagged === null) return { ok: false, status: 503, error: "The board can't check notes right now. Try again in a little while." };
  if (flagged) return { ok: false, status: 422, error: "That note can't go on the board. Try different words." };
  const outcome = await ex.transaction(async tx => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(${NOTES_LOCK_KEY}, ${args.householdId})`);
    const now = Date.now();
    const dayAgo = new Date(now - DAY);
    const [recent] = await tx.select({ n: count() }).from(kioskNotesTable).where(and(
      eq(kioskNotesTable.householdId, args.householdId),
      gte(kioskNotesTable.createdAt, dayAgo),
    ));
    if ((recent?.n ?? 0) >= NOTES_PER_DAY) return "daily" as const;
    const [row] = await tx.insert(kioskNotesTable).values({
      householdId: args.householdId,
      memberId: author?.id ?? null,
      text,
    }).returning({ id: kioskNotesTable.id, createdAt: kioskNotesTable.createdAt });
    // Tidy up: anything past NOTE_DAYS, and anything off the board that's over a day old.
    await tx.delete(kioskNotesTable).where(and(
      eq(kioskNotesTable.householdId, args.householdId),
      lt(kioskNotesTable.createdAt, new Date(now - NOTE_DAYS * DAY)),
    ));
    const shown = tx.select({ id: kioskNotesTable.id }).from(kioskNotesTable)
      .where(eq(kioskNotesTable.householdId, args.householdId))
      .orderBy(desc(kioskNotesTable.createdAt), desc(kioskNotesTable.id)).limit(NOTES_SHOWN);
    await tx.delete(kioskNotesTable).where(and(
      eq(kioskNotesTable.householdId, args.householdId),
      lt(kioskNotesTable.createdAt, dayAgo),
      notInArray(kioskNotesTable.id, shown),
    ));
    return row;
  });
  if (outcome === "daily") return { ok: false, status: 429, error: `That's ${NOTES_PER_DAY} notes today. Try again tomorrow.` };
  return {
    ok: true,
    note: {
      id: String(outcome.id),
      text,
      authorName: author?.name ?? null,
      authorColor: author?.color ?? null,
      authorInitials: author?.initials ?? null,
      createdAt: outcome.createdAt.toISOString(),
    },
  };
}

/** A household admin deletes one note. False if it wasn't there. */
export async function deleteNote(householdId: number, id: number, ex: Executor = db): Promise<boolean> {
  const rows = await ex.delete(kioskNotesTable)
    .where(and(eq(kioskNotesTable.householdId, householdId), eq(kioskNotesTable.id, id)))
    .returning({ id: kioskNotesTable.id });
  return rows.length > 0;
}

/** A household admin clears the whole board. */
export async function clearNotes(householdId: number, ex: Executor = db): Promise<number> {
  const rows = await ex.delete(kioskNotesTable).where(eq(kioskNotesTable.householdId, householdId)).returning({ id: kioskNotesTable.id });
  return rows.length;
}
