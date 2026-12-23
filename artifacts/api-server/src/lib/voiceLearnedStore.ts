// Where Homie's learned wordings are kept (migration 0143,
// voice_learned_phrases; the rules are lib/voiceLearned.ts). Both wordings
// are sealed together (AES-GCM, VOICE_LEARNED_PURPOSE), bound to their
// household and row key, so a row copied elsewhere won't open. A wording is
// found by an HMAC (SESSION_SECRET) of the household and its kept form, never
// a plain hash, so the table alone says nothing about what was said.
//
// Before 0143 is applied (or without SESSION_SECRET) learning is off: nothing
// is found or kept, and Settings hides the list. Nothing here logs words,
// keys or anything sealed.
import { createHmac } from "node:crypto";
import { db, voiceLearnedPhrasesTable } from "@workspace/db";
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { VOICE_LEARNED_PURPOSE, decryptSecret, encryptSecret } from "./hatchCrypto";
import { AI_EXAMPLE_KINDS, LEARNED_KEEP, LEARNED_PER_DAY, LEARNED_TEXT_MAX, LEARNED_UNUSED_DAYS, MEANING_KINDS, learnedForm, type LearnedPair, type MeaningKind, type SaveOutcome } from "./voiceLearned";

export class VoiceLearnedNeedsMigration extends Error {
  constructor() {
    super("voice_learned_phrases needs migration 0143");
    this.name = "VoiceLearnedNeedsMigration";
  }
}

const missingTable = (err: unknown) => (err as { code?: string })?.code === "42P01"
  || (err as { cause?: { code?: string } })?.cause?.code === "42P01";

function secret(): string | null {
  return process.env.SESSION_SECRET?.trim() || null;
}

/** Lookup key for a wording's kept form in one household: an HMAC, never a plain hash. Null when learning can't run. */
export function learnedKey(householdId: number, form: string, key = secret()): string | null {
  if (!key || !form) return null;
  return createHmac("sha256", key).update(`${VOICE_LEARNED_PURPOSE}\n${householdId}\n${form}`).digest("hex");
}

function seal(householdId: number, rowKey: string, pair: LearnedPair): string | null {
  const key = secret();
  if (!key) return null;
  return encryptSecret(JSON.stringify({ row: `${householdId}:${rowKey}`, said: pair.said, meant: pair.meant }), key, VOICE_LEARNED_PURPOSE);
}

function open(householdId: number, rowKey: string, sealed: string): LearnedPair | null {
  const key = secret();
  if (!key) return null;
  const plain = decryptSecret(sealed, key, VOICE_LEARNED_PURPOSE);
  if (!plain) return null;
  try {
    const parsed = JSON.parse(plain) as { row?: unknown; said?: unknown; meant?: unknown };
    if (parsed.row !== `${householdId}:${rowKey}` || typeof parsed.said !== "string" || typeof parsed.meant !== "string") return null;
    return { said: parsed.said, meant: parsed.meant };
  } catch {
    return null;
  }
}

/** After a "table missing" answer, learning stays off this long before the table is tried again. */
const OFF_RETRY_MS = 5 * 60_000;
let offUntil = 0;
function noteOff(err: unknown): boolean {
  if (!missingTable(err)) return false;
  offUntil = Date.now() + OFF_RETRY_MS;
  return true;
}
const isOff = () => Date.now() < offUntil || !secret();

// Each household's keys, so the many requests that aren't a learned wording
// cost no query. A stale set only ever misses a wording learned in the last
// minute on another server; a deleted one is looked up and not found.
const KEYS_MS = 60_000;
const keySets = new Map<number, { at: number; keys: Promise<Set<string>> }>();
const prunedAt = new Map<number, number>();

// Told when a household's wordings change (learned, deleted, forgotten), so the voice route's cached AI data is read again.
const changeListeners: Array<(householdId: number) => void> = [];
export function onLearnedChange(listener: (householdId: number) => void): void {
  changeListeners.push(listener);
}

function forgetKeys(householdId: number): void {
  keySets.delete(householdId);
  for (const listener of changeListeners) {
    try { listener(householdId); } catch { /* a listener never stops a change */ }
  }
}

