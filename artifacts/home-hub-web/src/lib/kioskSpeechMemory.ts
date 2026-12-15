// The wall screen keeps the sound of short lines it has already said in the
// household's voice ("Paused.", "Timer set for 10 minutes."), so saying one
// again starts at once instead of asking the server and waiting for the
// first sound. Memory only (gone on reload), small, and tied to the voice the
// server named: when a line comes back in another voice (a parent changed it
// in Settings), everything kept is forgotten.

/** Only short parts: the repeated confirmations, not long answers. */
export const MEMORY_MAX_CHARS = 60;
const MEMORY_MAX_LINES = 40;
/** About 80 s of 24 kHz sound in all (as 32-bit samples, ~7.7 MB). */
const MEMORY_MAX_SAMPLES = 24_000 * 80;
/** Kept an hour at most, so a voice change the screen hasn't heard yet can't linger. */
const MEMORY_MS = 60 * 60 * 1000;

interface Kept { pieces: Float32Array<ArrayBuffer>[]; samples: number; at: number }

const kept = new Map<string, Kept>();
let keptVoice: string | null = null;
let keptSamples = 0;

function forget(key: string) {
  const old = kept.get(key);
  if (!old) return;
  kept.delete(key);
  keptSamples -= old.samples;
}

/** The sound kept for this part, or null. */
export function rememberedSpeech(part: string, now = Date.now()): Float32Array<ArrayBuffer>[] | null {
  const hit = kept.get(part);
  if (!hit) return null;
  if (now - hit.at > MEMORY_MS) {
    forget(part);
    return null;
  }
  // Most recently used goes to the back.
  kept.delete(part);
  kept.set(part, hit);
  return hit.pieces;
}

/** Keeps a part that was said in full, in `voice` (the server's X-Speech-Voice). */
export function rememberSpeech(part: string, voice: string | null, pieces: Float32Array<ArrayBuffer>[], now = Date.now()): void {
  if (!voice) return;
  if (keptVoice !== voice) {
    kept.clear();
    keptSamples = 0;
    keptVoice = voice;
  }
  if (part.length > MEMORY_MAX_CHARS || pieces.length === 0) return;
  const samples = pieces.reduce((sum, piece) => sum + piece.length, 0);
  if (samples === 0 || samples > MEMORY_MAX_SAMPLES / 4) return;
  forget(part);
  kept.set(part, { pieces, samples, at: now });
  keptSamples += samples;
  for (const key of kept.keys()) {
    if (kept.size <= MEMORY_MAX_LINES && keptSamples <= MEMORY_MAX_SAMPLES) break;
    forget(key);
  }
}

/** The server spoke in `voice`: anything kept in another voice is dropped. */
export function noteSpeechVoice(voice: string | null): void {
  if (!voice || voice === keptVoice) return;
  kept.clear();
  keptSamples = 0;
  keptVoice = voice;
}

/** For tests. */
export function speechMemorySize(): { lines: number; samples: number } {
  return { lines: kept.size, samples: keptSamples };
}

export function resetSpeechMemory(): void {
  kept.clear();
  keptSamples = 0;
  keptVoice = null;
}
