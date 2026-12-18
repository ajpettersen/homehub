// Talk's clips as Ogg Opus instead of 16-bit WAV: about a tenth of the bytes.
// On the wall tablet (2026-12-13) a 6 s WAV was ~200 KB, and its upload,
// sharing a slow Wi-Fi uplink with an early try the screen had just given up
// on, took seconds before transcription could start. Encoding runs as the
// sound arrives (WebCodecs AudioEncoder, in the tablet's Chrome WebView), so a
// clip is ready the moment the person stops. The server already accepts Ogg
// (it reads the format from the first bytes) and caps compressed clips at
// 256 KB; at 24 kbps that is far more than the 12 s a clip can last.
//
// Anything missing or failing (no AudioEncoder, no Opus, an encoder error)
// returns null, and the caller sends WAV as before.

/** Opus at this rate is plenty for speech recognition (OpenAI's own apps use less). */
const BITRATE = 24_000;
/** Opus always counts time at 48 kHz in Ogg. */
const OGG_RATE = 48_000;
/** libopus's look-ahead at 48 kHz; WebCodecs encoders use libopus. */
const DEFAULT_PRE_SKIP = 312;

type EncoderCtor = new (init: { output: (chunk: { byteLength: number; duration: number | null; timestamp: number; copyTo(dest: Uint8Array): void }, meta?: { decoderConfig?: { description?: BufferSource } }) => void; error: (err: unknown) => void }) => {
  configure(config: Record<string, unknown>): void;
  encode(data: unknown): void;
  flush(): Promise<void>;
  close(): void;
  state: string;
};
type AudioDataCtor = new (init: { format: "f32"; sampleRate: number; numberOfFrames: number; numberOfChannels: number; timestamp: number; data: Float32Array }) => { close(): void };

function encoderApis(): { Encoder: EncoderCtor; Data: AudioDataCtor } | null {
  const g = globalThis as unknown as { AudioEncoder?: EncoderCtor & { isConfigSupported?: unknown }; AudioData?: AudioDataCtor };
  return g.AudioEncoder && g.AudioData ? { Encoder: g.AudioEncoder, Data: g.AudioData } : null;
}

const supported = new Map<number, Promise<boolean>>();
/** Can this browser encode Opus from sound at this rate? Asked once per rate. */
export function opusSupported(rate: number): Promise<boolean> {
  const apis = encoderApis();
  if (!apis) return Promise.resolve(false);
  let answer = supported.get(rate);
  if (!answer) {
    const check = (apis.Encoder as unknown as { isConfigSupported(c: unknown): Promise<{ supported?: boolean }> }).isConfigSupported;
    answer = check.call(apis.Encoder, { codec: "opus", sampleRate: rate, numberOfChannels: 1, bitrate: BITRATE })
      .then(result => result.supported === true, () => false);
    supported.set(rate, answer);
  }
  return answer;
}

export interface OpusClip {
  /** One chunk of sound (mono, at the rate given at the start). */
  add(samples: Float32Array): void;
  /** The clip so far as Ogg, while it keeps going; null if it can't be made. */
  peek(): Blob | null;
  /** Finishes the clip; null if it failed (send WAV instead). */
  finish(): Promise<Blob | null>;
  /** Stops without a clip. */
  cancel(): void;
}

/**
 * Starts encoding at `rate` (only after `opusSupported(rate)` said yes).
 * Returns null if the encoder can't be made here. `onPacket` gets each Opus
 * packet as it's made, with how far into the clip it starts (ms), for live
 * transcription (lib/kioskLiveTranscribe.ts).
 */
export function startOpusClip(rate: number, onPacket?: (data: Uint8Array, atMs: number) => void): OpusClip | null {
  const apis = encoderApis();
  if (!apis) return null;
  const packets: Array<{ data: Uint8Array; samples48: number }> = [];
  let head: Uint8Array | null = null;
  let failed = false;
  let frames = 0;
  let encoder: InstanceType<EncoderCtor>;
  try {
    encoder = new apis.Encoder({
      output: (chunk, meta) => {
        const data = new Uint8Array(chunk.byteLength);
        chunk.copyTo(data);
        // Duration is in microseconds; Ogg counts 48 kHz samples. 20 ms frames by default.
        packets.push({ data, samples48: chunk.duration ? Math.round((chunk.duration * OGG_RATE) / 1_000_000) : 960 });
        if (onPacket) {
          try { onPacket(data, chunk.timestamp / 1000); } catch { /* the clip carries on regardless */ }
        }
        const description = meta?.decoderConfig?.description;
        if (!head && description) head = new Uint8Array(description instanceof ArrayBuffer ? description : (description as ArrayBufferView).buffer.slice(0));
      },
      error: () => { failed = true; },
    });
    encoder.configure({ codec: "opus", sampleRate: rate, numberOfChannels: 1, bitrate: BITRATE });
  } catch {
    return null;
  }
  const build = (): Blob | null => {
    if (failed || packets.length === 0) return null;
    const opusHead = head && head.length >= 19 && String.fromCharCode(...head.subarray(0, 8)) === "OpusHead" ? head : makeOpusHead(rate);
    return oggOpus(opusHead, packets);
  };
  return {
    add(samples) {
      if (failed || encoder.state !== "configured") return;
      try {
        const data = new apis.Data({ format: "f32", sampleRate: rate, numberOfFrames: samples.length, numberOfChannels: 1, timestamp: Math.round((frames / rate) * 1_000_000), data: samples });
        frames += samples.length;
        encoder.encode(data);
        data.close();
      } catch {
        failed = true;
      }
    },
    peek: build,
    async finish() {
      try {
        if (!failed && encoder.state === "configured") await encoder.flush();
      } catch {
        failed = true;
      }
      const clip = build();
      try { encoder.close(); } catch { /* already closed */ }
      return clip;
    },
    cancel() {
      failed = true;
      try { encoder.close(); } catch { /* already closed */ }
    },
  };
}