/** Deletes the household's wordings nobody has said for LEARNED_UNUSED_DAYS (or, never used, since they were learned). */
async function prune(householdId: number, exec: Pick<typeof db, "execute"> = db): Promise<void> {
  await exec.execute(sql`DELETE FROM voice_learned_phrases
    WHERE household_id = ${householdId}
      AND coalesce(last_used_at, created_at) < now() - make_interval(days => ${LEARNED_UNUSED_DAYS})`);
}

function keysOf(householdId: number): Promise<Set<string>> {
  const now = Date.now();
  const cached = keySets.get(householdId);
  if (cached && now - cached.at < KEYS_MS) return cached.keys;
  const keys = (async () => {
    // At most once a day per household, so unused ones go even if nobody opens Settings.
    if (now - (prunedAt.get(householdId) ?? 0) > 24 * 60 * 60_000) {
      prunedAt.set(householdId, now);
      await prune(householdId);
    }
    const rows = await db.select({ key: voiceLearnedPhrasesTable.phraseKey }).from(voiceLearnedPhrasesTable)
      .where(eq(voiceLearnedPhrasesTable.householdId, householdId));
    return new Set(rows.map(row => row.key));
  })();
  keySets.set(householdId, { at: now, keys });
  keys.catch(() => { if (keySets.get(householdId)?.keys === keys) keySets.delete(householdId); });
  for (const id of keySets.keys()) {
    if (keySets.size <= 200) break;
    if (id !== householdId) keySets.delete(id);
  }
  return keys;
}

export interface FoundLearned extends LearnedPair { id: number }

/** The learned wording these words are (exact match on the kept form), or null. Never throws. */
export async function findLearned(householdId: number, text: string): Promise<FoundLearned | null> {
  try {
    if (isOff()) return null;
    const form = learnedForm(text);
    if (!form || form.length > LEARNED_TEXT_MAX) return null;
    const rowKey = learnedKey(householdId, form);
    if (!rowKey || !(await keysOf(householdId)).has(rowKey)) return null;
    const [row] = await db.select({ id: voiceLearnedPhrasesTable.id, sealed: voiceLearnedPhrasesTable.sealed }).from(voiceLearnedPhrasesTable)
      .where(and(eq(voiceLearnedPhrasesTable.householdId, householdId), eq(voiceLearnedPhrasesTable.phraseKey, rowKey))).limit(1);
    const pair = row ? open(householdId, rowKey, row.sealed) : null;
    return pair && row ? { id: row.id, ...pair } : null;
  } catch (err) {
    noteOff(err);
    return null;
  }
}

/** Counts one use (Settings shows how often; using one keeps it from the 90-day clean-up). Never throws. */
export async function noteLearnedUse(householdId: number, id: number): Promise<void> {
  await db.update(voiceLearnedPhrasesTable)
    .set({ uses: sql`${voiceLearnedPhrasesTable.uses} + 1`, lastUsedAt: sql`now()` })
    .where(and(eq(voiceLearnedPhrasesTable.id, id), eq(voiceLearnedPhrasesTable.householdId, householdId)))
    .catch(noteOff);
}

/**
 * Keeps a pair (already checked by lib/voiceLearned.ts and moderation), with
 * how its meaning ran (`kind`). At most LEARNED_PER_DAY new in 24 hours; past
 * LEARNED_KEEP the least recently used go. A wording already learned is left
 * as it is. One household at a time (an advisory lock), so two requests
 * can't both pass the caps.
 */
