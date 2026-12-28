// A small stand-in API for trying the pregame show ("Hype us up!") in a
// browser: no database, no pairing, no real OpenAI. It answers the wall
// screen's few must-have reads and makes show lines through the real speech
// code (speakLineShared: moderation, caps, cache, streaming) against
// test/fake-openai.mjs. Nothing else of the API exists here.
//
//   FAKE_SPEECH_PAD_MS=250 node artifacts/api-server/test/fake-openai.mjs &
//   AI_INTEGRATIONS_OPENAI_BASE_URL=https://127.0.0.1:5074/v1 AI_INTEGRATIONS_OPENAI_API_KEY=fake \
//   NODE_TLS_REJECT_UNAUTHORIZED=0 pnpm --filter @workspace/api-server run sim:game-show-stage &
//   API_PROXY_TARGET=http://127.0.0.1:5078 PORT=5178 BASE_PATH=/ pnpm --filter @workspace/home-hub-web run dev
//
// Then open /kiosk, paste artifacts/home-hub-web/dev/kiosk-fake-summary.js in
// the console with window.__kioskFakeGame = "show" or "show-basketball" (or
// window.__kioskFakeNews = true for the family news), and
// window.__kioskShowGaps() lists the quiet between one line and the next.
import http from "node:http";
import { HYPE_SPEECH_RULES, NEWS_SPEECH_RULES } from "../src/lib/voiceLimits";
import { cachedSpeech, isShowVoiceRole, showSound, showSoundIds, speechSoundId, wavToPcm, type SpeechSound } from "../src/lib/voiceSpeech";
import { speakLineShared } from "../src/routes/kioskSpeech";

const PORT = Number(process.env.GAME_SHOW_STAGE_PORT ?? 5078);
const HOMIE: SpeechSound = { voice: "marin", style: "hype" };

function summary() {
  const now = new Date();
  const two = (n: number) => String(n).padStart(2, "0");
  const today = `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}`;
  return {
    today, weekStart: today, weather: null, photoVersion: null, theme: "cotton-candy", meals: [], chores: [], maintenance: [], reminders: [],
    calendar: { configured: false, events: [], failedCalendars: [] }, kids: [], people: [], game: null,
  };
}

const server = http.createServer(async (req, res) => {
  const json = (status: number, body: unknown) => {
    res.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" });
    res.end(JSON.stringify(body));
  };
  const path = (req.url ?? "").split("?")[0];
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  if (path === "/api/kiosk/screen") return json(200, { role: "home" });
  if (path === "/api/kiosk/summary") return json(200, summary());
  if (path === "/api/kiosk/voice/speech") return json(200, { tablet: false, style: HOMIE.style, sound: speechSoundId(HOMIE), show: showSoundIds() });
  if (path !== "/api/kiosk/voice/speak-stream") return json(404, {});
  const body = JSON.parse(Buffer.concat(chunks).toString() || "{}") as { text: string; hype?: boolean; news?: boolean; role?: unknown; cached?: boolean };
  const sound = isShowVoiceRole(body.role) ? showSound(body.role) : HOMIE;
  const cancel = new AbortController();
  res.on("close", () => { if (!res.writableEnded) cancel.abort(); });
  const begin = (whole: boolean) => {
    if (!res.headersSent) res.writeHead(200, { "Content-Type": "application/octet-stream", "X-Speech-Voice": speechSoundId(sound), ...(whole ? { "X-Speech-Whole": "1" } : {}) });
  };
  if (body.cached === true) {
    const copy = cachedSpeech(body.text, sound);
    if (!copy) return void res.writeHead(204).end();
    begin(true);
    return void res.end(wavToPcm(copy));
  }
  const outcome = await speakLineShared(1, body.text, sound, {
    checked: false, limits: body.news === true ? NEWS_SPEECH_RULES : HYPE_SPEECH_RULES, signal: cancel.signal,
    onAudio: pcm => { begin(false); res.write(pcm); },
  });
  console.log(`${speechSoundId(sound)}: ${outcome.ok ? `${outcome.ms} ms${outcome.cached ? ", kept" : ""}` : outcome.reason}`);
  if (!res.headersSent) {
    if (!outcome.ok) return json(outcome.status, { error: outcome.error });
    begin(true);
    res.write(wavToPcm(outcome.audio));
  }
  res.end();
});
server.listen(PORT, "127.0.0.1", () => console.log(`pregame show stage on http://127.0.0.1:${PORT}`));
