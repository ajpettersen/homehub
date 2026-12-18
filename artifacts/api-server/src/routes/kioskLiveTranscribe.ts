import { STATUS_CODES, type IncomingMessage, type Server } from "node:http";
import type { Duplex } from "node:stream";
import { WebSocketServer, WebSocket, type RawData } from "ws";
import { OpusDecoder } from "opus-decoder";
import { openai } from "@workspace/integrations-openai-ai-server";
import { HOME_SCREEN_ONLY, kioskScopeFor } from "../lib/kioskAccess";
import { LIVE_OPEN_LIMITS, LIVE_SECONDS, LIVE_STREAM_MAX_SECONDS, TRANSCRIBE_LIMITS, takeVoiceSlot } from "../lib/voiceLimits";
import {
  LIVE_RATE,
  LIVE_SOCKET_MAX_MS,
  LIVE_START_WITHIN_MS,
  LiveRelay,
  liveOriginAllowed,
  liveDelay,
  liveTranscribeOn,
  openOpenAiLiveLink,
  type LiveToScreen,
} from "../lib/liveTranscribe";
import { logger } from "../lib/logger";
import { transcriptionPromptFor } from "./kioskVoice";

// GET /api/kiosk/voice/live (a WebSocket): the wall screen's live
// transcription stream (lib/liveTranscribe.ts says how it works and why it's
// a relay). Not an Express route, since Express doesn't take WebSockets, so
// it does what requireKioskPairing does itself, with the same function: a
// paired home screen only (kioskScopeFor with HOME_SCREEN_ONLY;
// test:kiosk-screens checks it). Then, before anything is paid for: the
// switch (VOICE_LIVE_TRANSCRIBE), connections a minute, streams at once,
// and when the screen starts a stream, a transcription slot and the day's
// seconds (lib/voiceLimits.ts). Nothing the screen sends can change the
// session; the log has numbers and fixed codes only, never words or audio.

export const LIVE_PATH = "/api/kiosk/voice/live";
/** Streams open at once: a turn and the follow-up after it can overlap for a moment. */
const OPEN_PER_HOUSEHOLD = 2;
const OPEN_ALL = 10;
/** Frames from the screen: an Opus packet (≤ 1,500 bytes) or a tiny JSON line. */
const MAX_FRAME_BYTES = 4_096;

const openCount = new Map<number, number>();
let openAll = 0;


