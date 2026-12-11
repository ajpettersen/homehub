// Sounds and speech for the wall screen. Browsers keep audio off until the
// page has been touched once (Fully Kiosk Browser can skip that with its
// autoplay setting), so `unlockKioskAudio` runs on every tap.

let context: AudioContext | null = null;

function audioContext(): AudioContext | null {
  if (context) return context;
  const Ctor = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctor) return null;
  context = new Ctor();
  return context;
}

/** True when the browser is still holding sound back until someone taps. */
export function kioskAudioLocked(): boolean {
  const ctx = audioContext();
  return !ctx || ctx.state !== "running";
}

let speechPrimed = false;
export function unlockKioskAudio(): void {
  const ctx = audioContext();
  if (ctx && ctx.state !== "running") void ctx.resume().catch(() => undefined);
  // Speaking once inside a tap lets later, untouched announcements through.
  if (!speechPrimed && "speechSynthesis" in window) {
    speechPrimed = true;
    const silent = new SpeechSynthesisUtterance(" ");
    silent.volume = 0;
    window.speechSynthesis.speak(silent);
  }
}

const NOTES = {
  // A gentle rising three-note chime for reminders, a brighter pair for timers.
  reminder: [523.25, 659.25, 783.99],
  timer: [880, 1174.66],
};

export function playChime(kind: keyof typeof NOTES): Promise<void> {
  const ctx = audioContext();
  if (!ctx || ctx.state !== "running") return Promise.resolve();
  const start = ctx.currentTime + 0.02;
  const step = kind === "reminder" ? 0.28 : 0.18;
  NOTES[kind].forEach((frequency, index) => {
    const oscillator = ctx.createOscillator();
    const gain = ctx.createGain();
    oscillator.type = "sine";
    oscillator.frequency.value = frequency;
    const at = start + index * step;
    gain.gain.setValueAtTime(0.0001, at);
    gain.gain.exponentialRampToValueAtTime(0.35, at + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, at + 0.9);
    oscillator.connect(gain).connect(ctx.destination);
    oscillator.start(at);
    oscillator.stop(at + 1);
  });
  const lengthMs = (NOTES[kind].length * step + 0.9) * 1000;
  return new Promise(resolve => window.setTimeout(resolve, lengthMs));
}

// Speech goes through the server first, in the voice picked in Settings →
// Voice (/api/kiosk/voice/speak). If that fails for any reason (offline, the
// day's cap, the service down) the tablet's own voice says it instead. Lines
// are queued, so a reminder and a voice reply never talk over each other.

// Longer than the server's own limits (moderation, then up to 12 s of speech), so it never pays for audio nobody waits for.
const SERVER_SPEECH_TIMEOUT_MS = 18_000;
let speechQueue: Promise<void> = Promise.resolve();
let speechRun = 0;
let currentSource: AudioBufferSourceNode | null = null;
let currentFetch: AbortController | null = null;

function speakWithDevice(text: string, run: number): Promise<void> {
  if (!("speechSynthesis" in window) || run !== speechRun) return Promise.resolve();
  return new Promise(resolve => {
    const utterance = new SpeechSynthesisUtterance(text);
    utterance.rate = 0.95;
    utterance.lang = navigator.language || "en-US";
    // Some browsers never fire onend; don't hold the queue forever.
    const fallback = window.setTimeout(resolve, 2_000 + text.length * 90);
    utterance.onend = utterance.onerror = () => {
      window.clearTimeout(fallback);
      resolve();
    };
    window.speechSynthesis.speak(utterance);
  });
}

async function serverAudio(text: string, ctx: AudioContext): Promise<AudioBuffer | null> {
  const controller = new AbortController();
  currentFetch = controller;
  const timer = window.setTimeout(() => controller.abort(), SERVER_SPEECH_TIMEOUT_MS);
  try {
    const response = await fetch("/api/kiosk/voice/speak", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text }),
      cache: "no-store",
      signal: controller.signal,
    });
    if (!response.ok) return null;
    return await ctx.decodeAudioData(await response.arrayBuffer());
  } catch {
    return null;
  } finally {
    window.clearTimeout(timer);
    if (currentFetch === controller) currentFetch = null;
  }
}

async function speakNow(text: string, run: number): Promise<void> {
  if (run !== speechRun) return;
  const ctx = audioContext();
  // Sound still locked until a tap: only the (already primed) device voice can get through.
  const audio = ctx && ctx.state === "running" ? await serverAudio(text, ctx) : null;
  if (run !== speechRun) return;
  if (!audio || !ctx) return speakWithDevice(text, run);
  await new Promise<void>(resolve => {
    const source = ctx.createBufferSource();
    source.buffer = audio;
    source.connect(ctx.destination);
    source.onended = () => {
      if (currentSource === source) currentSource = null;
      resolve();
    };
    currentSource = source;
    source.start();
  });
}

/** Says it after anything already being said. Resolves when it has been said (or skipped). */
export function speak(text: string): Promise<void> {
  const line = text.trim();
  if (!line) return Promise.resolve();
  const run = speechRun;
  const next = speechQueue.then(() => speakNow(line, run)).catch(() => undefined);
  speechQueue = next;
  return next;
}

/** Stops what's being said and drops anything waiting (e.g. when someone taps Talk). */
export function stopSpeaking(): void {
  speechRun += 1;
  currentFetch?.abort();
  try {
    currentSource?.stop();
  } catch {
    // Already stopped.
  }
  currentSource = null;
  if ("speechSynthesis" in window) window.speechSynthesis.cancel();
}

/** Chime, then say it. */
export async function announce(text: string, kind: keyof typeof NOTES = "reminder"): Promise<void> {
  await playChime(kind);
  await speak(text);
}
