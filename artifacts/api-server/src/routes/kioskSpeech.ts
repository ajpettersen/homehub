import { Router, type Response } from "express";
import { openai, openRealtimeLink } from "@workspace/integrations-openai-ai-server";
import { getKioskScope, requireKioskPairing } from "../lib/kioskAccess";
import { getVoiceSettings, speechSoundOf } from "../lib/kioskVoiceSettings";
import { getTickerSettings } from "../lib/kioskTickerSettings";
import { dateInMaintenanceTimeZone, resolveMaintenanceTimeZone } from "../lib/maintenanceDates";
import { hypeCheerSets } from "../lib/voiceCheerSeason";
import { isFlagged } from "../lib/voiceAi";
import { HYPE_SPEECH_RULES, NEWS_SPEECH_RULES, SPEECH_CHECK_LIMITS, SPEECH_LIMITS, takeVoiceSlot } from "../lib/voiceLimits";
import { createSpeechChecker } from "../lib/voiceSpeechCheck";
import { isOwnLine } from "../lib/voiceOwnLines";
import { isCheerLine, mightBeCheer } from "../lib/voiceCheers";
import { checkSavingShows, rememberShowLine, savingShows, showLineName } from "../lib/savedShows";
import { and, eq } from "drizzle-orm";
import { db, familyMembersTable } from "@workspace/db";
import {
  SpeechError,
  cachedSpeech,
  clipForSpeech,
  speechParts,
  storeSpeech,
  synthesizeSpeech,
  wavToPcm,
  SPEECH_CONNECT_TIMEOUT_MS,
  SPEECH_MODEL,
  SPEECH_SAMPLE_RATE,
  type RealtimeLink,
  noteCheckedLine,
  wasIssuedLine,
  TABLET_VOICE,
  speechSoundId,
  isShowVoiceRole,
  showSound,
  showSoundIds,
  type ConnectRealtime,
  type SpeechSound,
} from "../lib/voiceSpeech";

// The wall screen's speaking voice (lib/voiceSpeech.ts). Like the rest of
// /api/kiosk/* there's no sign-in, so this only turns a short line into audio
// in the household's chosen voice: no other effect, capped per household and
// server-wide, cached, never retried. If anything fails the screen speaks the
// line with the device's own voice instead, but only a line this server
// cleared (/kiosk/voice/speak-check below): a line moderation refused, or
// couldn't check, isn't said by any voice.

const router = Router();

/**
 * Whether a line needs no moderation: one this server just wrote, its own
 * fixed wording ("Paused."), or a cheer naming only this household's
 * children (lib/voiceCheers.ts). The children are read only for a line that
 * starts like a cheer.
 */
async function alreadyChecked(householdId: number, text: string): Promise<boolean> {
  if (wasIssuedLine(householdId, text) || isOwnLine(text)) return true;
  if (!mightBeCheer(text)) return false;
  return isCheerLine(text, await childNames(householdId));
}

/** The household's children's names, kept 30 s so cheer-shaped lines can't each cost a database read (the gym's cheers too, routes/kioskGymSpeech.ts). */
const childNameCache = new Map<number, { at: number; names: string[] }>();
export async function childNames(householdId: number): Promise<string[]> {
  const kept = childNameCache.get(householdId);
  if (kept && Date.now() - kept.at < 30_000) return kept.names;
  const kids = await db.select({ name: familyMembersTable.name }).from(familyMembersTable)
    .where(and(eq(familyMembersTable.householdId, householdId), eq(familyMembersTable.role, "child")));
  const names = kids.map(kid => kid.name);
  childNameCache.set(householdId, { at: Date.now(), names });
  return names;
}

// Opening the Realtime WebSocket (TCP, TLS, upgrade) is a noticeable part of
// the wait before the first word, so when someone starts talking (/voice/warm)
// up to two connections are opened ahead (a reply goes in at most two parts)
// and handed to the next lines spoken. An open connection costs nothing until
// it's asked to speak; unused ones close after 20 s.
const POOL_MAX = 2;
const POOL_IDLE_MS = 20_000;
interface Pooled { model: string; link: RealtimeLink; dead: boolean; timer: ReturnType<typeof setTimeout> }
const pool: Pooled[] = [];
let opening = 0;

function takePooled(model: string): RealtimeLink | null {
  while (pool.length) {
    const entry = pool.shift()!;
    clearTimeout(entry.timer);
    if (!entry.dead && entry.model === model) return entry.link;
    entry.link.close();
  }
  return null;
}

