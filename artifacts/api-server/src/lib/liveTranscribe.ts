import WebSocket from "ws";
import { LIVE_STREAM_MAX_SECONDS } from "./voiceLimits";
import { reportLiveTranscription } from "./aiUsageReport";

// Live transcription for the wall screen's voice: the words are written while
// the person is still talking, so they're ready a moment after they stop,
// instead of uploading the finished clip and waiting for gpt-transcribe.
//
// The screen sends its Opus packets (the same ones it builds the clip from,
// about 3 KB a second) over a WebSocket to this server
// (routes/kioskLiveTranscribe.ts); the server decodes them to 24 kHz PCM and
// streams that to OpenAI's Realtime transcription (gpt-live-transcribe) with
// its own API key. Nothing about the session comes from the screen: the
// model, language, prompt and length cap are fixed here, and every second
// streamed is counted. Not WebRTC with a client secret: a secret can start
// several sessions until it expires, OpenAI says its session settings "can
// also be overridden by the client connection", a started session outlives
// it with no documented cap, and this server could neither count nor stop
// what it spends. A WebRTC track also plays in real time, so the sound
// buffered before a wake was spotted could only follow it late.
//
// gpt-live-transcribe has no turn detection of its own: the screen decides
// when a stretch of talk is over (lib/kioskLiveTurn.ts on the web) and asks
// for a commit; each commit's transcript comes back as one segment.
// Never log the words; numbers and fixed codes only.

export const LIVE_TRANSCRIBE_MODEL = "gpt-live-transcribe";
/** What Realtime transcription takes: 16-bit little-endian mono PCM at 24 kHz. */
export const LIVE_RATE = 24_000;
/** OpenAI refuses a commit with less than 100 ms of new audio. */
export const MIN_COMMIT_SAMPLES = LIVE_RATE / 10;
/** How long to wait for OpenAI's socket and the session's settings. */
export const LIVE_LINK_TIMEOUT_MS = 5_000;
/** A screen's connection lasts at most this long (a follow-up window, ten seconds of talk, the last words). */
export const LIVE_SOCKET_MAX_MS = 30_000;
/** Connected but never started (a follow-up nobody answered): closed after this. */
export const LIVE_START_WITHIN_MS = 15_000;
/** One Opus packet is at most 1,275 bytes (RFC 6716); anything bigger isn't one. */
export const MAX_PACKET_BYTES = 1_500;
/** Text frames from the screen are tiny ({"t":"commit","n":3}). */
export const MAX_TEXT_BYTES = 200;
/** Commits a stream (one per pause in talking). */
export const MAX_COMMITS = 20;
/** A segment's words, at most (the same as /transcribe and /command, VOICE_TEXT_MAX). */
const MAX_SEGMENT_CHARS = 300;
/** Packets that won't decode before the stream is given up on. */
const MAX_DECODE_ERRORS = 5;

export type LiveDelay = "minimal" | "low" | "medium" | "high" | "xhigh";
const DELAYS: readonly LiveDelay[] = ["minimal", "low", "medium", "high", "xhigh"];
/**
 * How far behind the audio the model may write (OpenAI: lower is earlier
 * partial text, higher can be more accurate). The screen only reads whole
 * segments after a commit, which the model finishes as soon as it's asked;
 * measured with test:voice-live-transcribe-live.
 */
export const DEFAULT_LIVE_DELAY: LiveDelay = "low";

/** VOICE_LIVE_TRANSCRIBE=1 turns it on (default off). */
export function liveTranscribeOn(env: NodeJS.ProcessEnv = process.env): boolean {
  return /^(1|true|on|yes)$/i.test((env.VOICE_LIVE_TRANSCRIBE ?? "").trim());
}

/** VOICE_LIVE_DELAY, else the default. */
export function liveDelay(env: NodeJS.ProcessEnv = process.env): LiveDelay {
  const wanted = (env.VOICE_LIVE_DELAY ?? "").trim() as LiveDelay;
  return DELAYS.includes(wanted) ? wanted : DEFAULT_LIVE_DELAY;
}

/** The whole session, fixed on the server: transcription only, this model, English, the household's names. */
export function liveSessionUpdate(prompt: string, delay: LiveDelay = DEFAULT_LIVE_DELAY) {
  return {
    type: "session.update",
    session: {
      type: "transcription",
      audio: {
        input: {
          format: { type: "audio/pcm", rate: LIVE_RATE },
          transcription: { model: LIVE_TRANSCRIBE_MODEL, prompt, languages: ["en"], delay },
          turn_detection: null,
        },
      },
    },
  };
}

/** Floats (−1…1) to 16-bit little-endian PCM. */
export function toPcm16(samples: Float32Array): Buffer {
  const out = Buffer.alloc(samples.length * 2);
  for (let i = 0; i < samples.length; i++) {
    const clamped = Math.max(-1, Math.min(1, samples[i]));
    out.writeInt16LE(Math.round(clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff), i * 2);
  }
  return out;
}

