// The messages for Homie's voice on the tablet itself (the wall screen app,
// 12 and later; TabletSpeech.java has the app's side). Android's WebView has
// no speechSynthesis, so the page asks the app to speak over its private
// channel (lib/wallAppBridge.ts). Pure, so test/wall-app-speech.test.mjs
// runs it in Node.
//
//   page → app: "tts:hello", "tts:speak:ID:RATE:TEXT", "tts:stop"
//   app → page: "tts:ready:ENGINE:1|0", "tts:start:ID", "tts:done:ID",
//               "tts:error:ID:CODE"

export const APP_SPEECH_PREFIX = "tts:";
/** The app refuses longer text (the page's lines are clipped to 450 characters, like the server's). */
export const APP_SPEECH_MAX_TEXT = 500;
export const APP_SPEECH_HELLO = "tts:hello";
export const APP_SPEECH_STOP = "tts:stop";

export type AppSpeechEvent =
  | { kind: "ready"; engine: string; voice: boolean }
  | { kind: "start"; id: string }
  | { kind: "done"; id: string }
  | { kind: "error"; id: string; code: string };

const ID = /^[A-Za-z0-9_-]{1,24}$/;

/** An event from the app, checked; null for anything else. */
export function parseAppSpeech(data: unknown): AppSpeechEvent | null {
  if (typeof data !== "string" || data.length > 200 || !data.startsWith(APP_SPEECH_PREFIX)) return null;
  const parts = data.slice(APP_SPEECH_PREFIX.length).split(":");
  const [kind, a, b] = parts;
  if (kind === "ready" && parts.length === 3 && /^[A-Za-z0-9._-]{1,64}$/.test(a) && (b === "1" || b === "0")) {
    return { kind, engine: a, voice: b === "1" };
  }
  if ((kind === "start" || kind === "done") && parts.length === 2 && ID.test(a)) return { kind, id: a };
  if (kind === "error" && parts.length === 3 && ID.test(a) && /^[a-z_]{1,20}$/.test(b)) return { kind, id: a, code: b };
  return null;
}

/** How fast, as the app reads it: 0.5 to 2, at most two decimals ("1.1", "0.95"). */
export function speechRate(rate: number): string {
  const clamped = Math.min(2, Math.max(0.5, Number.isFinite(rate) ? rate : 1));
  return String(Math.round(clamped * 100) / 100);
}

/** Plain words for the app: control characters and angle brackets out, spaces collapsed. */
export function tabletText(text: string): string {
  return text.replace(/\p{Cf}/gu, "").replace(/[\u0000-\u001f\u007f<>\u2028\u2029]/g, " ").replace(/\s+/g, " ").trim();
}

/** "tts:speak:ID:RATE:TEXT", or null when there's nothing to say or it's too long. */
export function speakMessage(id: string, rate: number, text: string): string | null {
  if (!ID.test(id)) return null;
  const words = tabletText(text);
  if (!words || words.length > APP_SPEECH_MAX_TEXT) return null;
  return `${APP_SPEECH_PREFIX}speak:${id}:${speechRate(rate)}:${words}`;
}