/** Opens Realtime connections ahead of the next reply (never more than POOL_MAX, open or opening). */
export function warmSpeechLinks(model: string = SPEECH_MODEL): void {
  for (const entry of [...pool]) if (entry.dead) pool.splice(pool.indexOf(entry), 1);
  while (pool.length + opening < POOL_MAX) {
    opening += 1;
    openRealtimeLink(model, SPEECH_CONNECT_TIMEOUT_MS).then(link => {
      const entry: Pooled = { model, link, dead: false, timer: setTimeout(() => {
        const at = pool.indexOf(entry);
        if (at >= 0) pool.splice(at, 1);
        link.close();
      }, POOL_IDLE_MS) };
      entry.timer.unref?.();
      link.onError(() => { entry.dead = true; });
      pool.push(entry);
    }, () => undefined).finally(() => { opening -= 1; });
  }
}

const connectRealtime: ConnectRealtime = (model, timeoutMs) => {
  const ready = takePooled(model);
  return ready ? Promise.resolve(ready) : openRealtimeLink(model, timeoutMs);
};
const moderation = { moderations: { create: (body: { model: string; input: string[] }, options: { timeout: number; maxRetries: number }) => openai.moderations.create(body, options) } };

export type SpeakOutcome =
  | { ok: true; audio: Buffer; cached: boolean; ms: number; outputTokens: number | null; heldMs?: number | null }
  | { ok: false; status: number; error: string; reason: string; ms: number };

/**
 * Audio for one line in one voice: from the cache, or one capped, unretried
 * Realtime call. `checked` lines skip moderation (the server just wrote them,
 * or they're a fixed sample); anything else is moderated first.
 */
interface Shared {
  made: Promise<SpeakOutcome>;
  cancel: AbortController;
  waiting: number;
  prepared: boolean;
  /** Audio let out so far while it's made (see synthesizeSpeech), and who's listening. */
  streamed: Buffer[];
  listeners: Set<(pcm: Buffer) => void>;
  /** Made before moderation finished: nobody hears any of it until this resolves true. */
  gate?: Promise<boolean>;
}
const inFlight = new Map<string, Shared>();
/** How long a reply made ahead keeps going with no screen asking for it. */
const PREPARED_WAIT_MS = 6_000;

/**
 * Like speakLine, but a second ask for the same line while the first is
 * still being made waits for it instead of paying again (the reply is
 * started on the server as soon as it's written; the screen asks right after).
 * Shared only for the same voice and style.
 */
export function speakLineShared(
  householdId: number,
  text: string,
  sound: SpeechSound,
  options: { checked: boolean; limits: Parameters<typeof takeVoiceSlot>[0]; signal?: AbortSignal; onAudio?: (pcm: Buffer) => void; gate?: Promise<boolean> },
): Promise<SpeakOutcome> {
  const key = `${householdId}\u0000${speechSoundId(sound)}\u0000${clipForSpeech(text)}`;
  let entry = inFlight.get(key);
  const joined = Boolean(entry);
  if (!entry) {
    const cancel = new AbortController();
    const streamed: Buffer[] = [];
    const listeners = new Set<(pcm: Buffer) => void>();
    const onAudio = (pcm: Buffer) => {
      streamed.push(pcm);
      for (const listener of listeners) listener(pcm);
    };
    const made = speakLine(householdId, text, sound, { ...options, signal: cancel.signal, onAudio });
    const created: Shared = { made, cancel, waiting: 0, prepared: false, streamed, listeners, gate: options.gate };
    // Moderation said no: stop making it at once.
    void options.gate?.then(ok => { if (!ok) cancel.abort(); });
    inFlight.set(key, created);
    void made.finally(() => { if (inFlight.get(key) === created) inFlight.delete(key); });
    entry = created;
  }
  const shared = entry;
  if (options.onAudio) {
    const listener = options.onAudio;
    void (async () => {
      // Nothing is heard from a line moderation hasn't passed.
      if (shared.gate && !(await shared.gate.catch(() => false))) return;
      // Joining part-way: hear what's already gone out, then the rest as it comes.
      for (const pcm of shared.streamed) listener(pcm);
      shared.listeners.add(listener);
      void shared.made.finally(() => shared.listeners.delete(listener));
    })();
  }
  if (options.signal) {
    // A screen waiting for it. When every screen that asked has given up
    // (and it isn't a reply made ahead), stop the paid call too.
    shared.waiting += 1;
    shared.prepared = false;
    options.signal.addEventListener("abort", () => {
      shared.waiting -= 1;
      if (shared.waiting <= 0 && !shared.prepared) shared.cancel.abort();
    }, { once: true });
  } else if (!joined) {
    shared.prepared = true;
    // Made ahead with nobody asking yet: if no screen asks soon, stop paying.
    setTimeout(() => { if (shared.waiting <= 0 && inFlight.get(key) === shared) shared.cancel.abort(); }, PREPARED_WAIT_MS).unref?.();
  }
  return joined ? shared.made.then(outcome => (outcome.ok ? { ...outcome, cached: true } : outcome)) : shared.made;
}