/** An error code from OpenAI made safe to log: a short word, never its message. */
export function safeCode(value: unknown): string {
  return typeof value === "string" && /^[a-z0-9_.-]{1,64}$/i.test(value) ? value : "other";
}

export interface LiveLinkHandlers {
  committed(itemId: string): void;
  completed(itemId: string, text: string): void;
  failed(itemId: string): void;
  /** Partial words as they're written (the relay doesn't use them; the live check measures them). */
  delta?(itemId: string, text: string): void;
  /** The link broke after it was ready (fatal for the stream). */
  broken(code: string): void;
}

/** An open, configured Realtime transcription session. */
export interface LiveLink {
  /** 16-bit PCM at 24 kHz. */
  append(pcm: Buffer): void;
  commit(): void;
  close(): void;
}

export type OpenLiveLink = (prompt: string, handlers: LiveLinkHandlers) => Promise<LiveLink>;

/**
 * Opens OpenAI's Realtime transcription socket with the server's key and
 * resolves once the session's settings are confirmed (session.updated).
 */
export function openOpenAiLiveLink(config: { baseURL: string; apiKey: string; delay: LiveDelay; timeoutMs?: number }): OpenLiveLink {
  return (prompt, handlers) => new Promise<LiveLink>((resolve, reject) => {
    const url = `${config.baseURL.replace(/\/+$/, "").replace(/^http/, "ws")}/realtime?intent=transcription`;
    const socket = new WebSocket(url, { headers: { Authorization: `Bearer ${config.apiKey}` }, maxPayload: 1 << 20, handshakeTimeout: config.timeoutMs ?? LIVE_LINK_TIMEOUT_MS });
    let ready = false;
    let over = false;
    const fail = (code: string) => {
      if (over) return;
      over = true;
      clearTimeout(timer);
      try { socket.close(); } catch { /* already closed */ }
      if (ready) handlers.broken(code);
      else reject(new Error(code));
    };
    // Listen for errors from the very start: an unhandled one would crash the whole server.
    socket.on("error", () => fail("socket_error"));
    socket.on("close", () => fail("closed"));
    const timer = setTimeout(() => fail("timeout"), config.timeoutMs ?? LIVE_LINK_TIMEOUT_MS);
    const send = (event: Record<string, unknown>) => {
      if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(event));
    };
    socket.on("open", () => send(liveSessionUpdate(prompt, config.delay)));
    socket.on("message", raw => {
      let event: { type?: string; item_id?: unknown; transcript?: unknown; delta?: unknown; error?: { code?: unknown } };
      try {
        event = JSON.parse(raw.toString());
      } catch {
        return;
      }
      switch (event.type) {
        case "session.updated":
          if (ready || over) return;
          ready = true;
          clearTimeout(timer);
          resolve({
            append: pcm => send({ type: "input_audio_buffer.append", audio: pcm.toString("base64") }),
            commit: () => send({ type: "input_audio_buffer.commit" }),
            close: () => {
              over = true;
              try { socket.close(); } catch { /* already closed */ }
            },
          });
          return;
        case "error":
          fail(safeCode(event.error?.code));
          return;
        case "input_audio_buffer.committed":
          if (typeof event.item_id === "string") handlers.committed(event.item_id);
          return;
        case "conversation.item.input_audio_transcription.completed":
          if (typeof event.item_id === "string") handlers.completed(event.item_id, typeof event.transcript === "string" ? event.transcript : "");
          return;
        case "conversation.item.input_audio_transcription.failed":
          if (typeof event.item_id === "string") handlers.failed(event.item_id);
          return;
        case "conversation.item.input_audio_transcription.delta":
          if (typeof event.item_id === "string" && typeof event.delta === "string") handlers.delta?.(event.item_id, event.delta);
          return;
        default:
          // session.created and the rest.
          return;
      }
    });
  });
}

/** Messages to the screen. */
export type LiveToScreen =
  | { t: "ready" }
  | { t: "text"; n: number; text: string }
  | { t: "failed"; n: number }
  | { t: "cap" }
  | { t: "off" | "busy" | "limit" | "error" };

export type LiveOutcome = "ended" | "gone" | "timeout" | "idle" | "error" | "limit" | "protocol" | "link_failed" | "link_broken" | "decode";

export interface LiveSummary {
  outcome: LiveOutcome;
  /** Audio streamed to OpenAI (what's billed). */
  audioMs: number;
  commits: number;
  texts: number;
  failed: number;
  /** Start to OpenAI's session being ready. */
  readyMs: number | null;
  decodeErrors: number;
  /** OpenAI's error code, when it had one. */
  code?: string;
}

