import { Router, type Request, type Response } from "express";
import { getKioskScope, requireWorkoutScreen, type KioskScope } from "../lib/kioskAccess";
import { getVoiceSettings } from "../lib/kioskVoiceSettings";
import { getTickerSettings } from "../lib/kioskTickerSettings";
import { dateInMaintenanceTimeZone, resolveMaintenanceTimeZone } from "../lib/maintenanceDates";
import { hypeCheerSets } from "../lib/voiceCheerSeason";
import { cheerName, isCheerLine, mightBeCheer } from "../lib/voiceCheers";
import { characterSaying, mightBeCharacterLine, type GymCharacter } from "../lib/gymCharacterLines";
import { SPEECH_LIMITS, SlidingWindowLimiter, takeVoiceSlot, type LimitRule } from "../lib/voiceLimits";
import { gymSpeechFor, readGymVoice, type GymSpeech } from "../lib/gymVoice";
import { SPEECH_SAMPLE_RATE, clipForSpeech, showSound, speechSoundId, wavToPcm } from "../lib/voiceSpeech";
import { childNames, speakLineShared } from "./kioskSpeech";

// The gym screen's voice ("the little Homie"; AJ, 2026-12-24: "speak the
// kids congratulations on the m8"). It says one kind of line: a kid's
// congratulations when they finish their workout, in the exact cheer shapes
// of lib/voiceCheers.ts ("Nice job, Holden! One star."), or one of the
// cartoon characters' fixed lines (lib/gymCharacterLines.ts), naming only this
// household's children (or "everyone"). Anything else is refused before any
// work, in every voice: these routes never moderate, never speak the
// server's other wording and never anything a person or the AI wrote.
//
// Workout screens only (requireWorkoutScreen), and never behind the gym's
// unlock PIN: kids use the screen on their own, and a cheer shows nothing.
// The voice and style are the gym's own picks over the kitchen's
// (lib/gymVoice.ts); a character's line is in that character's own voice, from
// the fixed table by role (showSound), and whose line it is comes from the line
// itself, never from the request. Audio is made like the kitchen's (routes/kioskSpeech.ts:
// Realtime, the transcript check, the cache, never retried) and counts
// against the same SPEECH_LIMITS, per household and server-wide, plus the
// gym's own caps below. With the
// tablet's own voice the screen asks /speak-check, which only says yes to a
// cheer. Never logs a line, a name or a voice: timing and outcome codes only.
// (The kitchen's routes stay home-screen only: requireKioskPairing.)

const router = Router();

/** The most a line may be before it's refused unread, as the kitchen's routes. */
const MAX_TEXT = 2_000;
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

// Made fresh (not from the cache), a gym line counts against SPEECH_LIMITS,
// which the kitchen's speech shares, and against these on top, so gym
// screens can use at most 60 of a household's 200 a day and never leave the
// kitchen without its voice (like the game hype's own caps). Each
// sits under SPEECH_LIMITS' matching rule (40 a minute, 200 a day per
// household), or it would never take effect. A gym screen says at most 30
// cheers a day (home-hub-web lib/gymCheers.ts), each one or two parts; the
// server-wide caps are SPEECH_LIMITS' own.
export const GYM_SPEECH_LIMITS: LimitRule[] = [
  { limiter: new SlidingWindowLimiter(12, MINUTE), perHousehold: true },
  { limiter: new SlidingWindowLimiter(60, DAY), perHousehold: true },
];
export const GYM_SPEECH_RULES: LimitRule[] = [...SPEECH_LIMITS, ...GYM_SPEECH_LIMITS];

// /speak-check costs nothing to answer (a pattern and a cached list of
// names), but a paired screen shouldn't be able to call it without end. The
// gym's own buckets, so a gym screen can never use up the kitchen's checks
// (SPEECH_CHECK_LIMITS). The screen remembers a line it was told yes to for
// an hour.
export const GYM_SPEECH_CHECK_LIMITS: LimitRule[] = [
  { limiter: new SlidingWindowLimiter(20, MINUTE), perHousehold: true },
  { limiter: new SlidingWindowLimiter(200, DAY), perHousehold: true },
  { limiter: new SlidingWindowLimiter(120, MINUTE), perHousehold: false },
];

/**
 * Every /speak-stream request, refused or not, before the cheer check (which reads the household's
 * children): its own bucket, so neither a stream of refused lines nor real cheers use up the tablet voice's
 * checks above. Well over the 12 fresh lines a minute, so lines said before (from the cache) still flow.
 */
