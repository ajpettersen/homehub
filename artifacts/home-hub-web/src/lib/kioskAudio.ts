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
  // Short and soft: "I heard my name, go ahead".
  wake: [659.25, 987.77],
  // Falling pair: "OK, done" after a "thanks".
  bye: [987.77, 659.25],
};

// When the screen itself is making sound (a chime, an alarm, speech), so the
// wake-word listener can ignore its own voice. Time in ms since the epoch.
let soundUntil = 0;
function soundFor(ms: number) {
  soundUntil = Math.max(soundUntil, Date.now() + ms);
}

/** True while (or just after) the screen chimes, rings or talks. */
export function kioskMakingSound(): boolean {
  const speaking = current !== null || ("speechSynthesis" in window && window.speechSynthesis.speaking);
  return speaking || alarmTimer !== null || Date.now() < soundUntil;
}

/**
 * Like kioskMakingSound, but leaves out the screen's own speech: saying the
 * wake name over it stops it ("Hey Homie, stop"), the way a smart speaker
 * can be interrupted. Echo cancellation keeps the speech out of the mic.
 */
export function kioskRingingOrChiming(): boolean {
  return alarmTimer !== null || (current === null && !("speechSynthesis" in window && window.speechSynthesis.speaking) && Date.now() < soundUntil);
}

/** What the screen is saying right now, if anything (so a line with the wake name in it can't wake it). */
export function kioskSpeakingText(): string | null {
  return current?.text ?? null;
}

export function playChime(kind: keyof typeof NOTES): Promise<void> {
  const ctx = audioContext();
  if (!ctx || ctx.state !== "running") return Promise.resolve();
  const start = ctx.currentTime + 0.02;
  const step = kind === "reminder" ? 0.28 : kind === "wake" ? 0.12 : 0.18;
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
  soundFor(lengthMs + 300);
  return new Promise(resolve => window.setTimeout(resolve, lengthMs));
}

// The timer alarm: loud, repeating beeps (like an alarm clock) until
// stopAlarm(), and never longer than `maxMs`. While sound is still locked it
// keeps trying, so the first tap on the screen lets it be heard.

const ALARM_EVERY_MS = 1_400;
const ALARM_BEEPS = [2093, 1760, 2093, 1760];
let alarmTimer: number | null = null;
let alarmStopAt = 0;
let alarmOut: AudioNode | null = null;
const alarmNodes = new Set<OscillatorNode>();

function alarmOutput(ctx: AudioContext): AudioNode {
  if (alarmOut) return alarmOut;
  // A compressor lets the beeps run hot without clipping into a crackle.
  const compressor = ctx.createDynamicsCompressor();
  compressor.threshold.value = -6;
  compressor.ratio.value = 4;
  compressor.connect(ctx.destination);
  alarmOut = compressor;
  return compressor;
}

function alarmBurst(ctx: AudioContext): void {
  const out = alarmOutput(ctx);
  const start = ctx.currentTime + 0.02;
  ALARM_BEEPS.forEach((frequency, index) => {
    const oscillator = ctx.createOscillator();
    const gain = ctx.createGain();
    oscillator.type = "square";
    oscillator.frequency.value = frequency;
    const at = start + index * 0.2;
    gain.gain.setValueAtTime(0.0001, at);
    gain.gain.exponentialRampToValueAtTime(0.9, at + 0.01);
    gain.gain.setValueAtTime(0.9, at + 0.12);
    gain.gain.exponentialRampToValueAtTime(0.0001, at + 0.14);
    oscillator.connect(gain).connect(out);
    alarmNodes.add(oscillator);
    oscillator.onended = () => alarmNodes.delete(oscillator);
    oscillator.start(at);
    oscillator.stop(at + 0.15);
  });
}

export function startAlarm(maxMs = 5 * 60_000): void {
  alarmStopAt = Date.now() + maxMs;
  if (alarmTimer !== null) return;
  const ring = () => {
    if (Date.now() > alarmStopAt) { stopAlarm(); return; }
    const ctx = audioContext();
    if (ctx && ctx.state === "running") alarmBurst(ctx);
  };
  ring();
  alarmTimer = window.setInterval(ring, ALARM_EVERY_MS);
}

export function stopAlarm(): void {
  if (alarmTimer !== null) window.clearInterval(alarmTimer);
  alarmTimer = null;
  for (const node of alarmNodes) {
    try { node.stop(); } catch { /* already stopped */ }
  }
  alarmNodes.clear();
}

// Speech goes through the server first, in the voice picked in Settings →
// Voice (/api/kiosk/voice/speak). If that fails for any reason (offline, the
// day's cap, the service down) the tablet's own voice says it instead. Lines
// are queued, so a reminder and a voice reply never talk over each other.

