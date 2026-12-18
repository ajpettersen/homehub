// How the wall screen knew who a voice grocery ask is from, or a voice
// reminder is for: the name was said ("said"), Homie guessed it from a taught
// voice saying the wake name ("voice"), or someone answered "Who's asking?" /
// "Who's the reminder for?" ("answer"). Kitchen and Calendar → Reminders show
// a guess as "Holden (by voice)", so a parent can tell it from a name said.
//
// A label for parents only: nothing reads it to decide anything. Kept in its
// own table (migration 0135), so every other read of grocery asks and
// reminders works whether or not it has been applied; before it is, nothing
// is marked and reads come back empty. Never throws: a mark that can't be
// saved never undoes the ask or reminder it describes.
import { db, voiceAskerMarksTable, type VoiceAskerSource } from "@workspace/db";
import { and, eq, inArray } from "drizzle-orm";

export type { VoiceAskerSource };

type Db = typeof db;
type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

function errorCode(err: unknown): string | undefined {
  return (err as { code?: string; cause?: { code?: string } })?.code ?? (err as { cause?: { code?: string } })?.cause?.code;
}

// Failures go to the app's logger (routes/kioskVoice.ts connects it); this
// module stays free of it so tests that file asks can load it.
let report: (what: string, info: { errName?: string; errCode?: string }) => void = () => {};
export function onAskerMarkError(reporter: typeof report) {
  report = reporter;
}

function quietly(err: unknown, what: string) {
  // 42P01: migration 0135 not applied yet. Anything else: the error's name and code only.
  if (errorCode(err) !== "42P01") report(what, { errName: (err as Error)?.name, errCode: errorCode(err) });
}

/** Marks how a grocery ask's asker was known (replacing an earlier mark). */
export async function markGroceryAsker(householdId: number, requestId: number, source: VoiceAskerSource): Promise<void> {
  try {
    await db.insert(voiceAskerMarksTable)
      .values({ householdId, groceryRequestId: requestId, source })
      .onConflictDoUpdate({ target: voiceAskerMarksTable.groceryRequestId, set: { source } });
  } catch (err) {
    quietly(err, "Couldn't mark how a grocery ask's asker was known");
  }
}

/**
 * The same mark, written inside the transaction that files the ask (in a
 * savepoint, so a missing table can't undo it): a parent's push or Kitchen
 * never sees a guessed asker without its "(by voice)".
 */
export async function markGroceryAskerIn(tx: Tx, householdId: number, requestId: number, source: VoiceAskerSource): Promise<void> {
  try {
    await tx.transaction(savepoint => savepoint.insert(voiceAskerMarksTable)
      .values({ householdId, groceryRequestId: requestId, source })
      .onConflictDoUpdate({ target: voiceAskerMarksTable.groceryRequestId, set: { source } }));
  } catch (err) {
    quietly(err, "Couldn't mark how a grocery ask's asker was known");
  }
}

/** Which of these grocery asks (any household) had their asker guessed by voice. Empty before 0135. */
export async function guessedGroceryAsks(requestIds: number[]): Promise<Set<number>> {
  const out = new Set<number>();
  if (requestIds.length === 0) return out;
  try {
    const rows = await db.select({ id: voiceAskerMarksTable.groceryRequestId })
      .from(voiceAskerMarksTable)
      .where(and(inArray(voiceAskerMarksTable.groceryRequestId, requestIds), eq(voiceAskerMarksTable.source, "voice")));
    for (const row of rows) if (row.id !== null) out.add(row.id);
  } catch (err) {
    quietly(err, "Couldn't read which grocery askers were guessed");
  }
  return out;
}

/** Marks how a voice reminder's person was known, for each reminder row (replacing earlier marks). */
export async function markReminderWho(householdId: number, reminderIds: number[], source: VoiceAskerSource): Promise<void> {
  if (reminderIds.length === 0) return;
  try {
    for (const reminderId of reminderIds) {
      await db.insert(voiceAskerMarksTable)
        .values({ householdId, reminderId, source })
        .onConflictDoUpdate({ target: voiceAskerMarksTable.reminderId, set: { source } });
    }
  } catch (err) {
    quietly(err, "Couldn't mark how a voice reminder's person was known");
  }
}

/** A parent picked the reminder's person in the app: its mark no longer applies. */
export async function clearReminderWho(householdId: number, reminderId: number): Promise<void> {
  try {
    await db.delete(voiceAskerMarksTable)
      .where(and(eq(voiceAskerMarksTable.householdId, householdId), eq(voiceAskerMarksTable.reminderId, reminderId)));
  } catch (err) {
    quietly(err, "Couldn't clear how a reminder's person was known");
  }
}

/** Each grocery ask's mark, for this household's asks only. Empty before 0135. */
export async function groceryAskerSources(householdId: number, requestIds: number[]): Promise<Map<number, VoiceAskerSource>> {
  const out = new Map<number, VoiceAskerSource>();
  if (requestIds.length === 0) return out;
  try {
    const rows = await db.select({ id: voiceAskerMarksTable.groceryRequestId, source: voiceAskerMarksTable.source })
      .from(voiceAskerMarksTable)
      .where(and(eq(voiceAskerMarksTable.householdId, householdId), inArray(voiceAskerMarksTable.groceryRequestId, requestIds)));
    for (const row of rows) if (row.id !== null && isSource(row.source)) out.set(row.id, row.source);
  } catch (err) {
    quietly(err, "Couldn't read how grocery askers were known");
  }
  return out;
}

/** Each reminder's mark, for this household's reminders only. Empty before 0135. */
export async function reminderWhoSources(householdId: number, reminderIds: number[]): Promise<Map<number, VoiceAskerSource>> {
  const out = new Map<number, VoiceAskerSource>();
  if (reminderIds.length === 0) return out;
  try {
    const rows = await db.select({ id: voiceAskerMarksTable.reminderId, source: voiceAskerMarksTable.source })
      .from(voiceAskerMarksTable)
      .where(and(eq(voiceAskerMarksTable.householdId, householdId), inArray(voiceAskerMarksTable.reminderId, reminderIds)));
    for (const row of rows) if (row.id !== null && isSource(row.source)) out.set(row.id, row.source);
  } catch (err) {
    quietly(err, "Couldn't read how reminders' people were known");
  }
  return out;
}

function isSource(value: string): value is VoiceAskerSource {
  return value === "said" || value === "voice" || value === "answer";
}
