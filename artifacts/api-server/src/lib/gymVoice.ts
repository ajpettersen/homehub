import { sql } from "drizzle-orm";
import { db } from "@workspace/db";
import type { VoiceSettings } from "./kioskVoiceSettings";
import {
  DEFAULT_SPEECH_VOICE, TABLET_VOICE, isSpeechChoice, isSpeechStyle, isSpeechVoice,
  type SpeechChoice, type SpeechSound, type SpeechStyle,
} from "./voiceSpeech";

// A gym screen's own voice (migration 0152; AJ, 2026-12-24: a different voice
// on the little Homie than the kitchen's, or the same). The gym screen says
// one kind of line, a kid's congratulations when they finish their workout
// (routes/kioskGymSpeech.ts). A household admin picks its voice and Homie's
// style on the screen's row in Settings → Wall screen → Screens: each is the
// gym's own, or null, "Same as the kitchen", which follows Settings → Voice
// (kiosk_voice_settings) as it is now and after it changes.

/** A gym screen's own picks: null is "Same as the kitchen". */
export interface GymVoiceChoice {
  voice: SpeechChoice | null;
  style: SpeechStyle | null;
}

export const SAME_AS_KITCHEN: GymVoiceChoice = Object.freeze({ voice: null, style: null });

/** Saving needs migration 0152 (and 0148 before it). */
export class GymVoiceNeedsMigration extends Error {}

/** The database, or a transaction on it (tests run in a throwaway schema). */
type Executor = typeof db | Parameters<Parameters<typeof db["transaction"]>[0]>[0];

function errorCode(err: unknown): string | undefined {
  return (err as { code?: string })?.code ?? (err as { cause?: { code?: string } })?.cause?.code;
}

/** A stored row's picks. Anything not on today's lists (a voice since retired) reads as "Same as the kitchen". */
function choiceOf(row: Record<string, unknown> | null | undefined): GymVoiceChoice {
  const voice = row?.speech_voice;
  const style = row?.speech_style;
  return { voice: isSpeechChoice(voice) ? voice : null, style: isSpeechStyle(style) ? style : null };
}

/**
 * The screen's picks: "Same as the kitchen" with no row, before 0152 (no
 * columns) and before 0148 (no table). Other database errors throw.
 */
export async function readGymVoice(screenId: string, householdId: number, ex: Executor = db): Promise<GymVoiceChoice> {
  try {
    // The whole row as JSON, so columns 0152 hasn't added yet read as missing (as lib/kioskVoiceSettings.ts does).
    const result = await ex.execute(sql`
      SELECT to_jsonb(s) AS settings FROM kiosk_gym_settings s
      WHERE s.screen_id = ${screenId} AND s.household_id = ${householdId}`);
    return choiceOf((result.rows[0] as { settings?: Record<string, unknown> | null } | undefined)?.settings);
  } catch (err) {
    if (errorCode(err) === "42P01") return SAME_AS_KITCHEN;
    throw err;
  }
}

/**
 * Every screen's picks in the household, for Settings, and whether 0152 is
 * in (`ready`; before it Settings says the voice needs a database update).
 */
export async function listGymVoices(householdId: number, ex: Executor = db): Promise<{ ready: boolean; voices: Map<string, GymVoiceChoice> }> {
  // Whether the table and both columns are there: a catalog read, which never fails for a missing one.
  const columns = await ex.execute(sql`
    SELECT count(*)::int AS n FROM pg_attribute
    WHERE attrelid = to_regclass('kiosk_gym_settings') AND attname IN ('speech_voice', 'speech_style') AND attnum > 0 AND NOT attisdropped`);
  const ready = Number((columns.rows[0] as { n?: unknown } | undefined)?.n) === 2;
  if (!ready) return { ready, voices: new Map() };
  const rows = await ex.execute(sql`
    SELECT s.screen_id AS "screenId", to_jsonb(s) AS settings FROM kiosk_gym_settings s WHERE s.household_id = ${householdId}`);
  const voices = new Map<string, GymVoiceChoice>();
  for (const row of rows.rows as Array<{ screenId: string; settings: Record<string, unknown> | null }>) voices.set(row.screenId, choiceOf(row.settings));
  return { ready, voices };
}

/**
 * Sets a workout screen's voice and/or style (a key left out keeps what's
 * stored; null is "Same as the kitchen"), making its row if needed, only for
 * a screen of this household that is a workout screen and not removed: false
 * when there is none. Throws GymVoiceNeedsMigration before 0152.
 */
export async function saveGymVoice(householdId: number, screenId: string, change: Partial<GymVoiceChoice>, ex: Executor = db): Promise<boolean> {
  const setVoice = "voice" in change;
  const setStyle = "style" in change;
  const voice = change.voice ?? null;
  const style = change.style ?? null;
  try {
    // One statement: the screen check and the write can't be split by a removal in between (as lib/gymScreen.ts).
    const result = await ex.execute(sql`
      INSERT INTO kiosk_gym_settings (screen_id, household_id, speech_voice, speech_style, updated_at)
      SELECT id, household_id, ${voice}, ${style}, now() FROM kiosk_screens
      WHERE id = ${screenId} AND household_id = ${householdId} AND removed_at IS NULL AND role = 'workout'
      ON CONFLICT (screen_id) DO UPDATE SET
        speech_voice = CASE WHEN ${setVoice}::boolean THEN EXCLUDED.speech_voice ELSE kiosk_gym_settings.speech_voice END,
        speech_style = CASE WHEN ${setStyle}::boolean THEN EXCLUDED.speech_style ELSE kiosk_gym_settings.speech_style END,
        updated_at = now()
      RETURNING screen_id`);
    return result.rows.length > 0;
  } catch (err) {
    const code = errorCode(err);
    if (code === "42703" || code === "42P01") throw new GymVoiceNeedsMigration("Migration 0152 hasn't been applied");
    throw err;
  }
}

/** How a gym screen speaks: with the tablet's own voice, and the voice and style the server makes its audio in. */
export interface GymSpeech {
  /** The tablet's own voice: the wall screen app (12 and later) says the gym's lines itself. */
  tablet: boolean;
  /** The voice and style the server speaks in (the default voice when the tablet's own is chosen, as the kitchen's). */
  sound: SpeechSound;
}

/** The gym's own picks over the kitchen's: "Same as the kitchen" is whatever the kitchen has now. */
export function gymSpeechFor(kitchen: Pick<VoiceSettings, "speechChoice" | "speechStyle">, gym: GymVoiceChoice): GymSpeech {
  const choice = gym.voice ?? kitchen.speechChoice;
  return {
    tablet: choice === TABLET_VOICE,
    sound: { voice: isSpeechVoice(choice) ? choice : DEFAULT_SPEECH_VOICE, style: gym.style ?? kitchen.speechStyle },
  };
}