export const GYM_STREAM_ASK_LIMITS: LimitRule[] = [
  { limiter: new SlidingWindowLimiter(30, MINUTE), perHousehold: true },
  { limiter: new SlidingWindowLimiter(300, DAY), perHousehold: true },
];

/** The line as the screen would say it, or null when the body isn't one short line. */
function lineFrom(req: Request): string | null {
  const text = req.body?.text;
  if (typeof text !== "string" || !text.trim() || text.length > MAX_TEXT) return null;
  return clipForSpeech(text) || null;
}

/**
 * The congratulations this is, or null when the gym may not say it: a cheer
 * naming only this household's children (or "everyone"), or a character's own
 * line word for word with one of their first names (`character`: whose). The
 * children are read only for a line that starts like one.
 */
export async function gymCheerOf(householdId: number, line: string): Promise<{ character: GymCharacter | null } | null> {
  if (!mightBeCheer(line) && !mightBeCharacterLine(line)) return null;
  const children = await childNames(householdId);
  if (isCheerLine(line, children)) return { character: null };
  const character = characterSaying(line, children.map(name => cheerName(name) ?? "").filter(Boolean));
  return character && { character };
}

function gymScope(res: Response): (KioskScope & { screen: NonNullable<KioskScope["screen"]> }) | null {
  const scope = getKioskScope(res);
  if (!scope.screen) {
    res.status(403).json({ code: "screen_role", error: "This screen is set up for something else." });
    return null;
  }
  return scope as KioskScope & { screen: NonNullable<KioskScope["screen"]> };
}

/** How this gym screen speaks now: its own picks over the kitchen's. */
async function speechOf(scope: { householdId: number; screen: { id: string } }): Promise<GymSpeech> {
  const [kitchen, gym] = await Promise.all([getVoiceSettings(scope.householdId), readGymVoice(scope.screen.id, scope.householdId)]);
  return gymSpeechFor(kitchen, gym);
}

/**
 * GET /api/kiosk/gym/voice/speech?timezone= — what the gym screen speaks
 * with, in the shape of the kitchen's /kiosk/voice/speech (asked every
 * minute): `tablet` (the tablet's own voice), `style`, `sound` (the voice and
 * style the server speaks in, so the screen forgets lines kept in another),
 * and in hype `cheers`, today's hype cheer set ids (by the screen's date).
 */
router.get("/kiosk/gym/voice/speech", requireWorkoutScreen, async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  try {
    const scope = gymScope(res);
    if (!scope) return;
    const speech = await speechOf(scope);
    const answer: { tablet: boolean; style: string; sound: string; cheers?: string[] } = {
      tablet: speech.tablet,
      style: speech.sound.style,
      sound: speechSoundId(speech.sound),
    };
    const timeZone = req.query.timezone === undefined ? null : resolveMaintenanceTimeZone(req.query.timezone);
    if (speech.sound.style === "hype" && timeZone) {
      // A problem reading the teams just means the general set (the screen's default).
      answer.cheers = await getTickerSettings(scope.householdId)
        .then(({ settings: ticker }) => hypeCheerSets({ today: dateInMaintenanceTimeZone(timeZone), teams: ticker.teams, sports: ticker.kinds.sports !== false }))
        .catch(() => ["general"]);
    }
    res.json(answer);
  } catch {
    // Unknown: the screen keeps the OpenAI voice and what it knew.
    if (!res.headersSent) res.json({ tablet: false });
  }
});

/**
 * POST /api/kiosk/gym/voice/speak-check {text} — whether the tablet may say
 * this line in its own voice: 200 {ok: true} only for a congratulations
 * (above), 422 for anything else, 429 over the limit. Nothing is made or
 * kept, and nothing is ever moderated here: what isn't a cheer is just no.
 */
router.post("/kiosk/gym/voice/speak-check", requireWorkoutScreen, async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  try {
    const scope = gymScope(res);
    if (!scope) return;
    const line = lineFrom(req);
    if (!line) {
      res.status(400).json({ ok: false, error: "Send { text } (a short line)." });
      return;
    }
    if (!takeVoiceSlot(GYM_SPEECH_CHECK_LIMITS, scope.householdId)) {
      req.log.info({ reason: "limit" }, "Gym screen speech check");
      res.status(429).json({ ok: false });
      return;
    }
    if (!(await gymCheerOf(scope.householdId, line))) {
      req.log.info({ reason: "not_a_cheer" }, "Gym screen speech check");
      res.status(422).json({ ok: false });
      return;
    }
    res.json({ ok: true });
  } catch (err) {
    req.log.error({ errName: (err as Error)?.name }, "Failed to check a gym screen line");
    if (!res.headersSent) res.status(500).json({ ok: false });
  }
});

