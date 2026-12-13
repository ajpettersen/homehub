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
  const row: { generalQuestions: boolean; speechVoice: string | null; webLookups?: boolean } | null = await db.select({
    generalQuestions: kioskVoiceSettingsTable.generalQuestions,
    speechVoice: kioskVoiceSettingsTable.speechVoice,
    webLookups: kioskVoiceSettingsTable.webLookups,
  })
    .from(kioskVoiceSettingsTable).where(where)
    .then(rows => rows[0] ?? null)
    .catch(async err => {
      // Before migration 0100 there's no web_lookups column (the default, on, applies).
      if (errorCode(err) === "42703") {
        const withVoice = await db.select({ generalQuestions: kioskVoiceSettingsTable.generalQuestions, speechVoice: kioskVoiceSettingsTable.speechVoice })
          .from(kioskVoiceSettingsTable).where(where)
          .then(rows => rows[0] ?? null)
          .catch(inner => ({ failed: inner as unknown }));
        if (!withVoice || !("failed" in withVoice)) return withVoice;
        err = withVoice.failed;
      }
      // Before migration 0054 there's no speech_voice column: read what there is.
      if (errorCode(err) === "42703") {
        return db.select({ generalQuestions: kioskVoiceSettingsTable.generalQuestions })
          .from(kioskVoiceSettingsTable).where(where)
          .then(rows => (rows[0] ? { ...rows[0], speechVoice: null } : null))
          .catch(inner => {
            if (errorCode(inner) !== "42P01") logReadError(inner);
            return null;
          });
      }
      // Before migration 0048 the table doesn't exist yet: the defaults apply.
      if (errorCode(err) !== "42P01") logReadError(err);
      return null;
    });
  return {
    generalQuestions: row?.generalQuestions ?? true,
    speechVoice: isSpeechVoice(row?.speechVoice) ? row.speechVoice : DEFAULT_SPEECH_VOICE,
    webLookups: row?.webLookups ?? true,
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
