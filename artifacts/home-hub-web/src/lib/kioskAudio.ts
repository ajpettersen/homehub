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

export function speak(text: string): void {
  if (!("speechSynthesis" in window)) return;
  const utterance = new SpeechSynthesisUtterance(text);
  utterance.rate = 0.95;
  utterance.lang = navigator.language || "en-US";
  window.speechSynthesis.speak(utterance);
}

/** Chime, then say it. */
export async function announce(text: string, kind: keyof typeof NOTES = "reminder"): Promise<void> {
  await playChime(kind);
  speak(text);
}