// Longer than the server's own limits (moderation, then up to 10 s of speech), so it never pays for audio nobody waits for.
const SERVER_SPEECH_TIMEOUT_MS = 15_000;
let speechQueue: Promise<void> = Promise.resolve();

/** One queued line. `owner` lets the voice sheet drop its own reply without touching a reminder. */
type Line = { text: string; parts: string[]; owner: string | null; cancelled: boolean; deviceOnly?: boolean };
const pending = new Set<Line>();
let current: Line | null = null;
let currentSource: AudioBufferSourceNode | null = null;
const currentFetches = new Set<AbortController>();

/**
 * A line split so speaking can start sooner: the first sentence, then the
 * rest. Must match speechParts in the server's lib/voiceSpeech.ts (the server
 * starts making exactly these parts as soon as it writes a reply).
 */
/** The server's clipForSpeech (lib/voiceSpeech.ts): what one request may speak, cut at a word. */
const SPEECH_MAX_CHARS = 450;
function clipForSpeech(text: string): string {
  const flat = text.replace(/[\u0000-\u001f\u007f<>]/g, " ").replace(/\s+/g, " ").trim();
  if (flat.length <= SPEECH_MAX_CHARS) return flat;
  const cut = flat.slice(0, SPEECH_MAX_CHARS);
  const space = cut.lastIndexOf(" ");
  return `${space > SPEECH_MAX_CHARS * 0.7 ? cut.slice(0, space) : cut}…`;
}

export function speechParts(text: string): string[] {
  const line = clipForSpeech(text);
  const end = /[.!?](?=\s)/g;
  let match: RegExpExecArray | null;
  while ((match = end.exec(line))) {
    const at = match.index + 1;
    if (at < 15) continue;
    if (at > 200) break;
    // A long first sentence: start with its first clause instead, so there's less to make before the first word.
    const comma = at > 80 ? line.slice(20, 80).indexOf(", ") : -1;
    const cut = comma >= 0 ? 20 + comma + 1 : at;
    const first = line.slice(0, cut).trim();
    const rest = line.slice(cut).trim();
    return rest.length >= 15 ? [first, rest] : [line];
  }
  return [line];
}

function speakWithDevice(line: Line, text = line.text): Promise<void> {
  if (!("speechSynthesis" in window) || line.cancelled) return Promise.resolve();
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
  currentFetches.add(controller);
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
    currentFetches.delete(controller);
  }
}

async function speakNow(line: Line): Promise<void> {
  pending.delete(line);
  if (line.cancelled) return;
  current = line;
  try {
    if (line.deviceOnly) return await speakWithDevice(line);
    const ctx = audioContext();
    // Sound still locked until a tap: only the (already primed) device voice can get through.
    if (!ctx || ctx.state !== "running") return await speakWithDevice(line);
    // Ask for every part at once; play each as soon as it and the ones before it are ready.
    const audios = line.parts.map(part => serverAudio(part, ctx));
    for (let i = 0; i < line.parts.length; i++) {
      const audio = await audios[i];
      if (line.cancelled) return;
      if (!audio) {
        // That part failed: the tablet's own voice says it.
        await speakWithDevice(line, line.parts[i]);
        continue;
      }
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
  } finally {
    if (current === line) current = null;
    // The room still echoes for a moment after the last word.
    soundFor(700);
  }
}

/**
 * Says it after anything already being said. Resolves when it has been said
 * (or skipped). `owner` names who asked, so stopSpeaking(owner) can drop it.
 */
export function speak(text: string, owner: string | null = null): Promise<void> {
  const trimmed = text.trim();
  if (!trimmed) return Promise.resolve();
  const line: Line = { text: trimmed, parts: speechParts(trimmed), owner, cancelled: false };
  pending.add(line);
  const next = speechQueue.then(() => speakNow(line)).catch(() => undefined);
  speechQueue = next;
  return next;
}

/**
 * Says it in the tablet's own voice only (free, nothing sent to the server),
 * in the same queue as everything else, so the microphone knows the screen is
 * talking. Used for reading recipe steps aloud.
 */
export function speakOnDevice(text: string, owner: string | null = null): Promise<void> {
  const trimmed = text.trim();
  if (!trimmed) return Promise.resolve();
  const line: Line = { text: trimmed, parts: [trimmed], owner, cancelled: false, deviceOnly: true };
  pending.add(line);
  const next = speechQueue.then(() => speakNow(line)).catch(() => undefined);
  speechQueue = next;
  return next;
}

/**
 * Stops speech. With an owner, only that owner's lines (said now or waiting);
 * without one, everything, e.g. when someone taps Talk.
 */
export function stopSpeaking(owner?: string): void {
  const matches = (line: Line) => owner === undefined || line.owner === owner;
  for (const line of pending) if (matches(line)) line.cancelled = true;
  if (!current || !matches(current)) return;
  current.cancelled = true;
  for (const controller of currentFetches) controller.abort();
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