/**
 * Starts making the audio for a reply the screen is about to speak, part by
 * part (speechParts), so it's ready (or nearly) when the screen asks. Same
 * checks, caps and cache as asking for it; failures are left for the screen
 * to hit again and fall back from.
 */
export async function prepareSpeech(householdId: number, text: string, checked: boolean, gate?: Promise<boolean>): Promise<void> {
  try {
    // An unchecked line is moderated alongside making its audio, not before:
    // none of the audio is heard or kept unless the line passes.
    const passes = checked ? gate : isFlagged(moderation as never, [clipForSpeech(text)]).then(flagged => flagged === false, () => false);
    const sound = speechSoundOf(await getVoiceSettings(householdId));
    await Promise.all(speechParts(text).map(part => speakLineShared(householdId, part, sound, { checked: true, limits: SPEECH_LIMITS, gate: passes })));
  } catch {
    // The screen asks again and falls back to its own voice if it must.
  }
}

/**
 * "Tablet's own voice" (lib/voiceSpeechCheck.ts): the tablet speaks, and the
 * server only says whether a line may be said, moderating what it didn't
 * write itself. A line that passes is remembered (that exact line only).
 */
const speechChecker = createSpeechChecker({
  alreadyChecked,
  flagged: line => isFlagged(moderation as never, [line]),
  takeSlot: householdId => takeVoiceSlot(SPEECH_CHECK_LIMITS, householdId),
  // Only the exact line: never its parts (see noteCheckedLine).
  noteChecked: noteCheckedLine,
});

/**
 * What /command does with a reply the screen is about to say, by what the
 * screen asked for (`speakAhead`): true makes its OpenAI audio now
 * (prepareSpeech); "check" (the tablet's own voice) only starts moderating a
 * line the server hasn't checked, so the screen's /speak-check finds it
 * done; anything else does nothing.
 */
export function speechAheadFor(mode: unknown): typeof prepareSpeech {
  if (mode === true) return prepareSpeech;
  if (mode === "check") {
    return async (householdId, text, checked) => {
      // A checked line (fixed wording, or the AI's reply, noted as issued once it passed) needs nothing.
      if (!checked) speechChecker.checkAhead(householdId, text);
    };
  }
  return async () => undefined;
}

