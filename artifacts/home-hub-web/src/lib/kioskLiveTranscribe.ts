// Live transcription for Talk (shared microphone only): the clip's own Opus
// packets go to the server while the person talks (/api/kiosk/voice/live, a
// WebSocket; the server decodes them and streams them to OpenAI's live
// transcription), and the words come back a segment at a time, each a
// fraction of a second after a pause (lib/kioskLiveTurn.ts decides when).
// The clip is still recorded as before: when anything here fails, or the
// server's switch is off, the turn falls back to sending the clip.
//
// Audio goes only once someone is talking in a turn (a tap or wake turn from
// its start, the sound after the name included; a follow-up from just before
// its talking began), never otherwise. Numbers only leave this file for the
// log (`liveStats`), never words.

/** Why a turn didn't use live words, as a number for the /command log line. */
export const LIVE_FALLBACK = {
  /** The server's switch is off (VOICE_LIVE_TRANSCRIBE). */
  off: 1,
  /** Couldn't connect, or the server refused (not paired, too many). */
  connect: 2,
  /** The connection closed before the words were in. */
  closed: 3,
  /** OpenAI couldn't write a segment. */
  failed: 4,
  /** The words didn't come back in time: the clip was transcribed too and answered first. */
  slow: 5,
  /** The day's live seconds or transcriptions are used up. */
  limit: 6,
  /** This browser can't make Opus packets. */
  noOpus: 7,
  /** Something went wrong on the server (OpenAI's side, the decoder). */
  error: 8,
} as const;
export type LiveFallback = (typeof LIVE_FALLBACK)[keyof typeof LIVE_FALLBACK];

/** The server said the switch is off: don't ask again for this long. */
const OFF_FOR_MS = 10 * 60_000;
/** After a failure, wait this long before trying live again (doubling, up to OFF_FOR_MS). */
const RETRY_AFTER_MS = 30_000;
/** Packets kept before sending starts: 12 s of 20 ms packets. */
const MAX_KEPT = 600;

let offUntil = 0;
let failuresInARow = 0;
let streamsOpened = 0;

/** Whether to try live transcription for the next turn. */
export function liveTranscribeWanted(now = performance.now()): boolean {
  return typeof WebSocket !== "undefined" && now >= offUntil;
}

function noteFailure(code: LiveFallback): void {
  if (code === LIVE_FALLBACK.off) {
    offUntil = performance.now() + OFF_FOR_MS;
    return;
  }
  // A turn that simply ran slow isn't the stream's fault.
  if (code === LIVE_FALLBACK.slow) return;
  failuresInARow += 1;
  offUntil = performance.now() + Math.min(OFF_FOR_MS, RETRY_AFTER_MS * 2 ** (failuresInARow - 1));
}

export interface LiveStream {
  /** One Opus packet, `atMs` into the recording (pre-roll included). Kept until sending starts. */
  packet(data: Uint8Array, atMs: number): void;
  /** Opens OpenAI's side (nothing is paid until audio goes). */
  start(): void;
  /** Sends the kept packets from `fromMs` into the recording, then every packet as it comes. */
  send(fromMs: number): void;
  /** Everything sent so far is segment n (1, 2, …). */
  commit(n: number): void;
  /** Done with it: closes the connection. */
  end(): void;
  /** Still able to give words: not failed or closed. */
  usable(): boolean;
  /** Connected to OpenAI (the server said ready). */
  ready(): boolean;
  /** Why it stopped being usable, if it did. */
  failure(): LiveFallback | null;
  /** Marks it failed by the screen's own call (a slow last segment). */
  fail(code: LiveFallback): void;
  /** Numbers for the log: ms of audio sent, connect-to-ready ms. */
  stats(): { sentMs: number; readyMs: number | null };
}

/**
 * Opens a stream for one turn. `onSegment` gets each segment's words;
 * `onChange` is called when it becomes ready or fails.
 */
