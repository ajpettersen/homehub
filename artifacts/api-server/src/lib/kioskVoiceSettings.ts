import { db, kioskVoiceSettingsTable } from "@workspace/db";
import { eq, sql } from "drizzle-orm";
import { DEFAULT_SPEECH_VOICE, isSpeechVoice, type SpeechVoice } from "./voiceSpeech";

export interface VoiceSettings {
  /** Whether voice may answer general questions with AI. On unless a household admin turned it off. */
  generalQuestions: boolean;
  /** The voice the screen speaks in. */
  speechVoice: SpeechVoice;
  /** Whether voice may look things up online (only with general questions on). On unless turned off. */
  webLookups: boolean;
  /** Whether voice may say when rental guests arrive. On unless turned off (AJ, 2026-12-15). */
  guestArrivals: boolean;
}

function errorCode(err: unknown): string | undefined {
  return (err as { code?: string })?.code;
}

function logReadError(err: unknown) {
  // (Not the shared logger: importing it here would start pino's worker in unit tests.)
  console.error("Failed to read wall screen voice settings", errorCode(err) ?? (err as Error)?.message);
}

export async function getVoiceSettings(householdId: number): Promise<VoiceSettings> {
  const where = eq(kioskVoiceSettingsTable.householdId, householdId);
  const t = kioskVoiceSettingsTable;
  type Row = { generalQuestions: boolean; speechVoice?: string | null; webLookups?: boolean; guestArrivals?: boolean };
  // Newest columns first; each missing column (42703: a migration not applied
  // yet) drops back to the reads before it, and its default applies.
  const reads: Array<() => Promise<Row[]>> = [
    () => db.select({ generalQuestions: t.generalQuestions, speechVoice: t.speechVoice, webLookups: t.webLookups, guestArrivals: t.guestArrivals }).from(t).where(where), // 0117
    () => db.select({ generalQuestions: t.generalQuestions, speechVoice: t.speechVoice, webLookups: t.webLookups }).from(t).where(where), // 0100
    () => db.select({ generalQuestions: t.generalQuestions, speechVoice: t.speechVoice }).from(t).where(where), // 0054
    () => db.select({ generalQuestions: t.generalQuestions }).from(t).where(where), // 0048
  ];
  let row: Row | null = null;
  for (const read of reads) {
    try {
      row = (await read())[0] ?? null;
      break;
    } catch (err) {
      if (errorCode(err) === "42703") continue;
      // Before migration 0048 the table doesn't exist yet: the defaults apply.
      if (errorCode(err) !== "42P01") logReadError(err);
      break;
    }
  }
  return {
    generalQuestions: row?.generalQuestions ?? true,
    speechVoice: isSpeechVoice(row?.speechVoice) ? row.speechVoice : DEFAULT_SPEECH_VOICE,
    webLookups: row?.webLookups ?? true,
    guestArrivals: row?.guestArrivals ?? true,
  };
}

export async function getVoiceGeneralQuestions(householdId: number): Promise<boolean> {
  return (await getVoiceSettings(householdId)).generalQuestions;
}

// Each save names only its own column (Drizzle's insert would name every
// column, so saving the general-questions switch would fail until 0054 runs).
export async function saveVoiceGeneralQuestions(householdId: number, generalQuestions: boolean): Promise<void> {
  await db.execute(sql`
    INSERT INTO kiosk_voice_settings (household_id, general_questions, updated_at)
    VALUES (${householdId}, ${generalQuestions}, now())
    ON CONFLICT (household_id) DO UPDATE SET general_questions = EXCLUDED.general_questions, updated_at = now()`);
}

export class VoiceSettingsNeedMigration extends Error {}

export async function saveVoiceSpeechVoice(householdId: number, speechVoice: SpeechVoice): Promise<void> {
  await db.execute(sql`
    INSERT INTO kiosk_voice_settings (household_id, speech_voice, updated_at)
    VALUES (${householdId}, ${speechVoice}, now())
    ON CONFLICT (household_id) DO UPDATE SET speech_voice = EXCLUDED.speech_voice, updated_at = now()`)
    .catch(err => {
      if (errorCode(err) === "42703") throw new VoiceSettingsNeedMigration("Migration 0054 hasn't been applied");
      throw err;
    });
}

export async function saveVoiceWebLookups(householdId: number, webLookups: boolean): Promise<void> {
  await db.execute(sql`
    INSERT INTO kiosk_voice_settings (household_id, web_lookups, updated_at)
    VALUES (${householdId}, ${webLookups}, now())
    ON CONFLICT (household_id) DO UPDATE SET web_lookups = EXCLUDED.web_lookups, updated_at = now()`)
    .catch(err => {
      if (errorCode(err) === "42703") throw new WebLookupsNeedMigration("Migration 0100 hasn't been applied");
      throw err;
    });
}

export class WebLookupsNeedMigration extends Error {}

export class GuestArrivalsNeedMigration extends Error {}

export async function saveVoiceGuestArrivals(householdId: number, guestArrivals: boolean): Promise<void> {
  await db.execute(sql`
    INSERT INTO kiosk_voice_settings (household_id, guest_arrivals, updated_at)
    VALUES (${householdId}, ${guestArrivals}, now())
    ON CONFLICT (household_id) DO UPDATE SET guest_arrivals = EXCLUDED.guest_arrivals, updated_at = now()`)
    .catch(err => {
      if (errorCode(err) === "42703") throw new GuestArrivalsNeedMigration("Migration 0117 hasn't been applied");
      throw err;
    });
}

/** What the voice model reads for cabin_stays when a parent turned it off: no dates at all. */
export const STAYS_OFF_NOTE = "Rental guests' dates are turned off for the wall screen. Say only: I can't share that here.";

/**
 * Whether voice may say when rental guests arrive: on unless a parent turned it
 * off, and on before migration 0117 (or 0048). Any other failure to read it
 * counts as off, so a database hiccup never shares dates a parent switched off.
 */
export async function voiceMayShareStays(householdId: number): Promise<boolean> {
  try {
    const rows = await db.select({ on: kioskVoiceSettingsTable.guestArrivals }).from(kioskVoiceSettingsTable)
      .where(eq(kioskVoiceSettingsTable.householdId, householdId));
    return rows[0]?.on ?? true;
  } catch (err) {
    const code = errorCode(err) ?? (err as { cause?: { code?: string } })?.cause?.code;
    return code === "42703" || code === "42P01";
  }
}
