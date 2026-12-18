// Taught voices for the wall screen's wake name (Settings → Voice → Teach
// Homie a voice). A parent records a family member saying the name a few
// times; the parent's browser turns each recording into a template (12
// numbers per 10 ms: not audio, but a weak voiceprint; a rough, robotic
// version of the word could be rebuilt from them)
// with public/kiosk-wake/voices.js, and only those numbers come here. No audio
// is ever sent or stored. The tablet gets them back through the wake settings
// route and compares what its microphone hears against them, next to the
// keyword listener (a second way to hear the name).
//
// Kids' voices, so: encrypted at rest (own key purpose), sealed together with
// the household they belong to, never logged, never sent to
// OpenAI or anyone else, used only while the wake name they say is still the
// name, and deleted with the member or on a tap.
import { createHmac } from "node:crypto";
import { db, familyMembersTable, wakeVoicesTable } from "@workspace/db";
import { and, eq } from "drizzle-orm";
import { decryptSecret, encryptSecret } from "./hatchCrypto";

export const WAKE_VOICE_PURPOSE = "wake-voice-templates-v1";

export const WAKE_VOICE_LIMITS = {
  /** People with a taught voice per household. */
  people: 8,
  /** Recordings per person. */
  minTakes: 4,
  maxTakes: 8,
  /** Frames (10 ms each) per recording: what voices.js `template()` keeps. */
  minFrames: 25,
  maxFrames: 160,
  dims: 12,
  /** Each number, after the browser's rounding to 2 decimals. Real ones stay well inside ±100. */
  maxAbs: 200,
  /** Saves per household per hour (each is a person's whole set). */
  savesPerHour: 30,
} as const;

export type VoiceTemplate = number[][];

export class WakeVoicesNeedMigration extends Error {}

function errorCode(err: unknown): string | undefined {
  return (err as { code?: string })?.code;
}

function secret(): string {
  const value = process.env.SESSION_SECRET?.trim();
  if (!value) throw new Error("SESSION_SECRET is required to store taught voices");
  return value;
}

/**
 * What the browser sent, checked: 4–8 recordings, each 25–160 frames of
 * exactly 12 finite numbers within ±200, kept to 2 decimals. Null for
 * anything else (nothing is guessed or trimmed).
 */
export function cleanTemplates(value: unknown): VoiceTemplate[] | null {
  const L = WAKE_VOICE_LIMITS;
  if (!Array.isArray(value) || value.length < L.minTakes || value.length > L.maxTakes) return null;
  const out: VoiceTemplate[] = [];
  for (const take of value) {
    if (!Array.isArray(take) || take.length < L.minFrames || take.length > L.maxFrames) return null;
    const frames: number[][] = [];
    for (const frame of take) {
      if (!Array.isArray(frame) || frame.length !== L.dims) return null;
      const numbers: number[] = [];
      for (const n of frame) {
        if (typeof n !== "number" || !Number.isFinite(n) || Math.abs(n) > L.maxAbs) return null;
        numbers.push(Math.round(n * 100) / 100);
      }
      frames.push(numbers);
    }
    out.push(frames);
  }
  return out;
}

/**
 * Sealed with the household, so a row copied into another household doesn't
 * open. (Not with the member: merging duplicate members moves the row.)
 */
export function sealTemplates(householdId: number, templates: VoiceTemplate[]): string {
  return encryptSecret(JSON.stringify({ h: householdId, t: templates }), secret(), WAKE_VOICE_PURPOSE);
}

export function openTemplates(householdId: number, sealed: string): VoiceTemplate[] | null {
  const plain = decryptSecret(sealed, secret(), WAKE_VOICE_PURPOSE);
  if (!plain) return null;
  try {
    const body = JSON.parse(plain) as { h?: unknown; t?: unknown };
    if (body.h !== householdId) return null;
    return cleanTemplates(body.t);
  } catch {
    return null;
  }
}

const sameName = (a: string | null, b: string | null) => !!a && !!b && a.trim().toLowerCase() === b.trim().toLowerCase();

export interface TaughtVoice {
  memberId: number;
  takes: number;
  /** The wake name the recordings say. */
  wakeName: string;
  updatedAt: string;
}

/** Whose voices are taught (no numbers). Empty before migration 0105. */
export async function listWakeVoices(householdId: number): Promise<TaughtVoice[]> {
  const rows = await db.select({
    memberId: wakeVoicesTable.familyMemberId,
    takes: wakeVoicesTable.takes,
    wakeName: wakeVoicesTable.wakeName,
    updatedAt: wakeVoicesTable.updatedAt,
  }).from(wakeVoicesTable).where(eq(wakeVoicesTable.householdId, householdId)).catch(err => {
    if (errorCode(err) === "42P01") return [];
    throw err;
  });
  return rows.map(row => ({ ...row, updatedAt: row.updatedAt.toISOString() }));
}

export type SaveVoiceOutcome = "saved" | "not_member" | "too_many_people";