export interface LiveRelayDeps {
  now(): number;
  /** One Opus packet to 24 kHz mono samples; null when it doesn't decode. */
  decode(packet: Uint8Array): Float32Array | null;
  /** Opens OpenAI's side (the prompt is the household's, fixed by the caller). */
  openLink(handlers: LiveLinkHandlers): Promise<LiveLink>;
  /** Limits when the stream starts: a transcription slot, and seconds left today. Returns the seconds this stream may use (0: refused). */
  start(): number;
  /** Seconds streamed, as they go (the daily budgets). */
  spend(seconds: number): void;
  toScreen(message: LiveToScreen): void;
  /** Closes the screen's socket (after any last message). */
  closeScreen(): void;
  log(summary: LiveSummary): void;
}

/**
 * One screen's live stream: the protocol, the 12-second cap and the hand-off
 * to OpenAI. From the screen: {"t":"start"} (open OpenAI's side), binary
 * frames (one Opus packet each, in order), {"t":"commit","n":N} (N counts
 * up from 1: everything sent so far is one segment), {"t":"end"}.
 */
export class LiveRelay {
  private started = false;
  private finished = false;
  private link: LiveLink | null = null;
  /** Before OpenAI is ready: audio, and commits (their number) where they fall in it. */
  private held: Array<Buffer | number> = [];
  private pending: Buffer[] = [];
  private pendingSamples = 0;
  private uncommittedSamples = 0;
  private streamedSamples = 0;
  private capSamples = 0;
  private capped = false;
  private lastCommit = 0;
  /** Commits sent to OpenAI, waiting for their item id. */
  private awaitingItem: number[] = [];
  private itemToCommit = new Map<string, number>();
  private earlyResults = new Map<string, { text: string } | { failed: true }>();
  private startedAt = 0;
  private readyMs: number | null = null;
  private counts = { commits: 0, texts: 0, failed: 0, decodeErrors: 0 };

  constructor(private readonly deps: LiveRelayDeps) {}

  /** A text frame from the screen. */
  text(raw: string): void {
    if (this.finished) return;
    if (raw.length > MAX_TEXT_BYTES) return this.finish("protocol", "error");
    let message: { t?: unknown; n?: unknown };
    try {
      message = JSON.parse(raw);
    } catch {
      return this.finish("protocol", "error");
    }
    if (message.t === "start") return this.start();
    if (message.t === "end") return this.finish("ended");
    if (message.t === "commit") {
      const n = message.n;
      if (!this.started || typeof n !== "number" || !Number.isInteger(n) || n !== this.lastCommit + 1 || n > MAX_COMMITS) return this.finish("protocol", "error");
      this.lastCommit = n;
      return this.commit(n);
    }
    this.finish("protocol", "error");
  }

  /** A binary frame: one Opus packet. */
  packet(data: Uint8Array): void {
    if (this.finished) return;
    if (!this.started || data.length === 0 || data.length > MAX_PACKET_BYTES) return this.finish("protocol", "error");
    if (this.capped) return;
    const samples = this.deps.decode(data);
    if (!samples) {
      this.counts.decodeErrors += 1;
      if (this.counts.decodeErrors >= MAX_DECODE_ERRORS) this.finish("decode", "error");
      return;
    }
    let usable = samples;
    const room = this.capSamples - this.streamedSamples - this.heldSamples() - this.pendingSamples;
    if (usable.length > room) {
      usable = usable.subarray(0, Math.max(0, room));
      this.capped = true;
    }
    if (usable.length) {
      const pcm = toPcm16(usable);
      if (this.link) {
        this.pending.push(pcm);
        this.pendingSamples += usable.length;
        // About 60 ms at a time: often enough that the model keeps up, without an event per packet.
        if (this.pendingSamples >= LIVE_RATE * 0.06) this.flush();
      } else {
        this.held.push(pcm);
      }
    }
    if (this.capped) this.deps.toScreen({ t: "cap" });
  }

  /** The screen's socket closed. */
  gone(): void {
    this.finish("gone");
  }

  /** The screen's socket lived too long, or never started. */
  timedOut(neverStarted: boolean): void {
    this.finish(neverStarted ? "idle" : "timeout");
  }

  /** Something on this server failed (the decoder): the screen goes back to clips. */
  abort(): void {
    this.finish("decode", "error");
  }

  /** The screen asked for OpenAI's side (only then is anything paid for). */
  get isStarted(): boolean {
    return this.started;
  }

  private heldSamples(): number {
    return this.held.reduce<number>((sum, item) => sum + (typeof item === "number" ? 0 : item.length / 2), 0);
  }

