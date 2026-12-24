import { db } from "@workspace/db";
import { sql } from "drizzle-orm";
import { FIXED_VOICE } from "./wallScreenFixed";
import {
  DEFAULT_SPEECH_STYLE, DEFAULT_SPEECH_VOICE, TABLET_VOICE, isSpeechStyle, isSpeechVoice,
  type SpeechChoice, type SpeechSound, type SpeechStyle, type SpeechVoice,
} from "./voiceSpeech";

export interface VoiceSettings {
  /** Whether voice may answer general questions with AI. On unless a household admin turned it off. */
  generalQuestions: boolean;
  /** The OpenAI voice the server makes speech in (the default one when the tablet's own voice is chosen). */
  speechVoice: SpeechVoice;
  /** What Settings → Voice has chosen: an OpenAI voice, or "tablet" (the wall screen app speaks by itself). */
  speechChoice: SpeechChoice;
  /** Homie's style (Settings → Voice): "calm" (the default, and before migration 0149) or "hype". */
  speechStyle: SpeechStyle;
  /** Whether voice may look things up online (only with general questions on). On unless turned off. */
  webLookups: boolean;
  /** Whether voice may say when rental guests arrive. On unless turned off (AJ, 2026-12-15). */
  guestArrivals: boolean;
}

/** The database, or a transaction on it (tests run in a throwaway schema). */
type Executor = typeof db | Parameters<Parameters<typeof db["transaction"]>[0]>[0];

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
 * (lib/wallScreenFixed.ts; their columns are left unread); the speaking
 * voice and Homie's style are still choices.
 */
export async function getVoiceSettings(householdId: number, ex: Executor = db): Promise<VoiceSettings> {
  let speechVoice: unknown;
  let speechStyle: unknown;
  try {
    // The whole row as JSON, so a column a migration hasn't added yet (speech_style, 0149) just reads as
    // missing instead of failing the voice choice with it. One query either way.
    const result = await ex.execute(sql`
      SELECT to_jsonb(s) AS settings FROM kiosk_voice_settings s WHERE s.household_id = ${householdId}`);
    const settings = (result.rows[0] as { settings?: Record<string, unknown> | null } | undefined)?.settings ?? null;
    speechVoice = settings?.speech_voice;
    speechStyle = settings?.speech_style;
  } catch (err) {
    // Before migration 0048 (no table) the defaults apply.
    const code = errorCode(err) ?? (err as { cause?: { code?: string } })?.cause?.code;
    if (code !== "42P01") logReadError(err);
  }
  const voice = isSpeechVoice(speechVoice) ? speechVoice : DEFAULT_SPEECH_VOICE;
  return {
    ...FIXED_VOICE,
    speechVoice: voice,
    speechChoice: speechVoice === TABLET_VOICE ? TABLET_VOICE : voice,
    speechStyle: isSpeechStyle(speechStyle) ? speechStyle : DEFAULT_SPEECH_STYLE,
  };
}

/** The voice and style the server makes speech in (the default voice when the tablet's own voice is chosen). */
export function speechSoundOf(settings: Pick<VoiceSettings, "speechVoice" | "speechStyle">): SpeechSound {
  return { voice: settings.speechVoice, style: settings.speechStyle };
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

/** Saving the style needs migration 0149 (the speech_style column). */
export class VoiceStyleNeedsMigration extends Error {}

export async function saveVoiceSpeechStyle(householdId: number, speechStyle: SpeechStyle, ex: Executor = db): Promise<void> {
  await ex.execute(sql`
    INSERT INTO kiosk_voice_settings (household_id, speech_style, updated_at)
    VALUES (${householdId}, ${speechStyle}, now())
    ON CONFLICT (household_id) DO UPDATE SET speech_style = EXCLUDED.speech_style, updated_at = now()`)
    .catch(err => {
      const code = errorCode(err) ?? (err as { cause?: { code?: string } })?.cause?.code;
      if (code === "42703" || code === "42P01") throw new VoiceStyleNeedsMigration("Migration 0149 hasn't been applied");
      throw err;
    });
}
