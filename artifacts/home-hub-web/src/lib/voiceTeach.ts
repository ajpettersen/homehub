// Settings → Voice → Teach Homie a voice: records one take of someone saying
// the wake name, in this browser, and turns it into the wall screen's
// template (public/kiosk-wake/voices.js, the same code the tablet listens
// with). The sound itself never leaves this page: only the template is sent.

export type VoiceTemplate = number[][];

interface VoicesApi {
  RATE: number;
  template(samples: Float32Array): VoiceTemplate | null;
  oddOneOut(templates: VoiceTemplate[]): number;
}

const ASSET_BASE = `${import.meta.env.BASE_URL}kiosk-wake/`;
/** The same version the wall screen asks for (vite.config.ts), so both sides measure sound with the same code. */
const ASSET_VERSION = `?v=${import.meta.env.VITE_KIOSK_WAKE_VERSION}`;
/** Longest take, and how long after the voice stops a take ends by itself. */
const TAKE_MAX_MS = 3_000;
const QUIET_END_MS = 600;
/** Loud enough to count as someone talking (RMS of a 20 ms piece). */
const SPEECH_LEVEL = 0.02;
/** Room sound kept from just before each take (the tablet always hears the room before the name). */
const PRE_ROLL_MS = 500;

let loading: Promise<VoicesApi> | null = null;

/** Loads voices.js once (a plain script that sets window.HomeHubVoices). */
export function loadVoices(): Promise<VoicesApi> {
  const existing = (window as unknown as { HomeHubVoices?: VoicesApi }).HomeHubVoices;
  if (existing) return Promise.resolve(existing);
  loading ??= new Promise<VoicesApi>((resolve, reject) => {
    const script = document.createElement("script");
    script.src = `${ASSET_BASE}voices.js${ASSET_VERSION}`;
    script.async = true;
    script.onload = () => {
      const api = (window as unknown as { HomeHubVoices?: VoicesApi }).HomeHubVoices;
      if (api) resolve(api); else reject(new Error("voices.js didn't load"));
    };
    script.onerror = () => { loading = null; reject(new Error("voices.js didn't load")); };
    document.head.appendChild(script);
  });
  return loading;
}

/**
 * The microphone for a recording session. Asks for what the wall screen asks
 * for (echo cancellation and gain control, no noise suppression), so the
 * recordings and the tablet hear alike.
 */
export class TeachMicrophone {
  private media: MediaStream | null = null;
  private context: AudioContext | null = null;
  private node: AudioWorkletNode | null = null;
  private onChunk: ((chunk: Float32Array) => void) | null = null;
  /** The last half second of the room, always kept while open. */
  private recent: Float32Array[] = [];

  async open(): Promise<void> {
    if (this.media) return;
    if (!navigator.mediaDevices?.getUserMedia || typeof AudioWorkletNode === "undefined") throw new Error("unsupported");
    this.media = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: false, autoGainControl: true } });
    this.context = new AudioContext();
    await this.context.audioWorklet.addModule(`${ASSET_BASE}capture.js${ASSET_VERSION}`);
    const source = this.context.createMediaStreamSource(this.media);
    this.node = new AudioWorkletNode(this.context, "homehub-wake-capture");
    this.node.port.onmessage = event => {
      const chunk = event.data as Float32Array;
      this.recent.push(chunk);
      // 20 ms pieces: keep about PRE_ROLL_MS of them.
      if (this.recent.length > PRE_ROLL_MS / 20) this.recent.shift();
      this.onChunk?.(chunk);
    };
    source.connect(this.node);
    // Let the room fill the pre-roll before the first take.
    await new Promise(resolve => window.setTimeout(resolve, PRE_ROLL_MS));
  }

  /** One take: from now until the voice has stopped (or 3 s), at 16 kHz. Null if nobody spoke. */
  async record(signal?: AbortSignal): Promise<Float32Array | null> {
    if (!this.context) throw new Error("not open");
    if (this.context.state === "suspended") await this.context.resume();
    const rate = this.context.sampleRate;
    const chunks: Float32Array[] = [...this.recent];
    let heardAt = 0;
    let lastLoudAt = 0;
    const started = performance.now();
    await new Promise<void>(resolve => {
      const finish = () => { this.onChunk = null; signal?.removeEventListener("abort", finish); resolve(); };
      signal?.addEventListener("abort", finish);
      this.onChunk = chunk => {
        chunks.push(chunk);
        const now = performance.now();
        let sum = 0;
        for (let i = 0; i < chunk.length; i++) sum += chunk[i] * chunk[i];
        if (Math.sqrt(sum / chunk.length) > SPEECH_LEVEL) { lastLoudAt = now; if (!heardAt) heardAt = now; }
        if (now - started > TAKE_MAX_MS || (heardAt && now - lastLoudAt > QUIET_END_MS)) finish();
      };
    });
    if (!heardAt || signal?.aborted) return null;
    const length = chunks.reduce((sum, chunk) => sum + chunk.length, 0);
    const joined = new Float32Array(length);
    let at = 0;
    for (const chunk of chunks) { joined.set(chunk, at); at += chunk.length; }
    return toRate(joined, rate, 16_000);
  }

  close(): void {
    this.onChunk = null;
    this.recent = [];
    this.media?.getTracks().forEach(track => track.stop());
    this.media = null;
    void this.context?.close().catch(() => undefined);
    this.context = null;
    this.node = null;
  }
}

/**
 * Resampled by the browser itself (filtered properly). No padding: the take
 * already starts with the room (the pre-roll) and ends 0.6 s after the voice,
 * and added digital silence once made takes that matched nothing.
 */
async function toRate(samples: Float32Array, from: number, to: number): Promise<Float32Array> {
  const padded = new Float32Array(samples);
  if (from === to) return padded;
  const frames = Math.ceil((padded.length * to) / from);
  const offline = new OfflineAudioContext(1, frames, to);
  const buffer = offline.createBuffer(1, padded.length, from);
  buffer.copyToChannel(padded, 0);
  const source = offline.createBufferSource();
  source.buffer = buffer;
  source.connect(offline.destination);
  source.start();
  const rendered = await offline.startRendering();
  return rendered.getChannelData(0).slice();
}