  private start(): void {
    if (this.started) return this.finish("protocol", "error");
    this.started = true;
    this.startedAt = this.deps.now();
    const seconds = Math.min(this.deps.start(), LIVE_STREAM_MAX_SECONDS);
    if (seconds <= 0) return this.finish("limit", "limit");
    this.capSamples = Math.floor(seconds * LIVE_RATE);
    this.deps.openLink({
      committed: itemId => this.committed(itemId),
      completed: (itemId, text) => this.result(itemId, { text }),
      failed: itemId => this.result(itemId, { failed: true }),
      broken: code => this.finish("link_broken", "error", code),
    }).then(link => {
      if (this.finished) { link.close(); return; }
      this.link = link;
      this.readyMs = this.deps.now() - this.startedAt;
      this.deps.toScreen({ t: "ready" });
      // What came while it opened, in order: each commit covers just the audio before it.
      for (const item of this.held.splice(0)) {
        if (typeof item === "number") {
          this.commit(item);
        } else {
          this.pending.push(item);
          this.pendingSamples += item.length / 2;
        }
      }
      this.flush();
    }, (error: unknown) => {
      this.finish("link_failed", "error", safeCode((error as Error)?.message));
    }).catch(() => {
      // Something above threw (replaying what was held): close everything rather than leave it half open.
      this.finish("error", "error");
    });
  }

  private flush(): void {
    if (!this.link || this.pendingSamples === 0) return;
    const pcm = Buffer.concat(this.pending);
    this.link.append(pcm);
    this.streamedSamples += this.pendingSamples;
    this.uncommittedSamples += this.pendingSamples;
    this.deps.spend(this.pendingSamples / LIVE_RATE);
    this.pending = [];
    this.pendingSamples = 0;
  }

  private commit(n: number): void {
    if (!this.link) {
      this.held.push(n);
      return;
    }
    this.flush();
    this.counts.commits += 1;
    // Too little since the last one: nothing to write (OpenAI would refuse it).
    if (this.uncommittedSamples < MIN_COMMIT_SAMPLES) {
      this.deps.toScreen({ t: "text", n, text: "" });
      return;
    }
    this.uncommittedSamples = 0;
    this.awaitingItem.push(n);
    this.link.commit();
  }

  private committed(itemId: string): void {
    const n = this.awaitingItem.shift();
    if (n === undefined) return;
    this.itemToCommit.set(itemId, n);
    const early = this.earlyResults.get(itemId);
    if (early) {
      this.earlyResults.delete(itemId);
      this.result(itemId, early);
    }
  }

  private result(itemId: string, result: { text: string } | { failed: true }): void {
    if (this.finished) return;
    const n = this.itemToCommit.get(itemId);
    if (n === undefined) {
      // Completed before its commit was confirmed: matched when it is.
      if (this.earlyResults.size < MAX_COMMITS) this.earlyResults.set(itemId, result);
      return;
    }
    this.itemToCommit.delete(itemId);
    if ("failed" in result) {
      this.counts.failed += 1;
      this.deps.toScreen({ t: "failed", n });
    } else {
      this.counts.texts += 1;
      this.deps.toScreen({ t: "text", n, text: result.text.trim().slice(0, MAX_SEGMENT_CHARS) });
    }
  }

  private finish(outcome: LiveOutcome, tell?: "error" | "limit", code?: string): void {
    if (this.finished) return;
    this.finished = true;
    if (tell) this.deps.toScreen({ t: tell });
    this.link?.close();
    this.link = null;
    this.held = [];
    this.pending = [];
    this.deps.closeScreen();
    // For the AI usage card: seconds of audio sent, nothing else (lib/aiUsage.ts).
    reportLiveTranscription(LIVE_TRANSCRIBE_MODEL, Math.ceil(this.streamedSamples / LIVE_RATE));
    this.deps.log({
      outcome,
      audioMs: Math.round((this.streamedSamples / LIVE_RATE) * 1000),
      commits: this.counts.commits,
      texts: this.counts.texts,
      failed: this.counts.failed,
      readyMs: this.readyMs,
      decodeErrors: this.counts.decodeErrors,
      ...(code ? { code } : {}),
    });
  }
}

/**
 * Same-site pages only (a page elsewhere can't use the screen's cookie to
 * open a stream). A request without an Origin isn't from a browser page, and
 * the cookie is its credential, as on every kiosk route.
 */
export function liveOriginAllowed(origin: string | undefined, hosts: Array<string | undefined>, production: boolean, extra: string[] = []): boolean {
  if (!origin) return true;
  let url: URL;
  try {
    url = new URL(origin);
  } catch {
    return false;
  }
  if (!production) return true;
  if (extra.includes(origin)) return true;
  if (url.protocol !== "https:") return false;
  const known = hosts.flatMap(host => (host ?? "").split(",")).map(host => host.trim().toLowerCase()).filter(Boolean);
  return known.includes(url.host.toLowerCase());
}
