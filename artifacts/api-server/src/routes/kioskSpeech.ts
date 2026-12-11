import { Router, type Response } from "express";
import { openai, openRealtimeLink } from "@workspace/integrations-openai-ai-server";
import { getKioskScope, requireKioskPairing } from "../lib/kioskAccess";
import { getVoiceSettings } from "../lib/kioskVoiceSettings";
import { isFlagged } from "../lib/voiceAi";
import { SPEECH_LIMITS, takeVoiceSlot } from "../lib/voiceLimits";
import {
  SpeechError,
  cachedSpeech,
  clipForSpeech,
  speechParts,
  storeSpeech,
  synthesizeSpeech,
  wasIssuedLine,
  type ConnectRealtime,
  type SpeechVoice,
} from "../lib/voiceSpeech";

// The wall screen's speaking voice (lib/voiceSpeech.ts). Like the rest of
// /api/kiosk/* there's no sign-in, so this only turns a short line into audio
// in the household's chosen voice: no other effect, capped per household and
// server-wide, cached, never retried. If anything fails the screen speaks the
// line with the tablet's own voice instead, as it always used to.

const router = Router();

const connectRealtime: ConnectRealtime = (model, timeoutMs) => openRealtimeLink(model, timeoutMs);
const moderation = { moderations: { create: (body: { model: string; input: string[] }, options: { timeout: number; maxRetries: number }) => openai.moderations.create(body, options) } };

export type SpeakOutcome =
  | { ok: true; audio: Buffer; cached: boolean; ms: number; outputTokens: number | null }
  | { ok: false; status: number; error: string; reason: string; ms: number };

/**
 * Audio for one line in one voice: from the cache, or one capped, unretried
 * Realtime call. `checked` lines skip moderation (the server just wrote them,
 * or they're a fixed sample); anything else is moderated first.
 */
const inFlight = new Map<string, Promise<SpeakOutcome>>();

/**
 * Like speakLine, but a second ask for the same line while the first is
 * still being made waits for it instead of paying again (the reply is
 * started on the server as soon as it's written; the screen asks right after).
 */
export function speakLineShared(
  householdId: number,
  text: string,
  voice: SpeechVoice,
  options: { checked: boolean; limits: Parameters<typeof takeVoiceSlot>[0]; signal?: AbortSignal },
): Promise<SpeakOutcome> {
  const key = `${householdId}\u0000${voice}\u0000${clipForSpeech(text)}`;
  const running = inFlight.get(key);
  if (running) return running.then(outcome => (outcome.ok ? { ...outcome, cached: true } : outcome));
  // A shared one isn't cancelled by whoever asked first going away.
  const made = speakLine(householdId, text, voice, { ...options, signal: undefined });
  inFlight.set(key, made);
  void made.finally(() => { if (inFlight.get(key) === made) inFlight.delete(key); });
  return made;
}

/**
 * Starts making the audio for a reply the screen is about to speak, part by
 * part (speechParts), so it's ready (or nearly) when the screen asks. Same
 * checks, caps and cache as asking for it; failures are left for the screen
 * to hit again and fall back from.
 */
export async function prepareSpeech(householdId: number, text: string, checked: boolean): Promise<void> {
  try {
    const { speechVoice } = await getVoiceSettings(householdId);
    await Promise.all(speechParts(text).map(part => speakLineShared(householdId, part, speechVoice, { checked, limits: SPEECH_LIMITS })));
  } catch {
    // The screen asks again and falls back to its own voice if it must.
  }
}

export async function speakLine(
  householdId: number,
  text: string,
  voice: SpeechVoice,
  options: { checked: boolean; limits: Parameters<typeof takeVoiceSlot>[0]; signal?: AbortSignal },
): Promise<SpeakOutcome> {
  const started = Date.now();
  const line = clipForSpeech(text);
  const fail = (status: number, error: string, reason: string): SpeakOutcome => ({ ok: false, status, error, reason, ms: Date.now() - started });
  if (!line) return fail(400, "Nothing to say.", "empty");
  const hit = cachedSpeech(line, voice);
  if (hit) return { ok: true, audio: hit, cached: true, ms: Date.now() - started, outputTokens: null };
  if (!takeVoiceSlot(options.limits, householdId)) return fail(429, "The wall screen has talked a lot today; it'll use its own voice for now.", "limit");
  if (!options.checked) {
    const flagged = await isFlagged(moderation as never, [line]).catch(() => null);
    if (flagged !== false) return fail(422, "That line can't be spoken in this voice.", flagged === null ? "moderation_failed" : "flagged");
  }
  try {
    const result = await synthesizeSpeech(connectRealtime, line, voice, options.signal);
    // What was actually said is moderated too, before anyone hears it or it's cached.
    const saidFlagged = await isFlagged(moderation as never, [result.transcript]).catch(() => null);
    if (saidFlagged !== false) return fail(502, "Couldn't make that voice just now.", saidFlagged === null ? "moderation_failed" : "flagged_output");
    storeSpeech(line, voice, result.audio);
    return { ok: true, audio: result.audio, cached: false, ms: Date.now() - started, outputTokens: result.outputTokens };
  } catch (err) {
    const reason = err instanceof SpeechError ? err.reason : "failed";
    return fail(502, "Couldn't make that voice just now.", reason);
  }
}

export function sendSpeech(res: Response, outcome: SpeakOutcome) {
  if (!outcome.ok) {
    res.status(outcome.status).json({ error: outcome.error });
    return;
  }
  res.setHeader("Cache-Control", "no-store");
  res.type("audio/wav").send(outcome.audio);
}

/** POST /api/kiosk/voice/speak {text} — the line as WAV audio in the household's voice. */
router.post("/kiosk/voice/speak", requireKioskPairing, async (req, res) => {
  try {
    const scope = getKioskScope(res);
    const text = req.body?.text;
    if (typeof text !== "string" || !text.trim() || text.length > 2_000) {
      res.status(400).json({ error: "Send { text } (a short line)." });
      return;
    }
    const { speechVoice } = await getVoiceSettings(scope.householdId);
    // If the screen gives up waiting, stop the paid call too.
    const cancel = new AbortController();
    res.on("close", () => { if (!res.writableEnded) cancel.abort(); });
    const outcome = await speakLineShared(scope.householdId, text, speechVoice, {
      checked: wasIssuedLine(scope.householdId, text),
      limits: SPEECH_LIMITS,
      signal: cancel.signal,
    });
    // Timing and cost only: never the line itself.
    req.log.info(
      outcome.ok
        ? { ms: outcome.ms, cached: outcome.cached, outputTokens: outcome.outputTokens }
        : { ms: outcome.ms, reason: outcome.reason },
      "Wall screen speech",
    );
    sendSpeech(res, outcome);
  } catch (err) {
    req.log.error({ errName: (err as Error)?.name, errCode: (err as { code?: string })?.code }, "Failed to speak on the wall screen");
    res.status(500).json({ error: "Internal server error" });
  }
});

export default router;