/** The 19-byte Opus identification header (RFC 7845), for when the encoder doesn't give one. */
export function makeOpusHead(inputRate: number, preSkip = DEFAULT_PRE_SKIP): Uint8Array {
  const out = new Uint8Array(19);
  const view = new DataView(out.buffer);
  out.set([0x4f, 0x70, 0x75, 0x73, 0x48, 0x65, 0x61, 0x64]); // "OpusHead"
  out[8] = 1; // version
  out[9] = 1; // mono
  view.setUint16(10, preSkip, true);
  view.setUint32(12, inputRate, true);
  view.setInt16(16, 0, true); // output gain
  out[18] = 0; // mapping family 0: mono/stereo
  return out;
}

function opusTags(): Uint8Array {
  const vendor = new TextEncoder().encode("HomeHub");
  const out = new Uint8Array(8 + 4 + vendor.length + 4);
  out.set([0x4f, 0x70, 0x75, 0x73, 0x54, 0x61, 0x67, 0x73]); // "OpusTags"
  const view = new DataView(out.buffer);
  view.setUint32(8, vendor.length, true);
  out.set(vendor, 12);
  view.setUint32(12 + vendor.length, 0, true); // no comments
  return out;
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let r = i << 24;
    for (let j = 0; j < 8; j++) r = r & 0x80000000 ? (r << 1) ^ 0x04c11db7 : r << 1;
    table[i] = r >>> 0;
  }
  return table;
})();

function oggCrc(bytes: Uint8Array): number {
  let crc = 0;
  for (const byte of bytes) crc = ((crc << 8) ^ CRC_TABLE[((crc >>> 24) ^ byte) & 0xff]) >>> 0;
  return crc >>> 0;
}

/** One Ogg page holding whole packets (each under 255 × 255 bytes, which Opus packets are). */
function oggPage(packets: Uint8Array[], granule: bigint, serial: number, sequence: number, flags: number): Uint8Array {
  const lacing: number[] = [];
  for (const packet of packets) {
    let left = packet.length;
    while (left >= 255) { lacing.push(255); left -= 255; }
    lacing.push(left);
  }
  const bodyLength = packets.reduce((sum, packet) => sum + packet.length, 0);
  const page = new Uint8Array(27 + lacing.length + bodyLength);
  const view = new DataView(page.buffer);
  page.set([0x4f, 0x67, 0x67, 0x53]); // "OggS"
  page[4] = 0; // version
  page[5] = flags;
  view.setBigInt64(6, granule, true);
  view.setUint32(14, serial, true);
  view.setUint32(18, sequence, true);
  view.setUint32(22, 0, true); // CRC, filled below
  page[26] = lacing.length;
  page.set(lacing, 27);
  let at = 27 + lacing.length;
  for (const packet of packets) { page.set(packet, at); at += packet.length; }
  view.setUint32(22, oggCrc(page), true);
  return page;
}

/** Wraps Opus packets as an Ogg Opus file (RFC 7845). */
export function oggOpus(opusHead: Uint8Array, packets: Array<{ data: Uint8Array; samples48: number }>): Blob {
  const serial = 0x484f4d45; // "HOME"
  const pages: Uint8Array[] = [oggPage([opusHead], 0n, serial, 0, 0x02), oggPage([opusTags()], 0n, serial, 1, 0)];
  // About a second of audio per page; a page holds at most 255 lacing values.
  // A page's granule position is the 48 kHz samples decoded by its end, pre-skip included.
  let granule = 0n;
  let batch: Uint8Array[] = [];
  let lacingCount = 0;
  const flush = (last: boolean) => {
    if (!batch.length) return;
    pages.push(oggPage(batch, granule, serial, pages.length, last ? 0x04 : 0));
    batch = [];
    lacingCount = 0;
  };
  packets.forEach((packet, index) => {
    const lacing = Math.floor(packet.data.length / 255) + 1;
    if (lacingCount + lacing > 255 || batch.length >= 50) flush(false);
    batch.push(packet.data);
    lacingCount += lacing;
    granule += BigInt(packet.samples48);
    if (index === packets.length - 1) flush(true);
  });
  return new Blob(pages as BlobPart[], { type: "audio/ogg" });
}