/**
 * POST /api/kiosk/gym/voice/speak-stream {text} — a congratulations as raw
 * 24 kHz 16-bit mono PCM, streamed as it's made, in the gym's voice and
 * style (a character's line in theirs): the kitchen's /kiosk/voice/speak-stream (same headers, cache,
 * sharing, caps and transcript check), for cheers only. Anything else is 422
 * before any audio or slot is spent (the screen's own voice then doesn't say
 * it either). A stream that stops early just ends.
 */
router.post("/kiosk/gym/voice/speak-stream", requireWorkoutScreen, async (req, res) => {
  const started = Date.now();
  let voiceName: string | null = null;
  // The whole line in one go (made and checked already): the screen may keep a copy.
  let whole = false;
  let firstAudioMs: number | null = null;
  const begin = () => {
    if (res.headersSent) return;
    res.status(200);
    res.setHeader("Content-Type", "application/octet-stream");
    res.setHeader("X-Audio-Format", `pcm16le;rate=${SPEECH_SAMPLE_RATE};channels=1`);
    // Which voice and style, so the screen's own copies of lines never play in an old one.
    if (voiceName) res.setHeader("X-Speech-Voice", voiceName);
    if (whole) res.setHeader("X-Speech-Whole", "1");
    res.setHeader("Cache-Control", "no-store");
    res.flushHeaders();
  };
  const send = (pcm: Buffer) => {
    if (res.writableEnded || pcm.length === 0) return;
    begin();
    if (firstAudioMs === null) firstAudioMs = Date.now() - started;
    res.write(pcm);
  };
  try {
    const scope = gymScope(res);
    if (!scope) return;
    const line = lineFrom(req);
    if (!line) {
      res.status(400).json({ error: "Send { text } (a short line)." });
      return;
    }
    // Noticed from here on: a screen that gives up before the paid call starts never starts it.
    const cancel = new AbortController();
    res.on("close", () => { if (!res.writableEnded) cancel.abort(); });
    if (!takeVoiceSlot(GYM_STREAM_ASK_LIMITS, scope.householdId)) {
      req.log.info({ ms: Date.now() - started, reason: "limit", streamed: true }, "Gym screen speech");
      res.status(429).json({ error: "limit" });
      return;
    }
    const cheer = await gymCheerOf(scope.householdId, line);
    if (!cheer) {
      req.log.info({ ms: Date.now() - started, reason: "not_a_cheer", streamed: true }, "Gym screen speech");
      res.status(422).json({ error: "The gym screen only says congratulations." });
      return;
    }
    const sound = cheer.character ? showSound(cheer.character) : (await speechOf(scope)).sound;
    voiceName = speechSoundId(sound);
    if (cancel.signal.aborted || res.destroyed) {
      req.log.info({ ms: Date.now() - started, reason: "gone", streamed: true }, "Gym screen speech");
      return;
    }
    // A cheer needs no moderation (its shape and names are checked above); what the model
    // actually said is still checked in speakLine before it's kept or sent whole.
    const outcome = await speakLineShared(scope.householdId, line, sound, {
      checked: true,
      limits: GYM_SPEECH_RULES,
      signal: cancel.signal,
      onAudio: send,
    });
    // Timing and cost only: never the line, a name or the voice.
    req.log.info(
      outcome.ok
        ? { ms: outcome.ms, firstAudioMs, cached: outcome.cached, outputTokens: outcome.outputTokens, streamed: true }
        : { ms: outcome.ms, firstAudioMs, reason: outcome.reason, streamed: true },
      "Gym screen speech",
    );
    if (!res.headersSent) {
      // Nothing streamed: a cached line goes out whole, a failure as an error.
      if (!outcome.ok) {
        res.status(outcome.status).json({ error: outcome.error });
        return;
      }
      whole = true;
      send(wavToPcm(outcome.audio));
    }
    res.end();
  } catch (err) {
    req.log.error({ errName: (err as Error)?.name, errCode: (err as { code?: string })?.code }, "Failed to speak on the gym screen");
    if (!res.headersSent) res.status(500).json({ error: "Internal server error" });
    else res.end();
  }
});

export default router;