/** Saves (or replaces) one person's recordings, for the wake name they say. */
export async function saveWakeVoice(householdId: number, memberId: number, wakeName: string, templates: VoiceTemplate[]): Promise<SaveVoiceOutcome> {
  return db.transaction(async tx => {
    const member = await tx.select({ id: familyMembersTable.id }).from(familyMembersTable)
      .where(and(eq(familyMembersTable.id, memberId), eq(familyMembersTable.householdId, householdId)))
      .for("update");
    if (!member.length) return "not_member";
    const others = await tx.select({ memberId: wakeVoicesTable.familyMemberId }).from(wakeVoicesTable)
      .where(eq(wakeVoicesTable.householdId, householdId));
    if (!others.some(row => row.memberId === memberId) && others.length >= WAKE_VOICE_LIMITS.people) return "too_many_people";
    const values = { wakeName, takes: templates.length, sealed: sealTemplates(householdId, templates), updatedAt: new Date() };
    await tx.insert(wakeVoicesTable)
      .values({ familyMemberId: memberId, householdId, ...values })
      .onConflictDoUpdate({ target: wakeVoicesTable.familyMemberId, set: values });
    return "saved";
  }).catch(err => {
    if (errorCode(err) === "42P01") throw new WakeVoicesNeedMigration("Migration 0105 hasn't been applied");
    throw err;
  });
}

/** Deletes everything kept for that person's voice. True if there was something. */
export async function deleteWakeVoice(householdId: number, memberId: number): Promise<boolean> {
  const rows = await db.delete(wakeVoicesTable)
    .where(and(eq(wakeVoicesTable.householdId, householdId), eq(wakeVoicesTable.familyMemberId, memberId)))
    .returning({ id: wakeVoicesTable.familyMemberId })
    .catch(err => {
      if (errorCode(err) === "42P01") return [];
      throw err;
    });
  return rows.length > 0;
}

const SPEAKER_KEY_PURPOSE = "wake-voice-speaker-key-v1";

/**
 * The opaque key the tablet gets for one taught person, so a wake can say
 * whose voice it most likely was without the tablet ever holding a name or
 * id: an HMAC (SESSION_SECRET) of household, member and wake name. Only the
 * server can map it back (lib/voiceSpeakerGuess.ts), and only within the
 * household; it changes with the wake name, as the recordings' use does.
 */
export function speakerKey(householdId: number, memberId: number, wakeName: string): string {
  return createHmac("sha256", secret())
    .update(`${SPEAKER_KEY_PURPOSE}\n${householdId}\n${memberId}\n${wakeName.trim().toLowerCase()}`)
    .digest("base64url")
    .slice(0, 32);
}

/**
 * What the tablet's listener needs: each taught person's templates, for the
 * current wake name only, and each one's opaque key (speakerKey), in the same
 * order: no names or ids. Never throws (the wake word keeps working without them).
 */
export async function wakeVoicesForScreen(householdId: number, wakeName: string): Promise<{ voices: VoiceTemplate[][]; keys: string[] }> {
  try {
    const rows = await db.select({
      person: wakeVoicesTable.familyMemberId,
      wakeName: wakeVoicesTable.wakeName,
      sealed: wakeVoicesTable.sealed,
    }).from(wakeVoicesTable).where(eq(wakeVoicesTable.householdId, householdId)).orderBy(wakeVoicesTable.familyMemberId);
    const voices: VoiceTemplate[][] = [];
    const keys: string[] = [];
    for (const row of rows) {
      if (!sameName(row.wakeName, wakeName)) continue;
      const templates = openTemplates(householdId, row.sealed);
      if (!templates) continue;
      voices.push(templates);
      keys.push(speakerKey(householdId, row.person, wakeName));
    }
    return { voices: voices.slice(0, WAKE_VOICE_LIMITS.people), keys: keys.slice(0, WAKE_VOICE_LIMITS.people) };
  } catch (err) {
    if (errorCode(err) !== "42P01") console.error("Failed to read taught wake voices", errorCode(err) ?? (err as Error)?.name);
    return { voices: [], keys: [] };
  }
}

/**
 * Each taught person's key for the current wake name (no templates opened),
 * for lib/voiceSpeakerGuess.ts to map a guess back to a family member. Only
 * people whose recordings say this wake name, the same ones the tablet gets.
 */
export async function taughtSpeakerKeys(householdId: number, wakeName: string): Promise<Array<{ memberId: number; key: string }>> {
  let rows: Array<{ memberId: number; wakeName: string }>;
  try {
    rows = await db.select({ memberId: wakeVoicesTable.familyMemberId, wakeName: wakeVoicesTable.wakeName })
      .from(wakeVoicesTable).where(eq(wakeVoicesTable.householdId, householdId)).orderBy(wakeVoicesTable.familyMemberId);
  } catch (err) {
    // Before migration 0105 nobody is taught.
    if (errorCode(err) === "42P01") return [];
    throw err;
  }
  return rows.filter(row => sameName(row.wakeName, wakeName)).slice(0, WAKE_VOICE_LIMITS.people)
    .map(row => ({ memberId: row.memberId, key: speakerKey(householdId, row.memberId, wakeName) }));
}

// Saves per household, in memory (a parent re-recording a few times is fine; a loop isn't).
const saves = new Map<number, number[]>();
export function takeVoiceSave(householdId: number, now = Date.now()): boolean {
  const recent = (saves.get(householdId) ?? []).filter(at => now - at < 60 * 60_000);
  if (recent.length >= WAKE_VOICE_LIMITS.savesPerHour) { saves.set(householdId, recent); return false; }
  recent.push(now);
  saves.set(householdId, recent);
  return true;
}
