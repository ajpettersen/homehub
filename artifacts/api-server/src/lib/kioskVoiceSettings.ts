import { db, kioskVoiceSettingsTable } from "@workspace/db";
import { eq, sql } from "drizzle-orm";
import { FIXED_VOICE } from "./wallScreenFixed";
import { DEFAULT_SPEECH_VOICE, TABLET_VOICE, isSpeechVoice, type SpeechChoice, type SpeechVoice } from "./voiceSpeech";

export interface VoiceSettings {
  /** Whether voice may answer general questions with AI. On unless a household admin turned it off. */
  generalQuestions: boolean;
  /** The OpenAI voice the server makes speech in (the default one when the tablet's own voice is chosen). */
  speechVoice: SpeechVoice;
  /** What Settings → Voice has chosen: an OpenAI voice, or "tablet" (the wall screen app speaks by itself). */
  speechChoice: SpeechChoice;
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

/**
 * The voice settings. General questions, online lookups and cabin guest
 * arrivals are always on since the 2026-12-15 Settings clean-up
 * (lib/wallScreenFixed.ts; their columns are left unread); only the speaking
 * voice is still a choice.
 */
export async function getVoiceSettings(householdId: number): Promise<VoiceSettings> {
  let speechVoice: string | null | undefined;
  try {
    const rows = await db.select({ speechVoice: kioskVoiceSettingsTable.speechVoice }).from(kioskVoiceSettingsTable)
      .where(eq(kioskVoiceSettingsTable.householdId, householdId));
    speechVoice = rows[0]?.speechVoice;
  } catch (err) {
    // Before migration 0048 (no table) or 0054 (no column) the default voice applies.
    const code = errorCode(err) ?? (err as { cause?: { code?: string } })?.cause?.code;
    if (code !== "42P01" && code !== "42703") logReadError(err);
  }
  const voice = isSpeechVoice(speechVoice) ? speechVoice : DEFAULT_SPEECH_VOICE;
  return {
    ...FIXED_VOICE,
    speechVoice: voice,
    speechChoice: speechVoice === TABLET_VOICE ? TABLET_VOICE : voice,
  };
}

export async function getVoiceGeneralQuestions(_householdId: number): Promise<boolean> {
  return FIXED_VOICE.generalQuestions;
}

export class VoiceSettingsNeedMigration extends Error {}

export async function saveVoiceSpeechVoice(householdId: number, speechVoice: SpeechChoice): Promise<void> {
  await db.execute(sql`
    INSERT INTO kiosk_voice_settings (household_id, speech_voice, updated_at)
    VALUES (${householdId}, ${speechVoice}, now())
    ON CONFLICT (household_id) DO UPDATE SET speech_voice = EXCLUDED.speech_voice, updated_at = now()`)
    .catch(err => {
      if (errorCode(err) === "42703") throw new VoiceSettingsNeedMigration("Migration 0054 hasn't been applied");
      throw err;
    });
}
