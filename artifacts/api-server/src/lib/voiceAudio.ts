// Checks on a wall screen voice clip before it is sent to the paid
// speech-to-text call, which bills by audio length. Kept free of the OpenAI
// client and the database so it can be unit tested on its own.
//
// Compressed formats (webm/ogg opus, mp4 AAC, mp3) can't be measured without
// decoding them, so a size cap is what bounds their length. 10 seconds from
// the browser's MediaRecorder is about 40–160 KB (opus/AAC at 32–128 kbps), so
// 256 KB leaves room without allowing long clips at normal bitrates. WAV says
// its own length, so it gets a strict header check and a duration limit.

export type VoiceClipFormat = "webm" | "ogg" | "mp4" | "wav" | "mp3";

/** How much the route reads at most. Big enough for 12 s of 16 kHz mono WAV. */
export const AUDIO_UPLOAD_MAX_BYTES = 512 * 1024;
/** Cap for formats whose length can't be checked. */
export const COMPRESSED_MAX_BYTES = 256 * 1024;
export const AUDIO_MIN_BYTES = 1000;
export const WAV_MAX_SECONDS = 12;
const WAV_HEADER_BYTES = 44;

export const AUDIO_MIME: Record<VoiceClipFormat, string> = {
  webm: "audio/webm",
  ogg: "audio/ogg",
  mp4: "audio/mp4",
  wav: "audio/wav",
  mp3: "audio/mpeg",
};

/** Reads the format from the clip's first bytes; the Content-Type header is ignored. */
export function sniffAudioFormat(buffer: Buffer): VoiceClipFormat | null {
  if (buffer.length < 12) return null;
  const ascii = (start: number, end: number) => buffer.toString("latin1", start, end);
  if (ascii(0, 4) === "RIFF" && ascii(8, 12) === "WAVE") return "wav";
  if (buffer[0] === 0x1a && buffer[1] === 0x45 && buffer[2] === 0xdf && buffer[3] === 0xa3) return "webm";
  if (ascii(0, 4) === "OggS") return "ogg";
  if (ascii(4, 8) === "ftyp") return "mp4";
  if (ascii(0, 3) === "ID3" || (buffer[0] === 0xff && (buffer[1] & 0xe0) === 0xe0)) return "mp3";
  return null;
}

export interface WavInfo {
  sampleRate: number;
  channels: number;
  bitsPerSample: number;
  byteRate: number;
  seconds: number;
}

/**
 * The header's numbers come from whoever sent the clip, so they must agree
 * with each other and be ordinary values; otherwise a made-up byte rate
 * could make a long clip look short.
 */
export function readWavHeader(buffer: Buffer): WavInfo | null {
  if (buffer.length < WAV_HEADER_BYTES || sniffAudioFormat(buffer) !== "wav") return null;
  // Chunks can come in any order (macOS puts a JUNK chunk first), so walk them.
  let fmt = -1;
  let hasData = false;
  let offset = 12;
  for (let chunks = 0; chunks < 16 && offset + 8 <= buffer.length; chunks++) {
    const id = buffer.toString("latin1", offset, offset + 4);
    const size = buffer.readUInt32LE(offset + 4);
    if (id === "fmt " && size >= 16 && offset + 8 + 16 <= buffer.length) fmt = offset + 8;
    if (id === "data") { hasData = true; break; }
    offset += 8 + size + (size % 2);
  }
  if (fmt < 0 || !hasData) return null;
  const audioFormat = buffer.readUInt16LE(fmt);
  const channels = buffer.readUInt16LE(fmt + 2);
  const sampleRate = buffer.readUInt32LE(fmt + 4);
  const byteRate = buffer.readUInt32LE(fmt + 8);
  const blockAlign = buffer.readUInt16LE(fmt + 12);
  const bitsPerSample = buffer.readUInt16LE(fmt + 14);
  // Only plain PCM (1) and float (3), whose length the header really gives.
  // Extensible (0xFFFE) can wrap compressed audio, so it's refused.
  if (audioFormat !== 1 && audioFormat !== 3) return null;
  if (channels < 1 || channels > 2) return null;
  if (sampleRate < 8000 || sampleRate > 48000) return null;
  if (![8, 16, 24, 32].includes(bitsPerSample)) return null;
  if (blockAlign !== channels * bitsPerSample / 8) return null;
  if (byteRate !== sampleRate * blockAlign) return null;
  // Counting every byte after a basic header as audio can only overstate the length.
  const seconds = (buffer.length - WAV_HEADER_BYTES) / byteRate;
  return { sampleRate, channels, bitsPerSample, byteRate, seconds };
}

export type ClipCheck =
  | { ok: true; format: VoiceClipFormat }
  | { ok: false; status: 400 | 413 | 415; error: string };

const TOO_LONG = "That recording is too long. Keep it under 10 seconds.";

export function checkVoiceClip(buffer: Buffer): ClipCheck {
  if (buffer.length < AUDIO_MIN_BYTES) return { ok: false, status: 400, error: "I didn't hear anything. Try again." };
  if (buffer.length > AUDIO_UPLOAD_MAX_BYTES) return { ok: false, status: 413, error: TOO_LONG };
  const format = sniffAudioFormat(buffer);
  if (!format) return { ok: false, status: 415, error: "That recording format isn't supported." };
  if (format === "wav") {
    const wav = readWavHeader(buffer);
    if (!wav) return { ok: false, status: 415, error: "That recording format isn't supported." };
    if (wav.seconds > WAV_MAX_SECONDS) return { ok: false, status: 413, error: TOO_LONG };
    return { ok: true, format };
  }
  if (buffer.length > COMPRESSED_MAX_BYTES) return { ok: false, status: 413, error: TOO_LONG };
  return { ok: true, format };
}