export function openLiveStream(handlers: { onSegment: (n: number, text: string) => void; onChange: () => void }): LiveStream {
  const kept: Array<{ data: Uint8Array; atMs: number }> = [];
  let socket: WebSocket | null = null;
  let isReady = false;
  let sending = false;
  let started = false;
  let ended = false;
  let failedWith: LiveFallback | null = null;
  /** The first and last packet sent (ms into the recording), for how much audio went. */
  let firstSentAt: number | null = null;
  let lastSentAt = 0;
  let openedAt = performance.now();
  let readyMs: number | null = null;
  /** Messages for before the socket opens. */
  const queue: Array<string | Uint8Array> = [];

  const fail = (code: LiveFallback) => {
    if (failedWith !== null || ended) return;
    failedWith = code;
    noteFailure(code);
    try { socket?.close(); } catch { /* already closed */ }
    handlers.onChange();
  };
  const sendRaw = (message: string | Uint8Array) => {
    if (failedWith !== null || ended) return;
    if (!socket || socket.readyState === WebSocket.CONNECTING) { queue.push(message); return; }
    if (socket.readyState !== WebSocket.OPEN) return;
    socket.send(message);
  };
  const sendPacket = (data: Uint8Array, atMs: number) => {
    firstSentAt ??= atMs;
    lastSentAt = atMs;
    sendRaw(data);
  };

  try {
    const scheme = window.location.protocol === "https:" ? "wss" : "ws";
    socket = new WebSocket(`${scheme}://${window.location.host}/api/kiosk/voice/live`);
    socket.binaryType = "arraybuffer";
    streamsOpened += 1;
    openedAt = performance.now();
  } catch {
    failedWith = LIVE_FALLBACK.connect;
    noteFailure(LIVE_FALLBACK.connect);
  }
  socket?.addEventListener("open", () => {
    for (const message of queue.splice(0)) socket?.send(message);
  });
  socket?.addEventListener("message", event => {
    if (typeof event.data !== "string") return;
    let message: { t?: string; n?: number; text?: string };
    try {
      message = JSON.parse(event.data);
    } catch {
      return;
    }
    switch (message.t) {
      case "ready":
        isReady = true;
        failuresInARow = 0;
        readyMs = Math.round(performance.now() - openedAt);
        handlers.onChange();
        return;
      case "text":
        if (typeof message.n === "number" && typeof message.text === "string") handlers.onSegment(message.n, message.text);
        return;
      case "failed":
        return fail(LIVE_FALLBACK.failed);
      case "off":
        return fail(LIVE_FALLBACK.off);
      case "limit":
      case "busy":
        return fail(LIVE_FALLBACK.limit);
      case "error":
        return fail(LIVE_FALLBACK.error);
      default:
        // "cap": the stream's 12 s are used; the turn ends at the recording's own 10 s cap.
        return;
    }
  });
  socket?.addEventListener("error", () => fail(isReady ? LIVE_FALLBACK.closed : LIVE_FALLBACK.connect));
  socket?.addEventListener("close", () => {
    if (!ended) fail(isReady ? LIVE_FALLBACK.closed : LIVE_FALLBACK.connect);
  });

  return {
    packet(data, atMs) {
      if (failedWith !== null || ended) return;
      if (sending) sendPacket(data, atMs);
      else if (kept.length < MAX_KEPT) kept.push({ data, atMs });
    },
    start() {
      if (started) return;
      started = true;
      openedAt = Math.min(openedAt, performance.now());
      sendRaw(JSON.stringify({ t: "start" }));
    },
    send(fromMs) {
      if (sending) return;
      this.start();
      sending = true;
      for (const packet of kept.splice(0)) if (packet.atMs >= fromMs) sendPacket(packet.data, packet.atMs);
    },
    commit(n) {
      sendRaw(JSON.stringify({ t: "commit", n }));
    },
    end() {
      if (ended) return;
      // Ask the server to finish first (it closes OpenAI's side), then close.
      try { if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ t: "end" })); } catch { /* closing anyway */ }
      ended = true;
      try { socket?.close(); } catch { /* already closed */ }
    },
    usable: () => failedWith === null && !ended,
    ready: () => isReady && failedWith === null,
    failure: () => failedWith,
    fail,
    stats: () => ({ sentMs: firstSentAt === null ? 0 : Math.round(lastSentAt - firstSentAt + 20), readyMs }),
  };
}

/** Streams opened since the page loaded (for the log). */
export function liveStreamsOpened(): number {
  return streamsOpened;
}