export async function saveLearned(householdId: number, pair: LearnedPair, kind: MeaningKind): Promise<SaveOutcome> {
  if (isOff()) return "off";
  if (!MEANING_KINDS.includes(kind)) return "off";
  const form = learnedForm(pair.said);
  const rowKey = learnedKey(householdId, form);
  const sealed = rowKey ? seal(householdId, rowKey, { said: form, meant: pair.meant }) : null;
  if (!rowKey || !sealed) return "off";
  try {
    const outcome = await db.transaction(async tx => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('voice_learned_phrases'), ${householdId})`);
      await prune(householdId, tx);
      const today = await tx.execute(sql`SELECT count(*)::int AS n FROM voice_learned_phrases
        WHERE household_id = ${householdId} AND created_at > now() - interval '1 day'`);
      if (Number((today.rows[0] as { n?: number } | undefined)?.n ?? 0) >= LEARNED_PER_DAY) return "daily_cap" as const;
      const inserted = await tx.insert(voiceLearnedPhrasesTable).values({ householdId, phraseKey: rowKey, sealed, kind })
        .onConflictDoNothing().returning({ id: voiceLearnedPhrasesTable.id });
      if (inserted.length === 0) return "exists" as const;
      await tx.execute(sql`DELETE FROM voice_learned_phrases WHERE id IN (
        SELECT id FROM voice_learned_phrases WHERE household_id = ${householdId}
        ORDER BY coalesce(last_used_at, created_at) DESC, id DESC OFFSET ${LEARNED_KEEP})`);
      return "learned" as const;
    });
    if (outcome === "learned") forgetKeys(householdId);
    return outcome;
  } catch (err) {
    if (noteOff(err)) return "off";
    throw err;
  }
}

/**
 * Up to `max` pairs for the AI step's examples, most recently used or learned
 * first: only those whose meaning ran as a free pattern or an action, never
 * an answer-only one (it could steer what Homie says). Never throws.
 */
export async function learnedExamples(householdId: number, max: number): Promise<LearnedPair[]> {
  try {
    if (isOff()) return [];
    const rows = await db.select({ key: voiceLearnedPhrasesTable.phraseKey, sealed: voiceLearnedPhrasesTable.sealed }).from(voiceLearnedPhrasesTable)
      .where(and(eq(voiceLearnedPhrasesTable.householdId, householdId), inArray(voiceLearnedPhrasesTable.kind, [...AI_EXAMPLE_KINDS])))
      .orderBy(sql`coalesce(${voiceLearnedPhrasesTable.lastUsedAt}, ${voiceLearnedPhrasesTable.createdAt}) DESC`, desc(voiceLearnedPhrasesTable.id))
      .limit(max);
    return rows.flatMap(row => open(householdId, row.key, row.sealed) ?? []);
  } catch (err) {
    noteOff(err);
    return [];
  }
}

export interface LearnedRow extends LearnedPair { id: number; uses: number; createdAt: string; lastUsedAt: string | null }

/** Everything the household's Homie learned, newest first (Settings). Throws VoiceLearnedNeedsMigration before 0143. */
export async function listLearned(householdId: number): Promise<LearnedRow[]> {
  try {
    await prune(householdId);
    const rows = await db.select().from(voiceLearnedPhrasesTable)
      .where(eq(voiceLearnedPhrasesTable.householdId, householdId))
      .orderBy(desc(voiceLearnedPhrasesTable.createdAt), desc(voiceLearnedPhrasesTable.id));
    return rows.flatMap(row => {
      const pair = open(householdId, row.phraseKey, row.sealed);
      return pair ? [{
        id: row.id, ...pair, uses: row.uses,
        createdAt: new Date(row.createdAt).toISOString(),
        lastUsedAt: row.lastUsedAt ? new Date(row.lastUsedAt).toISOString() : null,
      }] : [];
    });
  } catch (err) {
    if (missingTable(err)) throw new VoiceLearnedNeedsMigration();
    throw err;
  }
}

/** Deletes one; false when the household has no such row. */
export async function deleteLearned(householdId: number, id: number): Promise<boolean> {
  try {
    const gone = await db.delete(voiceLearnedPhrasesTable)
      .where(and(eq(voiceLearnedPhrasesTable.id, id), eq(voiceLearnedPhrasesTable.householdId, householdId)))
      .returning({ id: voiceLearnedPhrasesTable.id });
    forgetKeys(householdId);
    return gone.length > 0;
  } catch (err) {
    if (missingTable(err)) throw new VoiceLearnedNeedsMigration();
    throw err;
  }
}

/** Deletes all of the household's; how many went. */
export async function forgetAllLearned(householdId: number): Promise<number> {
  try {
    const gone = await db.delete(voiceLearnedPhrasesTable)
      .where(eq(voiceLearnedPhrasesTable.householdId, householdId))
      .returning({ id: voiceLearnedPhrasesTable.id });
    forgetKeys(householdId);
    return gone.length;
  } catch (err) {
    if (missingTable(err)) throw new VoiceLearnedNeedsMigration();
    throw err;
  }
}

/** Whether learning can run here: the table exists and SESSION_SECRET is set (Settings hides the list otherwise). */
export async function learningReady(): Promise<boolean> {
  if (!secret()) return false;
  try {
    await db.execute(sql`SELECT 1 FROM voice_learned_phrases LIMIT 0`);
    offUntil = 0;
    return true;
  } catch (err) {
    if (noteOff(err)) return false;
    throw err;
  }
}