function refuse(socket: Duplex, status: number): void {
  try {
    socket.write(`HTTP/1.1 ${status} ${STATUS_CODES[status] ?? ""}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
  } catch {
    // The screen already went away.
  }
  socket.destroy();
}

/** Listens for the stream's WebSocket on the API's own HTTP server. */
export function attachLiveTranscribe(server: Server): void {
  const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_FRAME_BYTES, perMessageDeflate: false });
  server.on("upgrade", (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    socket.on("error", () => undefined);
    void upgrade(wss, req, socket, head).catch(() => refuse(socket, 500));
  });
}

async function upgrade(wss: WebSocketServer, req: IncomingMessage, socket: Duplex, head: Buffer): Promise<void> {
  // The only WebSocket this server takes. Add new ones here, by path.
  if ((req.url ?? "").split("?")[0] !== LIVE_PATH) return refuse(socket, 404);
  const extra = (process.env.EXTRA_ALLOWED_ORIGINS ?? "").split(",").map(origin => origin.trim()).filter(Boolean);
  const forwarded = req.headers["x-forwarded-host"];
  if (!liveOriginAllowed(req.headers.origin, [req.headers.host, Array.isArray(forwarded) ? forwarded.join(",") : forwarded], process.env.NODE_ENV === "production", extra)) {
    return refuse(socket, 403);
  }
  const check = await kioskScopeFor(req.headers.cookie, HOME_SCREEN_ONLY);
  if (!check.ok) return refuse(socket, check.status);
  const householdId = check.scope.householdId;
  if (!takeVoiceSlot(LIVE_OPEN_LIMITS, householdId)) return refuse(socket, 429);
  if ((openCount.get(householdId) ?? 0) >= OPEN_PER_HOUSEHOLD || openAll >= OPEN_ALL) return refuse(socket, 429);
  wss.handleUpgrade(req, socket, head, ws => serve(ws, householdId));
}

function serve(ws: WebSocket, householdId: number): void {
  openCount.set(householdId, (openCount.get(householdId) ?? 0) + 1);
  openAll += 1;
  let counted = true;
  const release = () => {
    if (!counted) return;
    counted = false;
    const left = (openCount.get(householdId) ?? 1) - 1;
    if (left > 0) openCount.set(householdId, left);
    else openCount.delete(householdId);
    openAll = Math.max(0, openAll - 1);
  };
  // Released however the socket ends, even if setting up below throws.
  ws.on("close", release);
  ws.on("error", () => undefined);
  const say = (message: LiveToScreen) => {
    if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(message));
  };
  if (!liveTranscribeOn()) {
    // Switched off: the screen transcribes clips as before and doesn't ask again for a while.
    say({ t: "off" });
    ws.close(4001);
    release();
    return;
  }
  try {
    relayTo(ws, householdId, say);
  } catch (err) {
    // Couldn't set up (the decoder, most likely): the screen goes back to clips.
    logger.warn({ errName: (err as Error)?.name }, "Wall screen live transcription failed to start");
    release();
    say({ t: "error" });
    try { ws.close(1011); } catch { /* already closing */ }
  }
}

function relayTo(ws: WebSocket, householdId: number, say: (message: LiveToScreen) => void): void {
  const decoder = new OpusDecoder({ channels: 1, sampleRate: LIVE_RATE });
  try {
    wire(ws, householdId, say, decoder);
  } catch (err) {
    try { decoder.free(); } catch { /* never ready */ }
    throw err;
  }
}

function wire(ws: WebSocket, householdId: number, say: (message: LiveToScreen) => void, decoder: OpusDecoder<typeof LIVE_RATE>): void {
  const relay = new LiveRelay({
    now: () => Date.now(),
    decode: packet => {
      const decoded = decoder.decodeFrame(packet);
      if (decoded.errors.length || !decoded.samplesDecoded || !decoded.channelData[0]) return null;
      return decoded.channelData[0];
    },
    openLink: async handlers => {
      const prompt = await transcriptionPromptFor(householdId);
      return openOpenAiLiveLink({ baseURL: openai.baseURL, apiKey: openai.apiKey ?? "", delay: liveDelay() })(prompt, handlers);
    },
    start: () => {
      const left = Math.min(LIVE_STREAM_MAX_SECONDS, LIVE_SECONDS.household.left(`household:${householdId}`), LIVE_SECONDS.all.left("all"));
      // Under a second left today: not worth opening.
      if (left < 1) return 0;
      if (!takeVoiceSlot(TRANSCRIBE_LIMITS, householdId)) return 0;
      return left;
    },
    spend: seconds => {
      LIVE_SECONDS.household.spend(`household:${householdId}`, seconds);
      LIVE_SECONDS.all.spend("all", seconds);
    },
    toScreen: say,
    closeScreen: () => {
      if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) ws.close(1000);
    },
    // Numbers and fixed codes only.
    log: summary => logger.info({ ...summary, sessionSecs: Math.round(summary.audioMs / 100) / 10 }, "Wall screen live transcription"),
  });

  const lifetime = setTimeout(() => relay.timedOut(false), LIVE_SOCKET_MAX_MS);
  const startBy = setTimeout(() => { if (!relay.isStarted) relay.timedOut(true); }, LIVE_START_WITHIN_MS);
  // Frames are handled in order, once the decoder is ready (it compiles its WebAssembly first).
  let chain: Promise<void> = decoder.ready.catch(() => relay.abort());
  ws.on("message", (data: RawData, isBinary: boolean) => {
    const bytes = Buffer.isBuffer(data) ? data : Array.isArray(data) ? Buffer.concat(data) : Buffer.from(data);
    chain = chain.then(() => {
      if (isBinary) relay.packet(new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength));
      else relay.text(bytes.toString("utf8"));
    }).catch(() => relay.abort());
  });
  ws.on("close", () => {
    clearTimeout(lifetime);
    clearTimeout(startBy);
    relay.gone();
    void chain.finally(() => { try { decoder.free(); } catch { /* already freed */ } });
  });
}