export async function speakLine(
  householdId: number,
  text: string,
  sound: SpeechSound,
  options: { checked: boolean; limits: Parameters<typeof takeVoiceSlot>[0]; signal?: AbortSignal; onAudio?: (pcm: Buffer) => void; gate?: Promise<boolean> },
): Promise<SpeakOutcome> {
  const started = Date.now();
  const line = clipForSpeech(text);
  const fail = (status: number, error: string, reason: string): SpeakOutcome => ({ ok: false, status, error, reason, ms: Date.now() - started });
  if (!line) return fail(400, "Nothing to say.", "empty");
  const hit = cachedSpeech(line, sound);
  if (hit) return { ok: true, audio: hit, cached: true, ms: Date.now() - started, outputTokens: null };
  if (!takeVoiceSlot(options.limits, householdId)) return fail(429, "The wall screen has talked a lot today; it'll use its own voice for now.", "limit");
  if (!options.checked) {
    const flagged = await isFlagged(moderation as never, [line]).catch(() => null);
    if (flagged !== false) return fail(422, "That line can't be spoken in this voice.", flagged === null ? "moderation_failed" : "flagged");
  }
  try {
    // Streamed audio only ever follows the line, which was checked above (or written by the server).
    const result = await synthesizeSpeech(connectRealtime, line, sound, options.signal, options.onAudio);
    // What was actually said is moderated too, before it's cached or handed over whole.
    // (Streamed audio went out only behind words matching this already-checked line.)
    const saidFlagged = await isFlagged(moderation as never, [result.transcript]).catch(() => null);
    if (saidFlagged !== false) return fail(502, "Couldn't make that voice just now.", saidFlagged === null ? "moderation_failed" : "flagged_output");
    // Made alongside moderation: never kept or handed out unless it passed.
    if (options.gate && !(await options.gate.catch(() => false))) return fail(422, "That line can't be spoken in this voice.", "flagged");
    storeSpeech(line, sound, result.audio);
    return { ok: true, audio: result.audio, cached: false, ms: Date.now() - started, outputTokens: result.outputTokens, heldMs: result.heldMs };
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
    const sound = speechSoundOf(await getVoiceSettings(scope.householdId));
    // If the screen gives up waiting, stop the paid call too.
    const cancel = new AbortController();
    res.on("close", () => { if (!res.writableEnded) cancel.abort(); });
    const outcome = await speakLineShared(scope.householdId, text, sound, {
      // The server's own fixed wording ("Paused.") and cheers (lib/voiceCheers.ts) need no moderation.
      checked: await alreadyChecked(scope.householdId, text),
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

/**
 * GET /api/kiosk/voice/speech?timezone= — what Settings → Voice chose, as
 * the screen needs it (asked every minute): `tablet` (the tablet's own
 * voice), `style` (Homie's style), `sound` (the voice and style the server
 * speaks in, as X-Speech-Voice names it, so the screen forgets lines kept in
 * another), `show` (the same for each of the shows' announcers, for the fixed
 * lines the screen keeps for weeks), and in hype only `cheers`: today's hype cheer set ids
 * (lib/voiceCheerSeason.ts, by the screen's local date). Never the teams or
 * any other setting.
 */
router.get("/kiosk/voice/speech", requireKioskPairing, async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  try {
    const scope = getKioskScope(res);
    const settings = await getVoiceSettings(scope.householdId);
    // Whether shows are saved for parents (lib/savedShows.ts): then the lines it keeps must have a name to say.
    const saves = await checkSavingShows();
    const answer: { tablet: boolean; style: string; sound: string; show: Record<string, string | boolean>; cheers?: string[] } = {
      tablet: settings.speechChoice === TABLET_VOICE,
      style: settings.speechStyle,
      sound: speechSoundId(speechSoundOf(settings)),
      show: { ...showSoundIds(), ...(saves ? { saves: true } : {}) },
    };
    const timeZone = req.query.timezone === undefined ? null : resolveMaintenanceTimeZone(req.query.timezone);
    if (settings.speechStyle === "hype" && timeZone) {
      // A problem reading the teams just means the general set (the screen's default).
      answer.cheers = await getTickerSettings(scope.householdId)
        .then(({ settings: ticker }) => hypeCheerSets({ today: dateInMaintenanceTimeZone(timeZone), teams: ticker.teams, sports: ticker.kinds.sports !== false }))
        .catch(() => ["general"]);
    }
    res.json(answer);
  } catch {
    // Unknown: the screen keeps the OpenAI voice and what it knew.
    res.json({ tablet: false });
  }
});

/**
 * POST /api/kiosk/voice/speak-check {text} — whether the tablet may say this
 * line in its own voice: 200 {ok: true}, 422 (moderation refused it, or there
 * was nothing to say), 429 (limit), 503 (moderation didn't answer). Nothing is
 * made or kept but the "checked" mark; the line is never logged.
 */
router.post("/kiosk/voice/speak-check", requireKioskPairing, async (req, res) => {
  const started = Date.now();
  try {
    const scope = getKioskScope(res);
    const text = req.body?.text;
    if (typeof text !== "string" || !text.trim() || text.length > 2_000) {
      res.status(400).json({ error: "Send { text } (a short line)." });
      return;
    }
    const outcome = await speechChecker.check(scope.householdId, text);
    res.setHeader("Cache-Control", "no-store");
    if (outcome.ok) {
      // Only a real moderation call is worth a log line; timing only, never the line.
      if (outcome.how === "moderated") req.log.info({ ms: Date.now() - started }, "Wall screen speech check");
      res.json({ ok: true });
      return;
    }
    req.log.info({ ms: Date.now() - started, reason: outcome.reason }, "Wall screen speech check");
    res.status(outcome.status).json({ ok: false });
  } catch (err) {
    req.log.error({ errName: (err as Error)?.name }, "Failed to check a wall screen line");
    res.status(500).json({ ok: false });
  }
});

/**
 * POST /api/kiosk/voice/speak-stream {text, hype? | news?, role?, cached?} — the same line as raw 24 kHz
 * 16-bit mono PCM, streamed as it's made, so the screen starts talking about
 * a second sooner. Same checks, caps, cache and sharing as /speak; audio goes
 * out only as far as the model's transcript matches the line. Fails before
 * any audio with the same errors as /speak (the screen then uses its own
 * voice); a stream that stops early just ends.
 */
router.post("/kiosk/voice/speak-stream", requireKioskPairing, async (req, res) => {
  const started = Date.now();
  let voiceName: string | null = null;
  // The whole line in one go (made and checked already): the screen may keep a copy.
  let whole = false;
  // What the screen may call this line when it says a show played (lib/savedShows.ts).
  let lineName: string | null = null;
  let firstAudioMs: number | null = null;
  const begin = () => {
    if (res.headersSent) return;
    res.status(200);
    res.setHeader("Content-Type", "application/octet-stream");
    res.setHeader("X-Audio-Format", `pcm16le;rate=${SPEECH_SAMPLE_RATE};channels=1`);
    // Which voice and style, so the screen's own copies of lines never play in an old one.
    if (voiceName) res.setHeader("X-Speech-Voice", voiceName);
    if (whole) res.setHeader("X-Speech-Whole", "1");
    if (lineName) res.setHeader("X-Show-Line", lineName);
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
    const scope = getKioskScope(res);
    const text = req.body?.text;
    if (typeof text !== "string" || !text.trim() || text.length > 2_000) {
      res.status(400).json({ error: "Send { text } (a short line)." });
      return;
    }
    // A part of the game hype (the "Hype us up!" button): checked like any line, and made fresh
    // it also counts against the hype's own cap (HYPE_SPEECH_LIMITS).
    const hype = req.body?.hype === true;
    // A line of the family news (home-hub-web lib/kioskNewsShow.ts): the same, against its own cap (NEWS_SPEECH_LIMITS).
    const news = !hype && req.body?.news === true;
    // A line of a supplied pregame show (lib/gameShows.ts) or of the news: the host's, the co-host's or the rookie's. Only a role,
    // never a voice (showSound picks it); and always moderated, whatever its words look like, since they
    // came from outside.
    const role = (hype || news) && isShowVoiceRole(req.body?.role) ? req.body.role : null;
    const sound = role ? showSound(role) : speechSoundOf(await getVoiceSettings(scope.householdId));
    // Voice and style ("marin", "marin+hype"): the screen keeps lines only for the sound they were said in.
    voiceName = speechSoundId(sound);
    const words = clipForSpeech(text);
    if ((hype || news) && savingShows()) lineName = showLineName(scope.householdId, voiceName, words);
    if (req.body?.cached === true) {
      // After a show the screen asks for the finished copy of its fixed lines, to keep on the tablet (home-hub-web
      // lib/kioskLineStore.ts): what's in the cache, checked on both sides, or nothing. Never made, moderated or counted.
      const copy = cachedSpeech(words, sound);
      if (!copy) {
        res.status(204).end();
        return;
      }
      whole = true;
      send(wavToPcm(copy));
      res.end();
      // The tablet plays this one itself from now on, so the server's copy for saved shows stays as long.
      if (lineName) rememberShowLine(scope.householdId, lineName, words, wavToPcm(copy), true);
      return;
    }
    const cancel = new AbortController();
    res.on("close", () => { if (!res.writableEnded) cancel.abort(); });
    const outcome = await speakLineShared(scope.householdId, text, sound, {
      checked: role ? false : await alreadyChecked(scope.householdId, text),
      limits: hype ? HYPE_SPEECH_RULES : news ? NEWS_SPEECH_RULES : SPEECH_LIMITS,
      signal: cancel.signal,
      onAudio: send,
    });
    // Timing and cost only: never the line itself.
    req.log.info(
      outcome.ok
        // gateMs: how long the first audio waited for its words (lib/voiceSpeech.ts heldMs), on the line that made it.
        ? { ms: outcome.ms, firstAudioMs, cached: outcome.cached, outputTokens: outcome.outputTokens, streamed: true, ...(hype ? { hype: true } : {}), ...(news ? { news: true } : {}), ...(outcome.heldMs != null && !outcome.cached ? { gateMs: outcome.heldMs } : {}) }
        : { ms: outcome.ms, firstAudioMs, reason: outcome.reason, streamed: true, ...(hype ? { hype: true } : {}), ...(news ? { news: true } : {}) },
      "Wall screen speech",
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
    // After it has all been sent, in the background: the server's own copy, should this show be saved.
    if (lineName && outcome.ok) rememberShowLine(scope.householdId, lineName, words, wavToPcm(outcome.audio), false);
  } catch (err) {
    req.log.error({ errName: (err as Error)?.name, errCode: (err as { code?: string })?.code }, "Failed to speak on the wall screen");
    if (!res.headersSent) res.status(500).json({ error: "Internal server error" });
    else res.end();
  }
});

export default router;
