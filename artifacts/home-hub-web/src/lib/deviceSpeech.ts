// Homie's voice on the tablet itself. Android's WebView (the wall screen app,
// Fully Kiosk) has no speechSynthesis, so in the wall screen app (12 and
// later) the page asks the app to speak with Android's own text-to-speech,
// over its private channel (lib/wallAppBridge.ts; messages in
// lib/wallAppSpeech.ts). lib/kioskAudio.ts decides what may be said and when;
// this only says it and reports back. Elsewhere (a desktop browser) the
// browser's own speechSynthesis is used, as before.
//
// Settings → Voice → "Tablet's own voice" makes it Homie's voice for every
// line, not only the backup; the screen asks which was chosen
// (/api/kiosk/voice/speech, or on the gym screen its own choice at
// /api/kiosk/gym/voice/speech: lib/kioskSpeechRoutes.ts) while the app has a
// voice to speak with.

import { appChannel, onAppMessage } from "@/lib/wallAppBridge";
import { getResolvedTimeZone } from "@/lib/dateOnly";
import { noteSpeechChoice, resetSpeechStyle } from "@/lib/kioskSpeechStyle";
import { onSpeechRoutesChange, speechRoutes } from "@/lib/kioskSpeechRoutes";
import { isWallScreenApp } from "@/lib/wallScreen";
import { APP_SPEECH_HELLO, APP_SPEECH_STOP, parseAppSpeech, speakMessage } from "@/lib/wallAppSpeech";

/** How a line went: said to the end, stopped (stopSpeaking, a new page), or it couldn't be said. */
export type DeviceSpeechOutcome = "done" | "stopped" | "failed";

// What the app said about itself, from its last "ready".
let appVoice: boolean | null = null;
let helloPort: MessagePort | null = null;
let nextId = 0;
/** The line the app is saying (or about to): one at a time, from kioskAudio's queue. */
let saying: { id: string; started: boolean; finish: (outcome: DeviceSpeechOutcome) => void; onStart?: () => void } | null = null;

// If the app never says "start", it didn't take the line; if "done" never comes, don't hold the queue forever.
const START_WAIT_MS = 3_000;
const doneWaitMs = (text: string) => 4_000 + text.length * 110;

const inApp = typeof window !== "undefined" && isWallScreenApp();

if (inApp) {
  onAppMessage(data => {
    const event = parseAppSpeech(data);
    if (!event) return;
    if (event.kind === "ready") {
      appVoice = event.voice;
      if (event.voice) watchChoice();
      return;
    }
    if (!saying || event.id !== saying.id) return;
    if (event.kind === "start") {
      if (!saying.started) {
        saying.started = true;
        saying.onStart?.();
      }
    } else if (event.kind === "done") {
      saying.finish("done");
    } else {
      saying.finish(event.code === "stopped" ? "stopped" : "failed");
    }
  });
  // A new channel (a reload of the app's page, or the app offering it again): ask what it can do.
  // The app also says so on its own when it offers one; this covers a "ready" that came before we listened.
  const hello = () => {
    const port = appChannel();
    if (!port || port === helloPort) return;
    helloPort = port;
    try {
      port.postMessage(APP_SPEECH_HELLO);
    } catch {
      helloPort = null;
    }
  };
  hello();
  window.setInterval(hello, 5_000);
}

/** The wall screen app can speak (12 and later, with an English voice that needs no network). */
export function tabletVoiceReady(): boolean {
  return appVoice === true && appChannel() !== null;
}

/** Some voice on this device can speak: the app's, or the browser's own. */
export function deviceVoiceAvailable(): boolean {
  return tabletVoiceReady() || (typeof window !== "undefined" && "speechSynthesis" in window);
}

/**
 * Says one line with the app's voice. Resolves when it has been said, was
 * stopped, or couldn't be said (then nothing was heard of it, unless it
 * stopped part-way, which reads as "stopped").
 */
export function sayOnTablet(text: string, rate: number, onStart?: () => void): Promise<DeviceSpeechOutcome> {
  const port = appChannel();
  if (!port || appVoice !== true) return Promise.resolve("failed");
  // Only ever one: a line still waiting is over.
  saying?.finish("stopped");
  const id = `h${(nextId++).toString(36)}`;
  const message = speakMessage(id, rate, text);
  if (!message) return Promise.resolve("failed");
  return new Promise(resolve => {
    let timer = 0;
    const line = {
      id,
      started: false,
      onStart: () => {
        window.clearTimeout(timer);
        timer = window.setTimeout(() => line.finish("done"), doneWaitMs(text));
        onStart?.();
      },
      finish: (outcome: DeviceSpeechOutcome) => {
        if (saying !== line) return;
        saying = null;
        window.clearTimeout(timer);
        resolve(outcome);
      },
    };
    saying = line;
    timer = window.setTimeout(() => {
      // Never started: tell the app to drop it, so it can't start late over whatever comes next.
      line.finish("failed");
      sendStop();
    }, START_WAIT_MS);
    try {
      port.postMessage(message);
    } catch {
      line.finish("failed");
    }
  });
}

/** Stops the app's voice (what it's saying and anything it holds). */
export function stopTablet(): void {
  saying?.finish("stopped");
  sendStop();
}

function sendStop(): void {
  if (!inApp) return;
  try {
    appChannel()?.postMessage(APP_SPEECH_STOP);
  } catch {
    // The page's channel is gone; so is the app's speech for it.
  }
}

// --- Settings → Voice: "Tablet's own voice" ---

const CHOICE_EVERY_MS = 60_000;
let chosen = false;
let watching = false;

/**
 * Asks the server what Settings → Voice chose (every minute on the paired
 * screen, and on coming back into view): the tablet's own voice, and Homie's
 * style (lib/kioskSpeechStyle.ts; hype cheers' sets go by the screen's own
 * date, so its time zone goes with it).
 */
export async function readSpeechChoice(): Promise<void> {
  if (document.visibilityState === "hidden") return;
  try {
    const routes = speechRoutes();
    const response = await fetch(`${routes.choice}?timezone=${encodeURIComponent(getResolvedTimeZone())}`, { cache: "no-store" });
    if (!response.ok || routes !== speechRoutes()) return;
    const body = await response.json() as { tablet?: unknown; style?: unknown; cheers?: unknown; sound?: unknown; show?: unknown };
    chosen = body.tablet === true;
    noteSpeechChoice(body);
  } catch {
    // Keep the last answer; the next minute asks again.
  }
}

/** Starts asking what Settings → Voice chose (the paired wall screen calls it; safe to call again). */
export function watchSpeechChoice(): void {
  watchChoice();
}

function watchChoice(): void {
  if (watching) return;
  watching = true;
  void readSpeechChoice();
  window.setInterval(() => void readSpeechChoice(), CHOICE_EVERY_MS);
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") void readSpeechChoice(); });
}

// The gym screen has its own choice (lib/kioskSpeechRoutes.ts): forget the other's and ask at once.
onSpeechRoutesChange(() => {
  chosen = false;
  resetSpeechStyle();
  if (watching) void readSpeechChoice();
});

/** Settings chose the tablet's own voice and this app can speak with it: Homie speaks every line on the tablet. */
export function tabletVoiceInUse(): boolean {
  return chosen && tabletVoiceReady();
}
